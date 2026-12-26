# local-hoi4-command · 钢铁雄心指挥台

dsh-go 手机 App 的本地原生插件，也是 `hoi4-alt-history` 技能的界面端。
助手（AI）负责叙事与算账；这个插件负责：

- 输入框上方的胶囊 / 状态条；
- 4 个原生面板：指挥台 `command`、人物与集团 `court`、立法否决 `laws`、开局向导 `setup`；
- 读取 `hoi4-save/` 里加密封存的 `<存档名>.bin` 并校验（SHA-256 + HMAC + RSA-PSS + AES-256-GCM），画出状态 / 国势 / 角色 / 既得利益 / 立法；
- 存档数据**不以明文保存**：没有常驻 `state.json`，`.yml` 只是不含状态数据的只读清单。

> 改动 `lib/index.js` 后，**需要在 App 的「引擎」页重启引擎才生效**（只改 `package.json` 会自动重读）。
> 安装：`dsh plugin --profile web add /root/.dsh/dsh-go/plugins/local-hoi4-command`（手机本机 profile = `web`）。

## 文件

```
~/.dsh/dsh-go/plugins/local-hoi4-command/   ← 插件本体（目录不能删）
  package.json          清单：胶囊 2、状态条 1、面板 4
  cordis.patch.yml
  lib/index.js          全部视图、动作、.bin 验签与解密
  README.md             本文件
~/.dsh/skills/hoi4-alt-history/             ← 规则技能（叙事、经济、角色、立法、解体、存档）
  SKILL.md
  references/*.md
  scripts/save_io.py                        封存 / 验签（Python）
  scripts/save_io.mjs                       封存 / 验签（JS，pnpm / node 可用）
~/.dsh/dsh-go/hoi4/keys/                    ← 密钥（工作区外）
  hmac.key   public.crt   secrets.7z   rrrt.txt
```

运行时数据在**当前工作区** `hoi4-save/`：

| 文件 | 说明 |
| --- | --- |
| `<存档名>.bin` | **权威存档（v3 加密）**，插件优先读它 |
| `<存档名>.db` | SQLite 二进制历史库（逐月快照 / 角色 / 集团 / 立法 / 日志 / 回合） |
| `<存档名>.yml` | 只读 YAML 清单（哈希 / 证书序列号 / 条目计数）；**不含状态数据** |
| `<存档名>.md` | 叙事正文（旧格式，仍保留） |
| `backup/` | 旧版备份；状态备份也是封好的 `.bin`，不存明文 JSON |
| ~~`state.json`~~ | **不再保存**；仅旧档缺 `.bin` 时插件回退读它 |

## 面板与交互

- **`command` 指挥台**（v2）：难度/压力/路线/「已封存 ✓」徽章；GDP/工业/赤字/支持 4 张指标卡；六维国势环（≤35 黄、≤20 红）+ 预警条；财政/资源明细；项目进度；折叠区（人物、既得利益、最近动态、立法）；按钮：推进一月、掷骰、刷新、人物与集团、立法否决、开局向导。
- **`court` 人物与集团**：每个角色一张卡（原型/派系徽章、能力/忠诚/野心/民意、腐化/把柄/话语权、议程/国策）；派系话语权柱图；既得利益集团表（年租/组织力/态度/底线）。
- **`laws` 立法否决**：四步流程（受损名单 → 反对 vs 支持 → 裁决 → 执行与反扑）、最新法案结果、**起草选项**（财产公示/反垄断/医保/裁军/环保/公开计票/自己写）→ 把按 `lawmaking.md` 结算的提示词插入输入框、集团表、立法记录。
- **`setup` 开局向导**：年代/国家/难度/路线 + 四档难度对比（轻松/标准/真实·默认/铁人）；点「生成开局指令」只放进输入框，用户自己发送。
- **输入条**：`2029·09 苏 GDP28010 支87`，有国势预警标黄；`.bin` 校验失败显示 `钢四 · 存档校验失败`。
- 旧 App（`caps.components` 不含 `badge` 等）自动回退为 v1 列表/表格视图。

## 状态结构（`.bin` 解密后的 `state`）

面板读的是 `.bin` 解密出的对象（字段与旧 `state.json` 相同）：

