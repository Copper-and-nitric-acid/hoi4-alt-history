# 排版、界面与存档

## 1. 每回合模板

````markdown
**1936 年 3 月 · 柏林 · 经济部**

（150–250 字简报：物价与工厂、预算争吵、港口吞吐，带出一个角色的动作，再落到本月最重要的一件事。结尾一句“本回合焦点：……”）

```
【1936年3月 · 德意志国】GDP 330 亿（同比 +4.2%）
工业 150 亿（指数 103）｜ 钢 1900 万吨 · 煤 3.5 亿吨 · 油 400 万吨 · 电 500 亿度
财政 岁入 42 / 岁出 46 / 赤字 4 ｜ 债务 22% GDP ｜ 通胀 1.8%
社会 人口 68.5 百万 · 失业 8.5% · 支持 62 · 稳定 58
外贸 出口 21 / 进口 19 ｜ 外汇 3.5 亿 ｜ 军费占比 9%
军备 师 30（装备率 92%）· 坦克 300 · 飞机 240 ｜ 项目 四年计划 21/70
国势 财政 60 · 精英 58 · 法统 55 · 地方 62 · 民生 60 · 外部 52（⚠ 外部）
暗流 出口订单连跌（外部）· 财政部对不上 4 千万的账（精英）
```

**立法**（仅当本回合玩家提了新法/新策）

```
【立法】《反能源寡头法》—— 损失 能源协会 35 亿/年（占利润 40%，组织 4，否决点 3）；受益 全民 200 元/人（无组织）
反对强度 48 vs 支持 12 → 差 −36 → 直接封杀（委员会拒收，媒体骂“打击国家支柱”）
```

**人物** 财政部长 沙赫特（技术官僚·能力 4·忠诚 55·野心 70·通商派）主推扩军融资；农业部长 达雷 放风反对。

**本月国策**

① **重整军备融资**（提出人：财政部长 沙赫特 / 通商派）—— 军费占比 +2；外汇 −0.5 亿/月，支持 −2
② **四年计划二期**（提出人：经济部长 施佩尔 / 技术官僚）—— 基建 +2 亿；债务 +3 点，利息 +0.15 亿/月
③ **农业自给运动**（提出人：农业部长 达雷 / 旧官僚）—— 进口 −1 亿；粮价 +8%，通胀 +1
④ 自由指令（直接说要做什么，我来算账）
````

- 面板只报变化与关键值；资源、人口、外贸各一行；国势一行必须写，标出 ⚠ 预警方向；暗流只点方向不点破。
- 每个选项必须写**提出人（角色 / 派系）**，写清明面财政/资源/就业代价；不能三个都是“稳赚”。
- 隐藏副作用不进选项（算法见 `collapse.md` 第 4 节），但必须有 1–3 回合前的征兆。
- 选项不得把会得罪的集团全列出来（最多露 1 个）；玩家提法/自由指令另走 `lawmaking.md`：先算受损名单与反对强度，再给封杀 / 阉割 / 通过三选一。
- 同一角色一回合只提一个国策；三个选项 = 三个不同角色。

## 2. dsh-ui 经济卡（仅 dsh-go 手机界面）

支持 `dsh-ui` 时用卡片代替代码块；**选项仍用文字**，保留自由指令。国势、暗流、人物用 callout/text 带出，不能省。数字必须来自存档。

````markdown
```dsh-ui
{"type":"stack","title":"1936年3月 · 德意志国","children":[
 {"type":"row","children":[
   {"type":"metric","label":"GDP","value":"330亿","caption":"+4.2%"},
   {"type":"metric","label":"工业","value":"150亿"},
   {"type":"metric","label":"赤字","value":"4亿","tone":"warn"}]},
 {"type":"chart","kind":"bar","categories":["钢","煤","油"],
  "series":[{"name":"产量","values":[19,350,4]}],"unit":"十万吨"},
 {"type":"callout","tone":"warn","text":"国势 财政60 精英58 法统55 地方62 民生60 外部52⚠ · 外汇3.5亿 · 军费9%"},
 {"type":"callout","tone":"info","text":"人物：财政部长 沙赫特（能力4 忠诚55 野心70 通商派）主推扩军融资"}]}
```
````

一条回复最多两个视图；数字必须来自存档。

