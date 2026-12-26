# hoi4-alt-history · 钢铁雄心式架空历史（经济向）官方仓库

一个“账本优先”的架空历史大战略技能（Skill）+ dsh-go 原生界面插件 + 加密存档工具。
不是数值卡牌：GDP、工业、钢煤油电、财政赤字、通胀、失业、外贸、军费占比按月结算；
国策挂在具体角色身上（能力/野心/忠诚/派系），立法会被既得利益集团直接封杀，
默认真实难度且越玩越难，表面正确的选择可以导致国家解体。

## 仓库结构

```
hoi4-alt-history/            规则技能（SKILL.md + references/*.md + scripts/*）
  SKILL.md                   总规则：回合三段/四段、结算顺序、存档、边界
  references/characters.md   国策 → 角色（能力/忠诚/野心/派系/夹带/阈值）
  references/lawmaking.md    立法否决（受损集团、反对强度、封杀/阉割/通过）
  references/collapse.md     六维国势、解体判定、表面正确的陷阱、难度/压力
  references/setup.md        开局、年代折算、自定义国、角色与初始国势
  references/systems.md      经济公式：GDP/财政/货币/外贸/资源/社会/战备
  references/combat.md       军费、会战、占领经济、和平会议、战争反噬
  references/events.md       历史锚点、随机事件、架空生成、成功税
  references/format.md       排版、dsh-ui、存档、`.bin/.db/.yml` 格式
  scripts/save_io.py         封存/验签（Python）
  scripts/save_io.mjs        封存/验签（JS，Node 24+/pnpm）
local-hoi4-command/          dsh-go 手机 App 原生插件（4 个面板 + 胶囊/状态条）
  package.json / cordis.patch.yml / lib/index.js / README.md
keys/
  secrets.7z                 7z AES-256 加密（-mhe=on）密钥包，内含 4 件密钥
  rrrt.txt                   ATIS 报文；16 位随机口令的 base64(去=) 伪装成 ATIS DATA LINK IDENT 字段
  README.md                  解包方法 / 密钥说明
package.json / pnpm-lock.yaml  JS 工具脚本（pnpm save:seal / save:verify / save:unpack）
```

> **存档数据禁止入库/上传**：`hoi4-save/`、`*.bin`、`*.db`、`state.json`、`backup/` 全部由 `.gitignore` + `.githooks/pre-commit` 拦截。
> 克隆后请执行 `pnpm hooks:install`（等价于 `git config core.hooksPath .githooks && chmod +x .githooks/pre-commit`）启用本地拦截。

## 快速开始（dsh-go 手机 App / 本机）

```bash
# 1) 技能
mkdir -p ~/.dsh/skills && cp -r hoi4-alt-history ~/.dsh/skills/

# 2) 插件
mkdir -p ~/.dsh/dsh-go/plugins
cp -r local-hoi4-command ~/.dsh/dsh-go/plugins/
dsh plugin --profile web add ~/.dsh/dsh-go/plugins/local-hoi4-command

# 3) 解密钥包（口令藏在 keys/rrrt.txt 的 DATA LINK IDENT 字段里）
mkdir -p ~/.dsh/dsh-go/hoi4/keys
B64=$(sed -n 's|.*DATA LINK IDENT \([A-Za-z0-9+/]\{22\}\)\.|\1|p' keys/rrrt.txt)
PW=$(printf '%s==' "$B64" | base64 -d)   # 先认出这是 base64，再去掉 = 解码
7z x -p"$PW" -o"$HOME/.dsh/dsh-go/hoi4/keys" keys/secrets.7z
unset B64 PW
# 解出四件套：hmac.key / public.crt / private.key / keystore.p12
# 插件运行只需 hmac.key + public.crt；私钥不要提交进仓库/工作区

# 4) 插件改动后：App → 引擎 → 重启引擎；检查：
node ~/.dsh/skills/dsh-go-plugin/kit/bin/check.mjs ~/.dsh/dsh-go/plugins/local-hoi4-command --load --lang zh
```

`keys/secrets.7z` 的 16 位随机字母数字口令（每次打包随机生成）按 **base64 去掉 `=`（22 位）** 后伪装成
`keys/rrrt.txt` 末尾的 ATIS 字段 `ATIS DATA LINK IDENT <b64>.`；玩家需要先认出这是 base64 再解码，不另存口令文件。
解包方法见第 3 步或 `keys/README.md`。

