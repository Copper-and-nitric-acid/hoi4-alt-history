#!/usr/bin/env node
// hoi4-alt-history save sealer — JS (pnpm) twin of save_io.py.
// Format v3: header(88) + RSA-PSS(512) + [nonce(12) || AES-256-GCM(zlib(JSON))]
// Legacy v1/v2 verification supported.
import { readFileSync, writeFileSync, existsSync, renameSync, mkdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, dirname } from 'node:path'
import { execFileSync } from 'node:child_process'
import {
  createHash, createHmac, createPublicKey, createPrivateKey, sign, verify, hkdfSync,
  randomBytes, createCipheriv, createDecipheriv, X509Certificate, constants,
} from 'node:crypto'
import { deflateSync, inflateSync } from 'node:zlib'

const MAGIC = Buffer.from('HOI4BIN1', 'latin1')
const VERSION = 3
const META_LEN = 52
const BASE_LEN = 84
const V2_PREFIX_LEN = 88
const NONCE_LEN = 12
const HKDF_SALT = Buffer.from('hoi4-alt-history/v3')
const HKDF_INFO = Buffer.from('payload-aes-256-gcm')
const PSS_OPTS = { padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: 32 }

const dshHome = () => process.env.DSH_HOME || join(homedir(), '.dsh')
const defaultKeyDir = () => process.env.HOI4_KEYS || join(dshHome(), 'dsh-go', 'hoi4', 'keys')

function parseArgs(argv) {
  const out = {}
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a.startsWith('--')) {
      const k = a.slice(2)
      if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) out[k] = argv[++i]
      else out[k] = true
    }
  }
  return out
}

function firstFile(...paths) {
  for (const p of paths) if (p && existsSync(p)) return p
  return undefined
}

function readHmacKey(path) {
  const buf = readFileSync(path)
  const text = buf.toString('ascii').trim()
  if (/^[0-9a-fA-F]{64}$/.test(text)) return Buffer.from(text, 'hex')
  if (buf.length === 32) return buf
  throw new Error(`bad hmac key: ${path}`)
}

function loadKeys(keysDir, hmacOverride) {
  const hp = firstFile(hmacOverride, join(keysDir, 'hmac.key'), join(dshHome(), 'dsh-go', 'hoi4', 'hmac.key'),
    '/sdcard/png/05-签名/hmac.key')
  if (!hp) throw new Error('missing hmac.key')
  const cp = firstFile(join(keysDir, 'public.crt'), join(dshHome(), 'dsh-go', 'hoi4', 'public.crt'),
    '/sdcard/png/05-签名/public.crt')
  if (!cp) throw new Error('missing public.crt')
  const cert = new X509Certificate(readFileSync(cp))
  let oldKey
  const oldPath = join(dshHome(), 'dsh-go', 'hoi4', 'save.key')
  if (existsSync(oldPath) && readFileSync(oldPath).length === 32) oldKey = readFileSync(oldPath)
  return { hmac: readHmacKey(hp), oldHmac: oldKey, publicKey: cert.publicKey, cert, certSerial: cert.serialNumber.toLowerCase() }
}