## 3. 年度经济报告

每 12 回合：

```markdown
【1936 年度】德国
GDP 330 亿（+8.2%）｜ 人均 482 美元 ｜ 工业 150 亿（指数 103）
财政 岁入 42 / 岁出 46 / 赤字 4 ｜ 债务 22% GDP ｜ 通胀 1.8%
外贸 出口 21 / 进口 19 ｜ 外汇 3.5 亿 ｜ 军费占比 9%
一句话：靠军费拉动的复苏，外汇和消费品是两条软肋。
```

## 4. 文字存档

路径：`hoi4-save/<国名>-<年份>.md`，YAML 区块：

```yaml
game: 钢铁雄心·经济年代
version: 2
meta:
  国名: 德意志国
  年代: 1936
  当前: 1936-03
  难度: 真实
  路线: 历史线
  视角: 国家元首
  历史偏差度: 12
  pressure: 1
economy:
  gdp: 330
  gdpGrowth: 4.2
  industry: 150
  industryIndex: 103
  steel: 1900
  coal: 35000
  oil: 400
  power: 500
  revenue: 42
  spending: 46
  deficit: 4
  debtRatio: 22
  inflation: 1.8
  unemployment: 8.5
  exports: 21
  imports: 19
  reserves: 3.5
  militaryShare: 9
society:
  population: 68.5
  approval: 62
  stability: 58
military:
  divisions: 30
  equipmentRate: 92
  tanks: 300
  aircraft: 240
project:
  name: 四年计划
  progress: 21
  total: 70
crisis:
  fiscal: 60
  elite: 58
  legitimacy: 55
  periphery: 62
  welfare: 60
  external: 52
characters:
  - {name: 沙赫特, role: 财政部长, archetype: 技术官僚, faction: 通商派, ability: 4, loyalty: 55, ambition: 70, pop: 50, corruption: 1, leverage: "", agenda: 扩军融资, focus: 扩军融资, clout: 3}
vetoPlayers:
  - {name: 能源协会, asset: 油矿与炼化, rent: 30, organize: 4, vetoes: [财政部, 议会能源委员会], mood: -2, bottomLine: 不动私油田}
laws:
  - {id: L-1936-03, name: 公职人员财产公示法, proposedBy: 反腐委员会, status: blocked, support: 12, oppose: 52, note: 委员会 12:5 拒排议程, at: 1936-03}
events:
  已发生: [1936-01 萨尔回归, 1936-03 莱茵兰进驻]
  进行中: [西班牙内战酝酿]
  分歧点: [1936 莱茵兰：法国是否强硬]
notes:
  - 外汇优先
  - 对苏保持接触
```

- 每 3 回合覆盖写；保留最近 3 个版本到 `hoi4-save/backup/`。
- 指挥台插件读 `hoi4-save/<存档名>.bin`（解密后的 state）；权威存档就是它；`state.json` 只在旧档缺 `.bin` 时作回退。每回合 pack 一次（`crisis` / `characters` / `pressure` / `vetoPlayers` / `laws` 为可选新字段）。
- 每存档三件套：`<存档名>.bin`（加密封存）、`<存档名>.db`（SQLite 二进制历史）、`<存档名>.yml`（只读清单，不含状态数据）；**不保留明文 state.json**。
- 旧存档没有 `crisis` / `characters` 时，续玩首回合按 `setup.md` + `collapse.md` 补建并在简报说明依据。

### 每存档三件套（`.bin` / `.db` / `.yml`）

同一个 `<存档名>`（例：`CCCP-2028`）对应三件套；`CCCP-2028.md` 仍是叙事正文。