## 存档：加密、防改、无明文

每份存档（例 `SAVE`）同名三件套 + 叙事（**存档文件禁止提交到本仓库**）：

| 文件 | 内容 |
| --- | --- |
| `<存档名>.bin` | **权威状态**：88 字节头 + 512 字节 RSA-PSS 签名 + 加密 payload |
| `<存档名>.db` | SQLite 二进制历史库（逐月快照 / 角色 / 集团 / 立法 / 日志 / 回合） |
| `<存档名>.yml` | 只读 YAML 清单（哈希/证书序列号/计数，**不含状态数据**） |
| `<存档名>.md` | 叙事正文 |
| `backup/*.bin` | 旧状态封存（不再保留明文 JSON） |

`.bin` 版本 3 布局：

```
0    8   magic  "HOI4BIN1"
8    4   version = 3
12   4   created (unix)
16   4   payload_len
20   32  sha256(payload)
52   32  HMAC-SHA256(hmac.key, bytes[0:52] + payload)
84   4   sig_len = 512
88   512 RSA-PSS-SHA256 签名（MGF1-SHA256, salt=32，签 bytes[0:88]+payload）
600  N   payload = nonce(12) || AES-256-GCM( zlib(JSON(state)) )
         AES key = HKDF-SHA256(hmac.key, salt="hoi4-alt-history/v3", info="payload-aes-256-gcm", 32)
```

- 没有常驻明文 `state.json`：工作状态只在 `/tmp/hoi4_state.json`，`pack` 后删除。
- 插件优先读最新 `.bin`，验证 magic/version/长度/SHA-256/HMAC/RSA-PSS 后解密；任一失败显示
  「存档校验失败」并拒绝加载。没有 `.bin` 的旧档才回退 `state.json`。
- 改 `.yml` / `.db` / `.json` 不会影响权威存档；改 `.bin` 过不了校验。

### 打包 / 校验（Python 与 JS 等价互认）

```bash
# Python
python3 hoi4-alt-history/scripts/save_io.py pack --base hoi4-save/SAVE --state /tmp/hoi4_state.json
python3 hoi4-alt-history/scripts/save_io.py verify hoi4-save/SAVE.bin
python3 hoi4-alt-history/scripts/save_io.py unpack hoi4-save/SAVE.bin --out /tmp/hoi4_state.json

# JS / pnpm
pnpm save:seal  --base hoi4-save/SAVE --state /tmp/hoi4_state.json
pnpm save:verify hoi4-save/SAVE.bin
pnpm save:unpack hoi4-save/SAVE.bin --out /tmp/hoi4_state.json
```

密钥目录：`$DSH_HOME/dsh-go/hoi4/keys/`
（`hmac.key`、`public.crt` 供验签；`private.key` / `keystore.p12` 供签名，默认 p12 口令 `changeit`；
密钥包可由 `keys/secrets.7z` 用 `rrrt.txt` 里的口令解出；私钥原始文件也可以留在 `/sdcard/png/05-签名/`，脚本会自动回退读取）。

## 给其他 AI / 接手的流程

1. 读 `hoi4-alt-history/SKILL.md` 与对应 `references/*.md`；插件说明见 `local-hoi4-command/README.md`。
2. 解包当前 `.bin` 到 `/tmp/hoi4_state.json` 并读取（不要写 `state.json`）。
3. 按 SKILL.md「回合结算顺序」结算：国策/立法/角色 → 生产 GDP → 财政 → 货币 → 外贸 → 社会 → 外交战争 → 国势/解体 → 事件。
4. 写回 `/tmp/hoi4_state.json` → pack → verify → 复制 `.bin` 到 `$DSH_HOME/dsh-go/hoi4/<存档名>.bin` → 删临时文件。
5. 回复：简报 150–250 字（结尾「本回合焦点」）→ 面板（含国势与暗流）→ 人物一行 → 立法行（如有）→
   3 个挂具体角色/派系的带代价国策选项 + ④ 自由指令。

更细的插件/状态契约/DB 表/排错见：

- `local-hoi4-command/README.md`
- `hoi4-alt-history/references/format.md`

## 边界

- 这是游戏，不是对现实的预测；不美化侵略/独裁，战争罪行只作背景不写细节。
- 不涉及现实在世政治人物。
- 不替玩家自动赢：强国也会被通胀、外汇、民族、地方和精英拖垮；也不替玩家保证默认会变好。