```json
{
  "campaign": {"country": "…", "year": 2029, "month": 9, "difficulty": "真实", "route": "历史线", "divergence": 0},
  "economy": {"gdp": 28010, "gdpGrowth": 2.7, "industry": 15760, "industryIndex": 125,
              "steel": 182700, "coal": 465200, "oil": 143000, "power": 1021,
              "revenue": 997, "spending": 1097, "deficit": 100, "debtRatio": 34.8,
              "inflation": 5.5, "unemployment": 6.7, "exports": 642, "imports": 458,
              "reserves": 598.0, "militaryShare": 8.8},
  "society": {"population": 219.2, "approval": 87, "stability": 88},
  "military": {"divisions": 144, "equipmentRate": 83, "tanks": 4500, "aircraft": 2800},
  "project": {"name": "战略计划 2026", "progress": 15, "total": 30},
  "crisis": {"fiscal": 54, "elite": 47, "legitimacy": 52, "periphery": 31, "welfare": 57, "external": 38},
  "crisisFlags": {"warning": ["periphery"], "countdown": null, "cascade": false},
  "pressure": 2,
  "laws": [{"id": "L-2029-08-01", "name": "…", "proposedBy": "…", "status": "gutted",
            "support": 44, "oppose": 21, "note": "…", "at": "2029-08"}],
  "vetoPlayers": [{"name": "…", "asset": "…", "rent": 120, "organize": 5, "mood": 1,
                   "vetoes": ["…"], "bottomLine": "…"}],
  "characters": [{"name": "…", "role": "…", "archetype": "…", "faction": "…", "ability": 4,
                  "loyalty": 60, "ambition": 71, "pop": 53, "corruption": 1,
                  "leverage": "…", "agenda": "…", "focus": "…", "clout": 3}],
  "factions": {"…": {"power": 49, "line": "…"}},
  "log": [{"at": "2029-08", "text": "≤28 字"}],
  "updatedAt": "2029-08-31T22:00:00+08:00"
}
```

- 单位：GDP/工业/财政/外贸/外汇 亿；钢/煤/油 万吨；电 亿度；人口 百万；`rent` 亿/年；`mood` −3..+3；`organize` 1–5。
- `laws.status`：`proposed`（待审）/ `blocked`（封杀）/ `gutted`（阉割）/ `passed`（通过）。
- `crisis` 六维 0–100，越高越健康；≤35 预警、≤20 连两月进倒计时。
- 旧 state 里大量历史 key（`gold_reserve` 等）原样保留在加密状态与 db 中，插件不读。
- `log` 只保留最近 5 条，每条 ≤28 字。
- 缺失 optional 字段的旧档也能显示，对应面板空着。

## `.bin` v3 布局

```
offset  size  内容
0       8     magic  "HOI4BIN1"（格式族）
8       4     version u32 BE = 3
12      4     created u32 BE (unix 秒)
16      4     payload_len u32 BE
20      32    sha256(payload)                     ← 字段校验和（对密文块）
52      32    HMAC-SHA256(hmac.key, bytes[0:52] + payload)
84      4     sig_len u32 BE = 512 (RSA-4096)
88      512   RSA-PSS-SHA256 签名（MGF1-SHA256, salt=32，签 bytes[0:88] + payload）
600     N     payload = nonce(12) || AES-256-GCM( zlib.compress(JSON(state), 9) )
              key = HKDF-SHA256(hmac.key, salt="hoi4-alt-history/v3", info="payload-aes-256-gcm", 32)
              末尾 16 字节是 GCM tag，AAD = 空
```

- 明文状态只存在于内存/临时文件（`/tmp/hoi4_state.json`），落盘后只有加密 `.bin`。
- v2（无 AES 的 zlib 载荷）与 v1（84 字节 HMAC-only）仍可验签/解密，但新 `pack` 一律 v3。
- 任何一处被改：SHA-256 / HMAC / RSA-PSS / AES-GCM 任一失败 → 插件显示「存档校验失败」并拒绝加载。

### 密钥与口令

- `$DSH_HOME/dsh-go/hoi4/keys/`
  - `hmac.key`：64 个 hex 字符（32 字节 HMAC + HKDF 输入密钥）
  - `public.crt`：RSA-4096 自签 X.509（验签用）
  - `secrets.7z`：7z AES-256（`-mhe=on` 头加密）密钥包，内含 `hmac.key`、`public.crt`、`private.key`、`keystore.p12` 四件套
  - `rrrt.txt`：ATIS 报文，16 位随机口令的 base64（去 `=`，22 位）伪装成末尾的 `ATIS DATA LINK IDENT <b64>.` 字段（不另存口令文件）
- 打包用的私钥：`keys/private.key` 或 `keys/keystore.p12`（口令默认 `changeit`，`HOI4_KEYSTORE_PASS` 可覆盖）；本机找不到了会回退读 `/sdcard/png/05-签名/` 里的原件。
- 手动解锁 tar：

```bash
B64=$(sed -n 's|.*DATA LINK IDENT \([A-Za-z0-9+/]\{22\}\)\.|\1|p' "$DSH_HOME/dsh-go/hoi4/keys/rrrt.txt")
PW=$(printf '%s==' "$B64" | base64 -d)
7z x -p"$PW" -o"$DSH_HOME/dsh-go/hoi4/keys" "$DSH_HOME/dsh-go/hoi4/keys/secrets.7z"
unset B64 PW
```