function loadPrivateKey(keysDir, password) {
  const pemPath = firstFile(join(keysDir, 'private.key'), join(dshHome(), 'dsh-go', 'hoi4', 'private.key'),
    '/sdcard/png/05-签名/private.key')
  if (pemPath) return createPrivateKey(readFileSync(pemPath))
  const p12 = firstFile(join(keysDir, 'keystore.p12'), '/sdcard/png/05-签名/keystore.p12')
  if (!p12) throw new Error('missing private key (private.key / keystore.p12)')
  const out = execFileSync('openssl', ['pkcs12', '-in', p12, '-nocerts', '-nodes', '-passin', `pass:${password}`],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  const m = out.match(/-----BEGIN PRIVATE KEY-----[\s\S]+?-----END PRIVATE KEY-----/)
  if (!m) throw new Error('cannot extract key from keystore.p12')
  return createPrivateKey(m[0])
}

function encKey(hmacKey) {
  return Buffer.from(hkdfSync('sha256', hmacKey, HKDF_SALT, HKDF_INFO, 32))
}

function sealV3(state, keys, privateKey, created) {
  const raw = Buffer.from(JSON.stringify(state), 'utf8')
  const compressed = deflateSync(raw, { level: 9 })
  const nonce = randomBytes(NONCE_LEN)
  const cipher = createCipheriv('aes-256-gcm', encKey(keys.hmac), nonce)
  const ct = Buffer.concat([cipher.update(compressed), cipher.final()])
  const tag = cipher.getAuthTag()
  const payload = Buffer.concat([nonce, ct, tag])
  const sha = createHash('sha256').update(payload).digest()
  const createdN = created ?? Math.floor(Date.now() / 1000)
  const meta = Buffer.alloc(META_LEN)
  MAGIC.copy(meta, 0); meta.writeUInt32BE(VERSION, 8); meta.writeUInt32BE(createdN, 12)
  meta.writeUInt32BE(payload.length, 16); sha.copy(meta, 20)
  const mac = createHmac('sha256', keys.hmac).update(Buffer.concat([meta, payload])).digest()
  const sigLen = Math.floor(privateKey.asymmetricKeyDetails.modulusLength / 8)
  const prefix = Buffer.alloc(V2_PREFIX_LEN)
  MAGIC.copy(prefix, 0); prefix.writeUInt32BE(VERSION, 8); prefix.writeUInt32BE(createdN, 12)
  prefix.writeUInt32BE(payload.length, 16); sha.copy(prefix, 20); mac.copy(prefix, 52); prefix.writeUInt32BE(sigLen, 84)
  const sig = sign('sha256', Buffer.concat([prefix, payload]), { key: privateKey, ...PSS_OPTS })
  if (sig.length !== sigLen) throw new Error(`unexpected sig length ${sig.length} != ${sigLen}`)
  return Buffer.concat([prefix, sig, payload])
}

function unseal(blob, keys) {
  if (blob.length < BASE_LEN || !blob.subarray(0, 8).equals(MAGIC)) throw new Error('bad magic / too short')
  const version = blob.readUInt32BE(8)
  if (version === 1) {
    const created = blob.readUInt32BE(12), len = blob.readUInt32BE(16)
    const sha = blob.subarray(20, 52), mac = blob.subarray(52, 84), payload = blob.subarray(84)
    if (len !== payload.length) throw new Error('length mismatch')
    if (!createHash('sha256').update(payload).digest().equals(sha)) throw new Error('sha256 mismatch')
    const meta = Buffer.from(blob.subarray(0, 52)); meta.writeUInt32BE(1, 8)
    const key = keys.oldHmac || keys.hmac
    if (!createHmac('sha256', key).update(Buffer.concat([meta, payload])).digest().equals(mac)) throw new Error('hmac mismatch')
    return { data: JSON.parse(inflateSync(payload).toString('utf8')),
      info: { version: 1, created, payload_len: len, sha256: sha.toString('hex'), hmac: mac.toString('hex'), cipher: null, sig_alg: null, sig_sha256: null, cert_serial: null } }
  }
  if (version !== 2 && version !== VERSION) throw new Error(`unsupported version ${version}`)
  if (blob.length < V2_PREFIX_LEN) throw new Error('too short')
  const created = blob.readUInt32BE(12), len = blob.readUInt32BE(16)
  const sha = blob.subarray(20, 52), mac = blob.subarray(52, 84), sigLen = blob.readUInt32BE(84)
  if (sigLen <= 0 || sigLen > 4096) throw new Error('bad sig length')
  const headerSize = V2_PREFIX_LEN + sigLen
  if (blob.length <= headerSize) throw new Error('too short (signature)')
  const payload = blob.subarray(headerSize), sig = blob.subarray(V2_PREFIX_LEN, headerSize)
  if (len !== payload.length) throw new Error('length mismatch')
  if (!createHash('sha256').update(payload).digest().equals(sha)) throw new Error('sha256 mismatch')
  const meta = Buffer.from(blob.subarray(0, 52)); meta.writeUInt32BE(version, 8)
  if (!createHmac('sha256', keys.hmac).update(Buffer.concat([meta, payload])).digest().equals(mac)) throw new Error('hmac mismatch')
  const signed = Buffer.concat([blob.subarray(0, V2_PREFIX_LEN), payload])
  if (!verify('sha256', signed, { key: keys.publicKey, ...PSS_OPTS }, sig)) throw new Error('rsa-pss signature mismatch')
  let data
  if (version === VERSION) {
    const nonce = payload.subarray(0, NONCE_LEN)
    const tag = payload.subarray(payload.length - 16)
    const ct = payload.subarray(NONCE_LEN, payload.length - 16)
    const decipher = createDecipheriv('aes-256-gcm', encKey(keys.hmac), nonce)
    decipher.setAuthTag(tag)
    const compressed = Buffer.concat([decipher.update(ct), decipher.final()])
    data = JSON.parse(inflateSync(compressed).toString('utf8'))
  } else {
    data = JSON.parse(inflateSync(payload).toString('utf8'))
  }
  return { data, info: { version, created, payload_len: len, sha256: sha.toString('hex'), hmac: mac.toString('hex'),
    cipher: version === VERSION ? 'AES-256-GCM' : null, sig_alg: 'RSA-PSS-SHA256',
    sig_sha256: createHash('sha256').update(sig).digest('hex'), cert_serial: keys.certSerial } }
}

const yq = (v) => `'${String(v).replaceAll("'", "''")}'`

function exportManifest(state, baseName, info, outPath) {
  const y = []
  y.push(`# ${baseName} 只读清单（YAML manifest）。`)
  y.push(`# 权威存档是 ${baseName}.bin（AES-256-GCM + SHA-256 + HMAC + RSA-PSS 封存）；编辑本文件不会生效。`)
  y.push(`# 状态数据不在本文件；修改 .bin 会使校验失败，指挥台会拒绝加载。`)
  y.push(`save: ${yq(baseName)}`)
  y.push(`format: ${yq('hoi4-alt-history/save/v' + info.version)}`)
  y.push(`authoritative: ${yq(baseName + '.bin')}`)
  y.push(`encrypted: ${yq(info.cipher || 'none')}`)
  y.push(`note: ${yq('只读清单：状态数据已加密，不在本文件；编辑本文件不会生效。')}`)
  y.push('integrity:')
  y.push('  alg: zlib+sha256+hmac-sha256+rsa-pss-sha256')
  y.push(`  bin_version: ${info.version}`)
  y.push(`  bin_cipher: ${info.cipher || 'null'}`)
  y.push(`  bin_sha256: ${info.sha256}`)
  y.push(`  bin_hmac: ${info.hmac}`)
  y.push(`  bin_sig_alg: ${info.sig_alg || 'null'}`)
  y.push(`  bin_sig_sha256: ${info.sig_sha256 || 'null'}`)
  y.push(`  cert_serial: ${info.cert_serial || 'null'}`)
  y.push(`  sealed_at_unix: ${info.created}`)
  y.push(`  bin_mtime: ${info.mtime}`)
  y.push('counts:')
  y.push(`  characters: ${(state.characters || []).length}`)
  y.push(`  vetoPlayers: ${(state.vetoPlayers || []).length}`)
  y.push(`  laws: ${(state.laws || []).length}`)
  y.push(`  log: ${(state.log || []).length}`)
  writeFileSync(outPath, y.join('\n') + '\n')
}

async function updateDbMeta(dbPath, info, saveName) {
  if (!existsSync(dbPath)) return
  try {
    const { DatabaseSync } = await import('node:sqlite')
    const db = new DatabaseSync(dbPath)
    db.exec('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT)')
    const stmt = db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)')
    const rows = [['save', saveName], ['sealed_bin', saveName + '.bin'], ['bin_version', String(info.version)],
      ['bin_cipher', info.cipher || ''], ['bin_sha256', info.sha256], ['bin_hmac', info.hmac],
      ['bin_sig_alg', info.sig_alg || ''], ['bin_sig_sha256', info.sig_sha256 || ''],
      ['cert_serial', info.cert_serial || ''], ['sealed_at_unix', String(info.created)], ['bin_mtime', String(info.mtime ?? '')]]
    for (const [k, v] of rows) stmt.run(k, v)
    db.close()
  } catch (e) {
    console.error('warn: db meta not updated (' + e.message + ')')
  }
}

