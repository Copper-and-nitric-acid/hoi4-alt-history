# 官方密钥包（7z 加密）

`secrets.7z` 是 7-Zip **AES-256 加密**、并开启 **文件头加密（-mhe=on）** 的压缩包，内部四个文件：

```
hmac.key       # 64 hex → 32 字节 HMAC 密钥
public.crt     # RSA-4096 自签证书（验签用）
private.key    # RSA-4096 私钥（PKCS#8）
keystore.p12   # PKCS#12（口令默认 changeit）
```

## 口令在哪

每次打包随机生成 16 位字母数字口令 `PW`，把 `base64(PW)` **去掉 `=`**（固定 22 位）后
伪装成 ATIS 报文字段，**追加到 `rrrt.txt` 末尾**：

```
ATIS DATA LINK IDENT <22 位 base64>.
```

不单独保存口令文件。先认出这是 base64，再补回 `==` 解码：

```bash
B64=$(sed -n 's|.*DATA LINK IDENT \([A-Za-z0-9+/]\{22\}\)\.|\1|p' keys/rrrt.txt)
PW=$(printf '%s==' "$B64" | base64 -d)
```

## 解包

```bash
B64=$(sed -n 's|.*DATA LINK IDENT \([A-Za-z0-9+/]\{22\}\)\.|\1|p' keys/rrrt.txt)
PW=$(printf '%s==' "$B64" | base64 -d)
7z x -p"$PW" -o"$HOME/.dsh/dsh-go/hoi4/keys" keys/secrets.7z
unset B64 PW
```

- 插件运行只需要 `hmac.key` 与 `public.crt`；`private.key` / `keystore.p12` 只在 `save_io` pack 时使用。
- **不要提交**明文密钥、解包后的临时目录；保持仓库私有，若转公开请先移除 `keys/secrets.7z` 与 `rrrt.txt`。
