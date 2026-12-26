#!/usr/bin/env python3
"""hoi4-alt-history save sealer / verifier.

Each campaign `<name>` (example: SAVE) has:
  <name>.bin  authoritative sealed state
  <name>.db   SQLite history of snapshots / cast / lobbies / laws
  <name>.yml  readable sidecar (NOT authoritative; editing it does nothing)
  state.json  plugin mirror (the plugin prefers a verified .bin)

.bin layout (version 3, encrypted):
  0   8    magic  "HOI4BIN1" (format family)
  8   4    version u32 BE = 3
  12  4    created u32 BE (unix)
  16  4    payload_len u32 BE
  20  32   sha256(payload)                      ← checksum of the encrypted payload block
  52  32   HMAC-SHA256(hmac.key, bytes[0:52] + payload)
  84  4    sig_len u32 BE (512 for RSA-4096)
  88  N    RSA-PSS-SHA256 signature over bytes[0:88] + payload, MGF1-SHA256, salt=32
  88+N ... payload = nonce(12) || AES-256-GCM( zlib.compress(JSON(state), 9) )
          key = HKDF-SHA256(hmac.key, salt="hoi4-alt-history/v3", info="payload-aes-256-gcm", 32)

Legacy v2 = same header but zlib-only payload (no AES); v1 = 84-byte HMAC only.
Keys live outside the workspace (default $DSH_HOME/dsh-go/hoi4/keys):
  hmac.key (64 hex chars)  public.crt (X.509)  private.key (PKCS#8)  keystore.p12
"""
import argparse
import hashlib
import hmac
import json
import os
import re
import sqlite3
import struct
import sys
import time
import zlib
from pathlib import Path

try:
    import yaml
except Exception:  # pragma: no cover
    yaml = None

from cryptography import x509
from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF
from cryptography.hazmat.primitives.serialization import pkcs12

MAGIC = b'HOI4BIN1'
VERSION = 3
META = struct.Struct('>8sIII32s')         # 52 bytes: magic/ver/created/len/sha
BASE = struct.Struct('>8sIII32s32s')      # 84 bytes: + HMAC
V2_PREFIX = struct.Struct('>8sIII32s32sI')  # 88 bytes: + sig_len
SIG_LEN_DEFAULT = 512                     # RSA-4096
PSS = padding.PSS(mgf=padding.MGF1(hashes.SHA256()), salt_length=32)
HKDF_SALT = b'hoi4-alt-history/v3'
HKDF_INFO = b'payload-aes-256-gcm'
NONCE_LEN = 12


def dsh_home() -> Path:
    return Path(os.environ.get('DSH_HOME') or (Path.home() / '.dsh'))


def default_keys_dir() -> Path:
    return Path(os.environ.get('HOI4_KEYS') or (dsh_home() / 'dsh-go' / 'hoi4' / 'keys'))


def read_hmac_key(path: Path) -> bytes:
    raw = Path(path).read_bytes()
    try:
        text = raw.decode('ascii').strip()
        if re.fullmatch(r'[0-9a-fA-F]{64}', text):
            return bytes.fromhex(text)
    except UnicodeDecodeError:
        pass
    if len(raw) == 32:
        return raw
    raise SystemExit(f'bad hmac key: {path} (need 64 hex chars or 32 raw bytes)')


def _first_file(*paths):
    for p in paths:
        if p is not None and Path(p).exists():
            return Path(p)
    return None


def load_keys(keys_dir, hmac_override=None):
    """Returns {hmac, old_hmac?, public_key, cert, cert_serial}."""
    kd = Path(keys_dir)
    hp = _first_file(hmac_override, kd / 'hmac.key',
                     dsh_home() / 'dsh-go' / 'hoi4' / 'hmac.key',
                     Path('/sdcard/png/05-签名/hmac.key'))
    if hp is None:
        raise SystemExit('missing hmac.key (put it in the keys dir)')
    hmac_key = read_hmac_key(hp)
    old_raw = dsh_home() / 'dsh-go' / 'hoi4' / 'save.key'
    old_key = old_raw.read_bytes() if old_raw.exists() and old_raw.stat().st_size == 32 else None
    cp = _first_file(kd / 'public.crt', dsh_home() / 'dsh-go' / 'hoi4' / 'public.crt',
                     Path('/sdcard/png/05-签名/public.crt'))
    if cp is None:
        raise SystemExit('missing public.crt')
    cert = x509.load_pem_x509_certificate(cp.read_bytes())
    return {
        'dir': kd, 'hmac': hmac_key, 'old_hmac': old_key,
        'public_key': cert.public_key(), 'cert': cert,
        'cert_serial': format(cert.serial_number, 'x'),
    }