| 文件 | 作用 |
| --- | --- |
| `<存档名>.bin` | **权威状态（v3，加密）**：magic `HOI4BIN1`(8) + version u32=3(4) + created(4) + payload_len(4) + sha256(payload)(32) + HMAC-SHA256(32) + sig_len=512(4) + RSA-PSS-SHA256 签名(512) + payload。payload = `nonce(12) || AES-256-GCM(zlib(JSON))`，AES key = HKDF-SHA256(hmac.key, salt=`hoi4-alt-history/v3`, info=`payload-aes-256-gcm`)。HMAC 覆盖字节 0–52 + payload；RSA-PSS(MGF1-SHA256, salt 32) 覆盖字节 0–88 + payload，用 `keys/public.crt` 验签。 |
| `<存档名>.db` | SQLite 历史库：`meta`、`campaign`、`snapshots`、`crisis`、`crisis_flags`、`characters`、`factions`、`veto_players`、`laws`、`logs`、`turns`。 |
| `<存档名>.yml` | 只读清单（YAML manifest）：格式/版本/哈希/证书序列号/条目计数；**不含状态数据**，编辑它不会生效。 |
| `state.json` | **不再保存**。工作状态只在 `/tmp`（如 `/tmp/hoi4_state.json`），pack 后删除。旧档缺 `.bin` 时插件仍可回退读它。 |

- 写入：把当前状态写到 `/tmp/hoi4_state.json` → pack 成 `.bin` → 生成 `.yml` 清单 → 刷新 `.db` 的 `meta` 哈希 → 删除临时文件。手机无 `sqlite3` 命令，用 `python3` 的 `sqlite3` 模块或 Node 的 `node:sqlite`。
- 密钥集：`$DSH_HOME/dsh-go/hoi4/keys/`：`hmac.key`（64 hex）、`public.crt`（X.509，验签用）供插件；四件套（hmac.key / public.crt / private.key / keystore.p12）加密在 `secrets.7z`（7z AES-256，`-mhe=on` 文件头加密）；口令是 16 位随机字母数字串，它的 base64（去 `=`，22 位）伪装成 `rrrt.txt` 末尾的 `ATIS DATA LINK IDENT <b64>.` 字段。解封：`B64=$(sed -n 's|.*DATA LINK IDENT \([A-Za-z0-9+/]\{22\}\)\.|\1|p' rrrt.txt); PW=$(printf '%s==' "$B64" | base64 -d); 7z x -p"$PW" -o"$DSH_HOME/dsh-go/hoi4/keys" secrets.7z; unset B64 PW`。打包脚本在 keys 目录缺私钥时回退读 `/sdcard/png/05-签名/` 原件。
- 打包脚本（等价二选一）：
  - `python3 hoi4-alt-history/scripts/save_io.py pack --base hoi4-save/<存档名> --state /tmp/hoi4_state.json`
  - `node hoi4-alt-history/scripts/save_io.mjs pack --base hoi4-save/<存档名> --state /tmp/hoi4_state.json`
  - 校验：`... verify hoi4-save/<存档名>.bin`；解包：`... unpack <存档名>.bin --out /tmp/hoi4_state.json`
- 旧存档没有 `.bin` 时插件回退读 `state.json`；补齐后写 `.bin` 即启用验签。改 `.yml` / `.db` 不影响权威 `.bin`；改 `.bin` 会因 SHA-256 / HMAC / RSA 验签 / GCM 认证失败而被拒。
- `backup/` 里的旧状态也封成 `<名字>.bin`（可无 `.db`），不保留明文 JSON。


## 5. 质量自查（每回合结束前）

- [ ] 面板里的 GDP 是算出来的，不是编的？水份、折旧、隐性负债有没有算？
- [ ] 财政、债务、通胀三者能对上？
- [ ] 资源缺口有没有影响开工率或军工？
- [ ] 选项有真代价，且落到钱/资源/就业？每个选项都写了提出人？
- [ ] 隐藏代价有没有提前 1–3 回合的征兆，而不是凭空爆炸？
- [ ] 国势六维更新了吗？预警 / 倒计时 / 级联 / 硬触发查了吗？
- [ ] 至少一个角色本月行动了吗？忠诚/野心漂移算了吗？
- [ ] 玩家提的新法过 `lawmaking.md` 了吗（受损名单、反对强度、封杀/阉割/通过）？`laws` 与 db 更新了吗？
- [ ] 立法的受损集团是不是具体到名字、年租、否决点？有没有给线索而非“系统否决”？
- [ ] 支持率/稳定有没有超过 80 的部分回落到 50？
- [ ] 世界动了吗（AI 至少一个经济或外交动作）？AI 有没有反制你上一招？
- [ ] 每 12 回合：年度报告 + 成功税 + 压力等级 +1？
- [ ] 叙事 ≤ 600 字？
- [ ] 存档与镜像更新了吗（每 3 回合）？