## 打包 / 校验

Python 与 JS 两个实现互通（同一格式、同一密钥），任选其一：

```bash
# 把状态写到临时文件（不要写进 hoi4-save）
cp /tmp/hoi4_state.json /tmp/hoi4_state.json  # 助手每回合生成在 /tmp

# Python
python3 "$DSH_HOME/skills/hoi4-alt-history/scripts/save_io.py" \
  pack --base hoi4-save/CCCP-2028 --state /tmp/hoi4_state.json
python3 …/save_io.py verify hoi4-save/CCCP-2028.bin
python3 …/save_io.py unpack hoi4-save/CCCP-2028.bin --out /tmp/hoi4_state.json

# JS / pnpm（无第三方依赖）
node "$DSH_HOME/skills/hoi4-alt-history/scripts/save_io.mjs" \
  pack --base hoi4-save/CCCP-2028 --state /tmp/hoi4_state.json
pnpm save:verify hoi4-save/CCCP-2028.bin
pnpm save:unpack hoi4-save/CCCP-2028.bin --out /tmp/hoi4_state.json
```

- 宿主后备：把同一份 `.bin` 复制到 `$DSH_HOME/dsh-go/hoi4/<存档名>.bin`（这样脱离工作区映射的会话也能读到；不再同步 `state.json`）。
- **每回合结算后必须 pack**；只改临时文件不 pack，插件读到的仍是旧 `.bin`。
- `.db` 的 `meta` 会记录 `bin_version` / `bin_cipher` / `bin_sha256` / `bin_hmac` / `bin_sig_sha256` / `cert_serial` 等。

## 给接手的 AI：一回合怎么跑

1. 载入技能 `hoi4-alt-history`（真实难度、国策=角色、立法否决、既得利益、解体）。
2. 解包当前状态到临时文件并读取：
   `python3 <skill>/scripts/save_io.py unpack hoi4-save/CCCP-2028.bin --out /tmp/hoi4_state.json`
   需要查历史时用 `python3` 的 `sqlite3` 读 `hoi4-save/CCCP-2028.db`。
3. 按 SKILL.md 的回合顺序结算：国策/立法/角色 → 生产 GDP → 财政 → 货币 → 外贸 → 社会 → 外交战争 → 国势/解体 → 事件。
4. 把新状态写回 `/tmp/hoi4_state.json` → 用 `save_io.py` 或 `save_io.mjs` `pack --base hoi4-save/<存档名> --state /tmp/hoi4_state.json` → `verify` → 复制 `.bin` 到宿主后备 → **删掉临时文件**。
5. 回复格式：简报 150–250 字（结尾「本回合焦点」）→ 代码块面板（含国势与暗流）→ 人物一行 → 若有新法加「立法」行 → 3 个挂具体角色/派系的带代价国策选项 + ④ 自由指令。

### `.db` 表

`meta`（哈希）、`campaign`、`snapshots`（逐月经济/社会/军事/项目/压力）、`crisis`、`crisis_flags`、`characters`、`factions`、`veto_players`、`laws`、`logs`、`turns`。手机无 `sqlite3` 命令：Python 用 `sqlite3` 模块，Node 24 用 `node:sqlite`。

## 排错

| 症状 | 原因 / 处理 |
| --- | --- |
| 面板没变、仍是旧布局 | `lib/index.js` 改了没重启引擎：App → 引擎 → 重启 |
| 显示「还没有战役」 | 工作区没有 `hoi4-save/*.bin` 且无旧 `state.json`；先 `setup` 或确认 cwd |
| 显示「存档校验失败」 | `.bin` 被改/损坏/密钥缺失。从 `backup/` 找可用 `.bin`，或让助手重新 pack |
| 改了数字面板不变 | 只改了 `/tmp` 状态或 `.yml/.db`，没 pack 到 `.bin` |
| `missing hmac.key` / `public.crt` | 从 `secrets.7z` 用 `rrrt.txt` 里的口令解压回 `$DSH_HOME/dsh-go/hoi4/keys/`，或恢复原密钥目录 |
| 旧 App 没有新样式 | 自动回退 v1 列表/表格；升级 App 1.1.x 可看 v2 环形图/徽章/折叠区 |

## 自查

```bash
node ~/.dsh/skills/dsh-go-plugin/kit/bin/check.mjs \
  ~/.dsh/dsh-go/plugins/local-hoi4-command --load --lang zh
python3 ~/.dsh/skills/hoi4-alt-history/scripts/save_io.py verify hoi4-save/CCCP-2028.bin
node ~/.dsh/skills/hoi4-alt-history/scripts/save_io.mjs verify hoi4-save/CCCP-2028.bin
```