def load_private_key(keys_dir, password: str = 'changeit'):
    kd = Path(keys_dir)
    p12 = _first_file(kd / 'keystore.p12', Path('/sdcard/png/05-签名/keystore.p12'))
    if p12 is not None:
        try:
            key, cert, _ = pkcs12.load_key_and_certificates(p12.read_bytes(), password.encode())
            if key is not None:
                return key
        except Exception:
            pass
    pk = _first_file(kd / 'private.key', dsh_home() / 'dsh-go' / 'hoi4' / 'private.key',
                     Path('/sdcard/png/05-签名/private.key'))
    if pk is None:
        raise SystemExit('missing private key (keystore.p12 / private.key)')
    return serialization.load_pem_private_key(pk.read_bytes(), password=None)


def derive_enc_key(hmac_key: bytes) -> bytes:
    return HKDF(algorithm=hashes.SHA256(), length=32, salt=HKDF_SALT, info=HKDF_INFO).derive(hmac_key)


def seal(state: dict, keys: dict, private_key, created=None) -> bytes:
    raw = json.dumps(state, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
    compressed = zlib.compress(raw, 9)
    nonce = os.urandom(NONCE_LEN)
    ciphertext = AESGCM(derive_enc_key(keys['hmac'])).encrypt(nonce, compressed, None)
    payload = nonce + ciphertext
    sha = hashlib.sha256(payload).digest()
    created = int(time.time() if created is None else created)
    meta = META.pack(MAGIC, VERSION, created, len(payload), sha)
    mac = hmac.new(keys['hmac'], meta + payload, hashlib.sha256).digest()
    sig_len = private_key.key_size // 8
    prefix = V2_PREFIX.pack(MAGIC, VERSION, created, len(payload), sha, mac, sig_len)
    sig = private_key.sign(prefix + payload, PSS, hashes.SHA256())
    if len(sig) != sig_len:
        raise SystemExit(f'unexpected signature length {len(sig)} != {sig_len}')
    return prefix + sig + payload


def unseal(blob: bytes, keys: dict) -> tuple[dict, dict]:
    if len(blob) < BASE.size:
        raise ValueError('too short')
    magic = blob[:8]
    if magic != MAGIC:
        raise ValueError('bad magic')
    version = struct.unpack('>I', blob[8:12])[0]
    if version == 1:
        _g1, _v, created, length, sha, mac = BASE.unpack(blob[:BASE.size])
        payload = blob[BASE.size:]
        if length != len(payload):
            raise ValueError('length mismatch (truncated or appended)')
        if hashlib.sha256(payload).digest() != sha:
            raise ValueError('sha256 mismatch')
        key = keys.get('old_hmac') or keys['hmac']
        want = hmac.new(key, META.pack(MAGIC, 1, created, length, sha) + payload, hashlib.sha256).digest()
        if not hmac.compare_digest(want, mac):
            raise ValueError('hmac mismatch (not sealed by this key)')
        data = json.loads(zlib.decompress(payload).decode('utf-8'))
        return data, {'version': 1, 'created': created, 'payload_len': length,
                      'sha256': sha.hex(), 'hmac': mac.hex(), 'cipher': None,
                      'sig_alg': None, 'sig_sha256': None, 'cert_serial': None}
    if version not in (2, VERSION):
        raise ValueError(f'unsupported version {version}')
    if len(blob) < V2_PREFIX.size:
        raise ValueError('too short (v2 header)')
    _g, _v, created, length, sha, mac, sig_len = V2_PREFIX.unpack(blob[:V2_PREFIX.size])
    if sig_len <= 0 or sig_len > 4096:
        raise ValueError('bad sig_len')
    header_size = V2_PREFIX.size + sig_len
    if len(blob) <= header_size:
        raise ValueError('too short (signature)')
    payload = blob[header_size:]
    if length != len(payload):
        raise ValueError('length mismatch (truncated or appended)')
    if hashlib.sha256(payload).digest() != sha:
        raise ValueError('sha256 mismatch')
    meta = META.pack(MAGIC, version, created, length, sha)
    want = hmac.new(keys['hmac'], meta + payload, hashlib.sha256).digest()
    if not hmac.compare_digest(want, mac):
        raise ValueError('hmac mismatch (not sealed by this key)')
    sig = blob[V2_PREFIX.size:header_size]
    signed = blob[:V2_PREFIX.size] + payload
    try:
        keys['public_key'].verify(sig, signed, PSS, hashes.SHA256())
    except InvalidSignature:
        raise ValueError('rsa-pss signature mismatch')
    if version == VERSION:
        nonce, ct = payload[:NONCE_LEN], payload[NONCE_LEN:]
        compressed = AESGCM(derive_enc_key(keys['hmac'])).decrypt(nonce, ct, None)
        data = json.loads(zlib.decompress(compressed).decode('utf-8'))
        cipher = 'AES-256-GCM'
    else:
        data = json.loads(zlib.decompress(payload).decode('utf-8'))
        cipher = None
    info = {'version': version, 'created': created, 'payload_len': length,
            'sha256': sha.hex(), 'hmac': mac.hex(), 'cipher': cipher,
            'sig_alg': 'RSA-PSS-SHA256',
            'sig_sha256': hashlib.sha256(sig).hexdigest(), 'cert_serial': keys.get('cert_serial')}
    return data, info

def export_yaml(state: dict, save_name: str, info: dict, out: Path):
    doc = {
        'save': save_name,
        'format': f'hoi4-alt-history/save/v{info["version"]}',
        'authoritative': f'{save_name}.bin',
        'encrypted': info.get('cipher') or 'none',
        'note': '只读清单：状态数据已加密，不在本文件；编辑本文件不会生效。',
        'integrity': {
            'alg': 'zlib+sha256+hmac-sha256+rsa-pss-sha256',
            'bin_version': info['version'],
            'bin_cipher': info.get('cipher'),
            'bin_sha256': info['sha256'],
            'bin_hmac': info['hmac'],
            'bin_sig_alg': info.get('sig_alg'),
            'bin_sig_sha256': info.get('sig_sha256'),
            'cert_serial': info.get('cert_serial'),
            'sealed_at_unix': info['created'],
            'bin_mtime': round(float(info.get('mtime', 0.0)), 3),
        },
        'counts': {
            'characters': len(state.get('characters') or []),
            'vetoPlayers': len(state.get('vetoPlayers') or []),
            'laws': len(state.get('laws') or []),
            'log': len(state.get('log') or []),
        },
    }
    header = (
        f'# {save_name} 只读清单（YAML manifest）。\n'
        f'# 权威存档是 {save_name}.bin（AES-256-GCM + SHA-256 + HMAC + RSA-PSS 封存）；编辑本文件不会生效。\n'
        f'# 状态数据不在本文件；修改 .bin 会使校验失败，指挥台会拒绝加载。\n'
    )
    text = yaml.safe_dump(doc, allow_unicode=True, sort_keys=False, width=110)
    out.write_text(header + text, encoding='utf-8')

def update_db_meta(db: Path, info: dict, save_name: str):
    if not db.exists():
        return
    con = sqlite3.connect(db)
    con.execute('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT)')
    rows = [
        ('save', save_name),
        ('sealed_bin', f'{save_name}.bin'),
        ('bin_version', str(info['version'])),
        ('bin_cipher', info.get('cipher') or ''),
        ('bin_sha256', info['sha256']),
        ('bin_hmac', info['hmac']),
        ('bin_sig_alg', info.get('sig_alg') or ''),
        ('bin_sig_sha256', info.get('sig_sha256') or ''),
        ('cert_serial', info.get('cert_serial') or ''),
        ('sealed_at_unix', str(info['created'])),
        ('bin_mtime', f"{float(info.get('mtime', 0.0)):.3f}"),
    ]
    con.executemany('INSERT OR REPLACE INTO meta VALUES (?,?)', rows)
    con.commit()
    con.close()


def cmd_pack(args):
    base = Path(args.base)
    state_path = Path(args.state) if args.state else base.with_suffix('.json')
    state = json.loads(Path(state_path).read_text(encoding='utf-8'))
    keys = load_keys(args.keys, args.hmac_key)
    priv = load_private_key(args.keys, args.p12_pass)
    blob = seal(state, keys, priv, created=args.created)
    out = base.with_suffix('.bin')
    tmp = out.with_suffix('.bin.tmp')
    tmp.write_bytes(blob)
    os.replace(tmp, out)
    data, info = unseal(out.read_bytes(), keys)
    if json.dumps(data, sort_keys=True) != json.dumps(state, sort_keys=True):
        raise SystemExit('round-trip mismatch')
    info['mtime'] = out.stat().st_mtime
    export_yaml(state, base.name, info, base.with_suffix('.yml'))
    db = Path(args.db) if args.db else base.with_suffix('.db')
    update_db_meta(db, info, base.name)
    if args.mirror:
        Path(args.mirror).write_text(json.dumps(state, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    print(f'sealed v{info["version"]} {out} ({len(blob)} bytes, {info.get("cipher") or "plain"}, sha256={info["sha256"][:16]}…, '
          f'hmac={info["hmac"][:16]}…, sig={info["sig_sha256"][:16]}…, cert={info["cert_serial"]})')
    print(f'yaml {base.with_suffix(".yml")}  db {db}  mirror {args.mirror or "-"}')


def cmd_verify(args):
    keys = load_keys(args.keys, args.hmac_key)
    try:
        data, info = unseal(Path(args.bin).read_bytes(), keys)
        c = data.get('campaign', {})
        print(f'OK v{info["version"]} {args.bin} campaign={c.get("country")} year={c.get("year")} month={c.get("month")} '
              f'sha256={info["sha256"][:16]}… hmac={info["hmac"][:16]}… sig={info["sig_sha256"][:16] if info.get("sig_sha256") else "-"}…')
        return 0
    except Exception as e:
        print(f'TAMPERED {args.bin}: {e}')
        return 1


def cmd_unpack(args):
    keys = load_keys(args.keys, args.hmac_key)
    data, info = unseal(Path(args.bin).read_bytes(), keys)
    text = json.dumps(data, ensure_ascii=False, indent=2) + '\n'
    if args.out:
        Path(args.out).write_text(text, encoding='utf-8')
        print(f'wrote {args.out}')
    else:
        sys.stdout.write(text)
    return 0


def main():
    ap = argparse.ArgumentParser(description='hoi4-alt-history sealed save helper')
    ap.add_argument('--keys', default=str(default_keys_dir()), help='key dir (default $DSH_HOME/dsh-go/hoi4/keys)')
    ap.add_argument('--hmac-key', default=None, help='override hmac.key path')
    ap.add_argument('--p12-pass', default=os.environ.get('HOI4_KEYSTORE_PASS', 'changeit'))
    sub = ap.add_subparsers(dest='cmd', required=True)
    p = sub.add_parser('pack'); p.add_argument('--base', required=True); p.add_argument('--state', default=None)
    p.add_argument('--db', default=None); p.add_argument('--mirror', default=None); p.add_argument('--created', type=int, default=None)
    p.set_defaults(fn=cmd_pack)
    v = sub.add_parser('verify'); v.add_argument('bin'); v.set_defaults(fn=cmd_verify)
    u = sub.add_parser('unpack'); u.add_argument('bin'); u.add_argument('--out', default=None); u.set_defaults(fn=cmd_unpack)
    args = ap.parse_args()
    sys.exit(args.fn(args) or 0)


if __name__ == '__main__':
    main()