async function cmdPack(o) {
  const base = o.base
  const statePath = o.state || base.replace(/\.[^./]+$/, '') + '.json'
  const state = JSON.parse(readFileSync(statePath, 'utf8'))
  const keys = loadKeys(o.keys || defaultKeyDir(), o['hmac-key'])
  const priv = loadPrivateKey(o.keys || defaultKeyDir(), o['p12-pass'] || process.env.HOI4_KEYSTORE_PASS || 'changeit')
  const blob = sealV3(state, keys, priv, o.created ? Number(o.created) : undefined)
  const out = base + '.bin', tmp = out + '.tmp'
  mkdirSync(dirname(out), { recursive: true }); writeFileSync(tmp, blob); renameSync(tmp, out)
  const back = unseal(readFileSync(out), keys)
  if (JSON.stringify(back.data) !== JSON.stringify(state)) throw new Error('round-trip mismatch')
  back.info.mtime = statSync(out).mtimeMs / 1000
  exportManifest(state, base.split('/').pop(), back.info, base + '.yml')
  await updateDbMeta(o.db || base + '.db', back.info, base.split('/').pop())
  if (o.mirror) writeFileSync(o.mirror, JSON.stringify(state, null, 2) + '\n')
  console.log(`sealed v${back.info.version} ${out} (${blob.length} bytes, ${back.info.cipher}, sha256=${back.info.sha256.slice(0, 16)}…, hmac=${back.info.hmac.slice(0, 16)}…, sig=${back.info.sig_sha256.slice(0, 16)}…)`)
  console.log(`yaml ${base}.yml  db ${o.db || base + '.db'}  mirror ${o.mirror || '-'}`)
}

function cmdVerify(o) {
  const bin = o._[0]
  try {
    const keys = loadKeys(o.keys || defaultKeyDir(), o['hmac-key'])
    const { data, info } = unseal(readFileSync(bin), keys)
    const c = data.campaign || {}
    console.log(`OK v${info.version} ${bin} campaign=${c.country} year=${c.year} month=${c.month} sha256=${info.sha256.slice(0, 16)}… hmac=${info.hmac.slice(0, 16)}… sig=${(info.sig_sha256 || '-').slice(0, 16)}…`)
    process.exitCode = 0
  } catch (e) {
    console.log(`TAMPERED ${bin}: ${e.message}`)
    process.exitCode = 1
  }
}

function cmdUnpack(o) {
  const bin = o._[0]
  const keys = loadKeys(o.keys || defaultKeyDir(), o['hmac-key'])
  const { data } = unseal(readFileSync(bin), keys)
  const text = JSON.stringify(data, null, 2) + '\n'
  if (o.out) { writeFileSync(o.out, text); console.log(`wrote ${o.out}`) } else process.stdout.write(text)
}

const [cmd, ...rest] = process.argv.slice(2)
const o = parseArgs(rest)
o._ = rest.filter((a, i) => !a.startsWith('--') && !(i > 0 && rest[i - 1].startsWith('--')))
try {
  if (cmd === 'pack') await cmdPack(o)
  else if (cmd === 'verify') cmdVerify(o)
  else if (cmd === 'unpack') cmdUnpack(o)
  else { console.error('usage: save_io.mjs pack --base <name> [--state f] | verify <bin> | unpack <bin> [--out f]'); process.exitCode = 2 }
} catch (e) {
  console.error('ERROR:', e.message)
  process.exitCode = 1
}
