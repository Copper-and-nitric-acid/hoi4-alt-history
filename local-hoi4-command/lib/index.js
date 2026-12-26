// local-hoi4-command — the native control desk for the economy-first campaign.
// The assistant writes the narrative and keeps the books; this plugin owns the
// setup wizard, the live mirror (state.json), graphical dashboards (state gauges,
// characters, veto players, lawmaking), quick orders and d100.
import { readFileSync, readdirSync, statSync, writeFileSync, renameSync, mkdirSync, existsSync } from 'node:fs'
import { createHash, createHmac, timingSafeEqual, X509Certificate, constants as cryptoConstants, verify as verifySignature, hkdfSync, createDecipheriv } from 'node:crypto'
import { homedir } from 'node:os'
import { join, dirname, basename } from 'node:path'
import { inflateSync } from 'node:zlib'

export const name = 'local-hoi4-command'

const isEn = (locale) => String(locale ?? '').startsWith('en')
const dshHome = () => process.env.DSH_HOME || join(homedir(), '.dsh')
const statePath = () => join(dshHome(), 'dsh-go', 'hoi4', 'state.json')
const keyPath = () => join(dshHome(), 'dsh-go', 'hoi4', 'save.key')
const achPath = () => join(dshHome(), 'dsh-go', 'hoi4', 'achievements.json')
const ACH_TITLES = {
  layer1: '恭喜你成功破开了第一层',
  layer2: '看来，存档已经被你破解了awa',
}
const keysDir = () => join(dshHome(), 'dsh-go', 'hoi4', 'keys')
const BIN_MAGIC = 'HOI4BIN1'
const BIN_HEADER_V1 = 84
const BIN_HEADER_V2 = 88
const keyOf = (scope) => String(scope?.sessionId ?? 'local')

/** @type {Map<string, Array<{ value: number, at: string }>>} */
const rolls = new Map()
/** @type {Map<string, { era?: string, country?: string, difficulty?: string, route?: string }>} */
const picks = new Map()

const ERAS = ['1836', '1914', '1921', '1936', '1939', '1944']
const COUNTRIES = ['德国', '中华民国', '美国', '苏联', '日本', '英国', '法国', '自定义']
const DIFFICULTIES = ['轻松', '标准', '真实', '铁人']
const ROUTES = ['历史线', '架空线', '完全自由']

const CRISIS_FIELDS = [
  ['fiscal', '财政', 'Fiscal'],
  ['elite', '精英', 'Elite'],
  ['legitimacy', '法统', 'Legality'],
  ['periphery', '地方', 'Regions'],
  ['welfare', '民生', 'Welfare'],
  ['external', '外部', 'External'],
]

const LAW_STATUS = {
  proposed: { zh: '待审', en: 'Proposed', tone: 'info' },
  blocked: { zh: '封杀', en: 'Blocked', tone: 'bad' },
  gutted: { zh: '阉割', en: 'Gutted', tone: 'warn' },
  passed: { zh: '通过', en: 'Passed', tone: 'good' },
}

const SHORT = {
  德意志国: '德', 德国: '德', 中华民国: '中', 中国: '中',
  苏联: '苏', 苏维埃联盟: '苏', 美国: '美', 日本: '日',
  大日本帝国: '日', 英国: '英', 法国: '法', 意大利: '意',
  波兰: '波', 土耳其: '土', 巴西: '巴', 西班牙: '西',
}

function shortCountry(name) {
  return SHORT[name] ?? Array.from(String(name || '?'))[0] ?? '?'
}

function clip(text, max) {
  const chars = Array.from(String(text ?? ''))
  return chars.length <= max ? chars.join('') : `${chars.slice(0, max - 1).join('')}…`
}

function num(value, fallback = 0) {
  const n = Number(value)
  return Number.isFinite(n) ? n : fallback
}

function signed(value) {
  const n = num(value)
  return n > 0 ? `+${n}` : String(n)
}

function hasV2(caps) {
  const c = caps?.components
  if (!Array.isArray(c)) return true
  return c.includes('badge') && c.includes('grid')
}

function crisisEntries(st, en) {
  const c = st.crisis
  if (!c || typeof c !== 'object') return []
  return CRISIS_FIELDS.map(([key, zh, enLabel]) => ({
    key, label: en ? enLabel : zh, value: Math.round(num(c[key])),
  }))
}

function warningEntries(st, en) {
  const list = Array.isArray(st.crisisFlags?.warning) ? st.crisisFlags.warning : []
  const map = new Map(CRISIS_FIELDS.map(([key, zh, enLabel]) => [key, en ? enLabel : zh]))
  return list.map((key) => map.get(key) ?? String(key))
}

function lawStatus(law, en) {
  const s = LAW_STATUS[law?.status] ?? { zh: String(law?.status ?? '—'), en: String(law?.status ?? '—') }
  return en ? s.en : s.zh
}
function lawTone(law) {
  return (LAW_STATUS[law?.status] ?? {}).tone ?? 'info'
}

function toneLoyalty(v) {
  return v < 40 ? 'bad' : v < 55 ? 'warn' : 'good'
}
function toneAmbition(v) {
  return v > 85 ? 'bad' : v > 70 ? 'warn' : 'muted'
}

function factionList(st) {
  const f = st.factions
  return f && typeof f === 'object' ? Object.entries(f) : []
}

function characterCard(ch, en) {
  const faction = ch.faction ? String(ch.faction) : ''
  const meta = [
    ch.corruption !== undefined ? `${en ? 'corruption' : '腐化'} ${num(ch.corruption)}` : '',
    ch.leverage ? `${en ? 'leverage' : '把柄'}：${ch.leverage}` : '',
    ch.clout !== undefined ? `${en ? 'clout' : '话语权'} ${num(ch.clout)}` : '',
  ].filter(Boolean).join(' · ')
  const row = [
    { type: 'text', text: clip(`${ch.name ?? '?'} · ${ch.role ?? ''}`, 36), style: { weight: 'bold' } },
  ]
  if (ch.archetype) row.push({ type: 'badge', text: clip(ch.archetype, 14), tone: 'info' })
  if (faction) row.push({ type: 'badge', text: clip(faction, 14), tone: 'muted' })
  return {
    type: 'stack',
    style: { card: 'surface', padding: 'M', gap: 'S' },
    children: [
      { type: 'row', children: row },
      {
        type: 'row',
        children: [
          { type: 'metric', label: en ? 'Ability' : '能力', value: `${num(ch.ability)}/5`, tone: num(ch.ability) >= 4 ? 'good' : 'muted' },
          { type: 'metric', label: en ? 'Loyalty' : '忠诚', value: `${Math.round(num(ch.loyalty))}`, tone: toneLoyalty(num(ch.loyalty)) },
          { type: 'metric', label: en ? 'Ambition' : '野心', value: `${Math.round(num(ch.ambition))}`, tone: toneAmbition(num(ch.ambition)) },
          { type: 'metric', label: en ? 'Popular' : '民意', value: `${Math.round(num(ch.pop))}`, tone: num(ch.pop) < 25 ? 'bad' : 'muted' },
        ],
      },
      ...(meta ? [{ type: 'text', tone: 'muted', text: clip(meta, 80) }] : []),
      { type: 'text', tone: 'muted', text: clip(`${en ? 'Agenda' : '议程'}：${ch.agenda ?? '—'} · ${en ? 'Focus' : '国策'}：${ch.focus || '—'}`, 120) },
    ],
  }
}

function vetoTable(vetoes, en) {
  return {
    type: 'table',
    columns: [en ? 'Group' : '集团', en ? 'Rent' : '年租', en ? 'Org' : '组织', en ? 'Mood' : '态度', en ? 'Bottom line' : '底线'],
    rows: vetoes.map((v) => [
      clip(v.name ?? '', 16),
      `${num(v.rent)} 亿`,
      String(num(v.organize)),
      signed(num(v.mood)),
      clip(v.bottomLine ?? '', 28),
    ]),
  }
}

function workspaceOf(sessionId) {
  try {
    const data = JSON.parse(readFileSync(join(dshHome(), 'storages', 'workspace.json'), 'utf8'))
    for (const ws of Object.values(data?.tables?.workspaces ?? {})) {
      if (Array.isArray(ws?.sessionIds) && ws.sessionIds.includes(sessionId)) return ws.path
    }
  } catch {
    // The layout is private to the host; a missing map just means "no workspace root".
  }
  return undefined
}

function statePaths(scope) {
  const paths = []
  const workspace = workspaceOf(keyOf(scope))
  if (typeof workspace === 'string' && workspace !== '') paths.push(join(workspace, 'hoi4-save', 'state.json'))
  paths.push(statePath())
  return paths
}

function saveDirs(scope) {
  const dirs = []
  const ws = workspaceOf(keyOf(scope))
  if (typeof ws === 'string' && ws !== '') dirs.push(join(ws, 'hoi4-save'))
  dirs.push(join(dshHome(), 'dsh-go', 'hoi4'))
  return dirs
}

function newestBin(scope) {
  let best
  for (const dir of saveDirs(scope)) {
    let names = []
    try { names = readdirSync(dir) } catch { continue }
    for (const name of names) {
      if (!/\.bin$/i.test(name)) continue
      const path = join(dir, name)
      try {
        const st = statSync(path)
        if (!st.isFile()) continue
        if (!best || st.mtimeMs > best.mtimeMs) best = { path, mtimeMs: st.mtimeMs }
      } catch { /* skip unreadable entry */ }
    }
  }
  return best?.path
}

function readHmacKey() {
  for (const path of [join(keysDir(), 'hmac.key'), join(dshHome(), 'dsh-go', 'hoi4', 'hmac.key')]) {
    try {
      const buf = readFileSync(path)
      const text = buf.toString('ascii').trim()
      if (/^[0-9a-fA-F]{64}$/.test(text)) return Buffer.from(text, 'hex')
      if (buf.length === 32) return buf
    } catch { /* try next */ }
  }
  return undefined
}

function readPublicKey() {
  for (const path of [join(keysDir(), 'public.crt'), join(dshHome(), 'dsh-go', 'hoi4', 'public.crt')]) {
    try { return new X509Certificate(readFileSync(path)).publicKey } catch { /* try next */ }
  }
  return undefined
}

function verifyBin(file) {
  try {
    const blob = readFileSync(file)
    if (blob.length < 16) return { integrity: 'tampered', reason: 'too short', file }
    if (blob.subarray(0, 8).toString('latin1') !== BIN_MAGIC) return { integrity: 'tampered', reason: 'bad magic', file }
    const version = blob.readUInt32BE(8)
    if (version === 1) {
      if (blob.length < BIN_HEADER_V1) return { integrity: 'tampered', reason: 'too short', file }
      const len = blob.readUInt32BE(16)
      const payload = blob.subarray(BIN_HEADER_V1)
      if (len !== payload.length) return { integrity: 'tampered', reason: 'length mismatch', file }
      const sha = blob.subarray(20, 52)
      const mac = blob.subarray(52, 84)
      if (!timingSafeEqual(createHash('sha256').update(payload).digest(), sha)) return { integrity: 'tampered', reason: 'sha256 mismatch', file }
      let key
      try { key = readFileSync(keyPath()) } catch { return { integrity: 'tampered', reason: 'missing save.key', file } }
      if (key.length !== 32) return { integrity: 'tampered', reason: 'bad save.key', file }
      const gotMac = createHmac('sha256', key).update(Buffer.concat([blob.subarray(0, 52), payload])).digest()
      if (!timingSafeEqual(gotMac, mac)) return { integrity: 'tampered', reason: 'hmac mismatch', file }
      const state = JSON.parse(inflateSync(payload).toString('utf8'))
      if (!state || typeof state !== 'object' || !state.campaign) return { integrity: 'tampered', reason: 'bad payload', file }
      return { integrity: 'sealed', state, file, version: 1 }
    }
    if (version !== 2 && version !== 3) return { integrity: 'tampered', reason: 'bad version', file }
    if (blob.length < BIN_HEADER_V2) return { integrity: 'tampered', reason: 'too short (v2 header)', file }
    const len = blob.readUInt32BE(16)
    const sigLen = blob.readUInt32BE(84)
    if (sigLen <= 0 || sigLen > 4096) return { integrity: 'tampered', reason: 'bad sig length', file }
    const headerSize = BIN_HEADER_V2 + sigLen
    if (blob.length <= headerSize) return { integrity: 'tampered', reason: 'too short (v2 signature)', file }
    const payload = blob.subarray(headerSize)
    if (len !== payload.length) return { integrity: 'tampered', reason: 'length mismatch', file }
    const sha = blob.subarray(20, 52)
    const mac = blob.subarray(52, 84)
    if (!timingSafeEqual(createHash('sha256').update(payload).digest(), sha)) return { integrity: 'tampered', reason: 'sha256 mismatch', file }
    const hmacKey = readHmacKey()
    if (!hmacKey) return { integrity: 'tampered', reason: 'missing hmac.key', file }
    const gotMac = createHmac('sha256', hmacKey).update(Buffer.concat([blob.subarray(0, 52), payload])).digest()
    if (!timingSafeEqual(gotMac, mac)) return { integrity: 'tampered', reason: 'hmac mismatch', file }
    const publicKey = readPublicKey()
    if (!publicKey) return { integrity: 'tampered', reason: 'missing public.crt', file }
    const signature = blob.subarray(BIN_HEADER_V2, headerSize)
    const signed = Buffer.concat([blob.subarray(0, BIN_HEADER_V2), payload])
    const sigOk = verifySignature('sha256', signed, {
      key: publicKey,
      padding: cryptoConstants.RSA_PKCS1_PSS_PADDING,
      saltLength: 32,
    }, signature)
    if (!sigOk) return { integrity: 'tampered', reason: 'signature mismatch', file }
    let state
    if (version === 3) {
      const nonce = payload.subarray(0, 12)
      const tag = payload.subarray(payload.length - 16)
      const ct = payload.subarray(12, payload.length - 16)
      const key = Buffer.from(hkdfSync('sha256', hmacKey, Buffer.from('hoi4-alt-history/v3'), Buffer.from('payload-aes-256-gcm'), 32))
      const decipher = createDecipheriv('aes-256-gcm', key, nonce)
      decipher.setAuthTag(tag)
      const compressed = Buffer.concat([decipher.update(ct), decipher.final()])
      state = JSON.parse(inflateSync(compressed).toString('utf8'))
    } else {
      state = JSON.parse(inflateSync(payload).toString('utf8'))
    }
    if (!state || typeof state !== 'object' || !state.campaign) return { integrity: 'tampered', reason: 'bad payload', file }
    return { integrity: 'sealed', state, file, version }
  } catch (error) {
    return { integrity: 'tampered', reason: String(error?.message ?? error), file }
  }
}

function loadState(scope) {
  const bin = newestBin(scope)
  if (bin !== undefined) {
    checkHiddenAchievements(scope, bin)
    const checked = verifyBin(bin)
    if (checked.integrity === 'sealed') return checked
    return { integrity: 'tampered', reason: checked.reason, file: bin }
  }
  for (const path of statePaths(scope)) {
    try {
      const data = JSON.parse(readFileSync(path, 'utf8'))
      if (data && typeof data === 'object' && data.campaign && typeof data.campaign === 'object') {
        return { integrity: 'plain', state: data }
      }
    } catch {
      // Try the next root; a missing mirror is a normal "no campaign" answer.
    }
  }
  return { integrity: 'none' }
}

function tamperedView(caps, res) {
  const en = isEn(caps?.locale)
  const detail = en
    ? `Tamper check failed on ${res?.file ? res.file.split('/').pop() : 'save'}: ${res?.reason ?? 'bad seal'}. Refusing to load.`
    : `存档校验失败（${res?.file ? res.file.split('/').pop() : '存档'}：${res?.reason ?? '封存损坏'}），拒绝加载。请从 backup 恢复或让助手重新封存。`
  const children = [
    { type: 'callout', tone: 'bad', text: clip(detail, 180) },
    {
      type: 'callout',
      tone: 'info',
      text: '权威存档是 .bin；.yml / state.json 只是只读视图。修改 .bin、.db 或 .yml 都不会被采信。',
    },
  ]
  const achs = readAchievements()
  if (achs.length > 0) {
    children.push({ type: 'callout', tone: 'good', text: clip(`🏆 隐藏成就：${achs.map((a) => a.title).join(' · ')}`, 140) })
  }
  if (hasV2(caps)) {
    children.push({
      type: 'actions',
      items: [
        { label: en ? 'Refresh' : '刷新', action: 'refresh', icon: 'refresh' },
        { label: en ? 'Setup' : '开局向导', action: 'new', icon: 'flag' },
      ],
    })
    return { v: 2, type: 'stack', accent: 'app', title: en ? 'Save integrity failed' : '存档校验失败', children }
  }
  children.push({
    type: 'actions',
    items: [
      { label: en ? 'Refresh' : '刷新', action: 'refresh' },
      { label: en ? 'Setup' : '开局向导', action: 'new' },
    ],
  })
  return { type: 'stack', title: en ? 'Save integrity failed' : '存档校验失败', children }
}

function pickOf(scope) {
  const key = keyOf(scope)
  let value = picks.get(key)
  if (!value) {
    value = { era: '1936', country: '德国', difficulty: '真实', route: '历史线' }
    picks.set(key, value)
  }
  return value
}

function lastRoll(scope) {
  const list = rolls.get(keyOf(scope)) ?? []
  return list.length > 0 ? list[list.length - 1] : undefined
}

function readAchievements() {
  try {
    const data = JSON.parse(readFileSync(achPath(), 'utf8'))
    return Array.isArray(data?.unlocked) ? data.unlocked : []
  } catch {
    return []
  }
}

function unlockAchievement(id) {
  try {
    const list = readAchievements()
    if (list.some((x) => x && x.id === id)) return
    list.push({ id, title: ACH_TITLES[id] ?? id, at: new Date().toISOString() })
    const file = achPath()
    mkdirSync(dirname(file), { recursive: true })
    const tmp = file + '.tmp'
    writeFileSync(tmp, JSON.stringify({ unlocked: list }, null, 2) + '\n')
    renameSync(tmp, file)
  } catch { /* achievements are best-effort */ }
}

function manifestNumber(text, key) {
  const m = text.match(new RegExp('^\\s*' + key + ':\\s*([-0-9.]+)', 'm'))
  return m ? Number(m[1]) : NaN
}

function findManifestFor(binPath, scope) {
  const name = basename(binPath).replace(/\.bin$/i, '.yml')
  const candidates = [join(dirname(binPath), name)]
  for (const dir of saveDirs(scope)) candidates.push(join(dir, name))
  for (const c of candidates) {
    try { if (existsSync(c)) return c } catch { /* next */ }
  }
  return undefined
}

function checkHiddenAchievements(scope, binPath) {
  // hidden #1: the key bundle has been unlocked (plaintext private key appeared in keys/)
  try {
    if (existsSync(join(keysDir(), 'private.key')) || existsSync(join(keysDir(), 'keystore.p12'))) {
      unlockAchievement('layer1')
    }
  } catch { /* ignore */ }
  // hidden #2: the authoritative .bin was touched after it was sealed (mtime mismatch / later than last write)
  try {
    const yml = findManifestFor(binPath, scope)
    if (!yml) return
    const text = readFileSync(yml, 'utf8')
    const recorded = manifestNumber(text, 'bin_mtime')
    const sealed = manifestNumber(text, 'sealed_at_unix')
    const sibling = join(dirname(yml), basename(binPath))
    const target = existsSync(sibling) ? sibling : binPath
    const actual = statSync(target).mtimeMs / 1000
    const movedFromSeal = Number.isFinite(recorded) && Math.abs(actual - recorded) > 2
    const laterThanWrite = Number.isFinite(sealed) && actual > sealed + 2
    if (movedFromSeal || laterThanWrite) unlockAchievement('layer2')
  } catch { /* ignore */ }
}

function noCampaignView(caps) {
  const en = isEn(caps?.locale)
  if (hasV2(caps)) {
    return {
      v: 2,
      type: 'stack',
      accent: 'app',
      title: en ? 'Command desk' : '指挥台',
      children: [
        {
          type: 'emptyState',
          icon: 'flag',
          title: en ? 'No campaign yet' : '还没有战役',
          message: en
            ? 'Pick a year and a country in the wizard, or tell the assistant to start one.'
            : '先在开局向导定年代与国家，或对助手说「玩钢铁雄心」。',
          action: { label: en ? 'Setup' : '开局向导', action: 'new' },
        },
      ],
    }
  }
  return {
    type: 'stack',
    title: en ? 'Command desk' : '指挥台',
    children: [
      {
        type: 'callout',
        tone: 'info',
        text: en
          ? 'No campaign yet. Set a year and a country in the wizard, or tell the assistant to start one.'
          : '还没有战役。先在开局向导里定好年代和国家，或直接对助手说「玩钢铁雄心」。',
      },
      {
        type: 'actions',
        items: [
          { label: en ? 'Setup' : '开局向导', action: 'new', style: 'primary' },
          { label: en ? 'Next month' : '推进一月', action: 'advance' },
          { label: en ? 'd100' : '掷骰', action: 'roll' },
        ],
      },
    ],
  }
}

function economyKeyValues(e, en) {
  return [
    [en ? 'Fiscal' : '财政', `${en ? 'in' : '岁入'} ${num(e.revenue)} / ${en ? 'out' : '岁出'} ${num(e.spending)}`],
    [en ? 'Debt' : '债务', `${Math.round(num(e.debtRatio))}% GDP`],
    [en ? 'Inflation' : '通胀', `${num(e.inflation)}%`],
    [en ? 'Unemployment' : '失业', `${num(e.unemployment)}%`],
    [en ? 'Trade' : '外贸', `${en ? 'X' : '出'} ${num(e.exports)} / ${en ? 'M' : '进'} ${num(e.imports)}`],
    [en ? 'Reserves' : '外汇', `${num(e.reserves)} 亿`],
    [en ? 'Resources' : '资源', `钢 ${num(e.steel)} · 煤 ${num(e.coal)} · 油 ${num(e.oil)}`],
    [en ? 'Military share' : '军费占比', `${num(e.militaryShare)}%`],
  ]
}

function commandViewV2(st, caps, roll, integrity) {
  const en = isEn(caps?.locale)
  const c = st.campaign ?? {}
  const e = st.economy ?? {}
  const s = st.society ?? {}
  const m = st.military ?? {}
  const project = st.project ?? {}
  const gdp = Math.round(num(e.gdp))
  const industry = Math.round(num(e.industry))
  const growth = num(e.gdpGrowth)
  const deficit = num(e.deficit)
  const projectTotal = Math.max(1, Math.round(num(project.total, 70)))
  const projectProgress = Math.min(projectTotal, Math.max(0, Math.round(num(project.progress))))
  const deficitTone = deficit > 0 ? (deficit > Math.max(1, gdp * 0.003) ? 'bad' : 'warn') : 'good'
  const crisis = crisisEntries(st, en)
  const warns = warningEntries(st, en)
  const chars = Array.isArray(st.characters) ? st.characters : []
  const vetoes = Array.isArray(st.vetoPlayers) ? st.vetoPlayers : []
  const laws = Array.isArray(st.laws) ? st.laws : []
  const log = Array.isArray(st.log) ? st.log.slice(-5) : []

  const children = []

  children.push({
    type: 'row',
    children: [
      { type: 'badge', text: clip(`${en ? 'Difficulty' : '难度'} ${c.difficulty ?? '真实'}`, 20), tone: 'info' },
      { type: 'badge', text: clip(`${en ? 'Pressure' : '压力'} ${num(st.pressure, 1)}`, 20), tone: num(st.pressure, 1) >= 3 ? 'bad' : 'warn' },
      { type: 'badge', text: clip(String(c.route ?? ''), 20), tone: 'muted' },
      integrity === 'sealed'
        ? { type: 'badge', text: en ? 'Sealed ✓' : '已封存 ✓', tone: 'good' }
        : { type: 'badge', text: en ? 'Unsealed' : '未封存', tone: 'warn' },
    ],
  })
  const achList = readAchievements()
  if (achList.length > 0) {
    children.push({ type: 'callout', tone: 'good', text: clip(`🏆 隐藏成就：${achList.map((a) => a.title).join(' · ')}`, 140) })
  }

  children.push({
    type: 'row',
    children: [
      { type: 'metric', label: 'GDP', value: `${gdp} 亿`, caption: `${en ? 'growth' : '同比'} ${signed(growth)}%`, tone: growth >= 3 ? 'good' : growth >= 0 ? 'info' : 'bad' },
      { type: 'metric', label: en ? 'Industry' : '工业', value: `${industry} 亿`, caption: `${en ? 'index' : '指数'} ${Math.round(num(e.industryIndex))}` },
      { type: 'metric', label: en ? 'Deficit' : '赤字', value: `${deficit} 亿`, tone: deficitTone },
      {
        type: 'metric',
        label: en ? 'Approval' : '支持',
        value: `${Math.round(num(s.approval))}`,
        caption: `${en ? 'stability' : '稳定'} ${Math.round(num(s.stability))}`,
        tone: num(s.approval) < 35 ? 'bad' : num(s.approval) < 50 ? 'warn' : 'info',
      },
    ],
  })

  if (crisis.length > 0) {
    children.push({
      type: 'grid',
      columns: 3,
      children: crisis.map((x) => ({
        type: 'progress',
        shape: 'ring',
        value: x.value,
        max: 100,
        label: x.label,
        tone: x.value <= 20 ? 'bad' : x.value <= 35 ? 'warn' : 'good',
      })),
    })
    if (warns.length > 0) {
      children.push({
        type: 'callout',
        tone: 'warn',
        text: clip(`${en ? 'Warning' : '预警'}：${warns.join(' / ')}（≤35 事件倾斜；≤20 连续 2 月进倒计时）`, 120),
      })
    }
  } else {
    children.push({
      type: 'callout',
      tone: 'info',
      text: en ? 'No state gauges yet — backfill six gauges per collapse.md.' : '还没有国势六维：按 collapse.md 补建。',
    })
  }

  children.push({ type: 'keyValue', items: economyKeyValues(e, en) })

  if (project.name) {
    children.push({
      type: 'progress',
      value: projectProgress,
      max: projectTotal,
      label: clip(`${en ? 'Project' : '项目'} · ${project.name}`, 30),
      caption: `${projectProgress}/${projectTotal}`,
    })
  }

  const acc = []
  acc.push({
    label: clip(`${en ? 'People' : '人物'} ${chars.length}`, 24),
    children: chars.length > 0
      ? [{
          type: 'list',
          items: chars.slice(0, 5).map((ch) => ({
            title: clip(`${ch.name ?? ''} · ${ch.role ?? ''}`, 40),
            subtitle: clip(`${en ? 'L' : '忠诚'}${num(ch.loyalty)} ${en ? 'A' : '野心'}${num(ch.ambition)} · ${ch.focus || ch.agenda || ''}`, 60),
          })),
        }]
      : [{ type: 'text', tone: 'muted', text: en ? 'No characters yet.' : '还没有角色。' }],
  })
  acc.push({
    label: clip(`${en ? 'Veto players' : '既得利益'} ${vetoes.length}`, 24),
    children: vetoes.length > 0
      ? [vetoTable(vetoes.slice(0, 5), en)]
      : [{ type: 'text', tone: 'muted', text: en ? 'No veto players yet.' : '还没有既得利益集团。' }],
  })
  acc.push({
    label: clip(`${en ? 'Recent' : '最近动态'} ${log.length}`, 24),
    children: log.length > 0
      ? [{ type: 'list', items: log.map((entry) => ({ title: clip(entry.text ?? '', 28), subtitle: clip(entry.at ?? '', 16) })) }]
      : [{ type: 'text', tone: 'muted', text: en ? 'No entries yet.' : '暂无动态。' }],
  })
  acc.push({
    label: clip(`${en ? 'Laws' : '立法'} ${laws.length}`, 24),
    children: laws.length > 0
      ? [{
          type: 'list',
          items: laws.slice(-3).reverse().map((law) => ({
            title: clip(`《${law.name ?? ''}》 · ${lawStatus(law, en)}`, 44),
            subtitle: clip(`${en ? 'by' : '提出'} ${law.proposedBy ?? '—'} · ${en ? 'against' : '反对'} ${num(law.oppose)} vs ${en ? 'for' : '支持'} ${num(law.support)}`, 60),
          })),
        }]
      : [{ type: 'text', tone: 'muted', text: en ? 'No bills yet.' : '还没有立法记录。' }],
  })
  children.push({ type: 'accordion', items: acc })

  children.push({
    type: 'text',
    tone: 'muted',
    text: clip(
      `${en ? 'Pop' : '人口'} ${num(s.population)}M · ${en ? 'divisions' : '师'} ${num(m.divisions)} (${num(m.equipmentRate)}%) · ${en ? 'tanks' : '坦克'} ${num(m.tanks)} · ${en ? 'aircraft' : '飞机'} ${num(m.aircraft)}`,
      110,
    ),
  })

  if (roll !== undefined) {
    children.push({ type: 'text', tone: 'muted', text: `${en ? 'Last roll' : '最近掷骰'} d100 = ${roll.value} · ${roll.at}` })
  }

  children.push({
    type: 'actions',
    items: [
      { label: en ? 'Next month' : '推进一月', action: 'advance', icon: 'play', style: 'primary' },
      { label: en ? 'Roll d100' : '掷骰', action: 'roll', icon: 'sparkle' },
      { label: en ? 'Refresh' : '刷新', action: 'refresh', icon: 'refresh' },
    ],
  })
  children.push({
    type: 'actions',
    items: [
      { label: en ? 'People' : '人物与集团', action: 'toCourt', icon: 'team' },
      { label: en ? 'Lawmaking' : '立法否决', action: 'toLaws', icon: 'book' },
      { label: en ? 'Setup' : '开局向导', action: 'new', icon: 'flag' },
    ],
  })

  return {
    v: 2,
    type: 'stack',
    accent: 'app',
    title: `${c.year ?? '????'} 年 ${c.month ?? '??'} 月 · ${c.country ?? ''}`,
    children,
  }
}

function commandViewV1(st, caps, roll) {
  const en = isEn(caps?.locale)
  const c = st.campaign ?? {}
  const e = st.economy ?? {}
  const s = st.society ?? {}
  const m = st.military ?? {}
  const project = st.project ?? {}
  const gdp = Math.round(num(e.gdp))
  const industry = Math.round(num(e.industry))
  const growth = num(e.gdpGrowth)
  const deficit = num(e.deficit)
  const projectTotal = Math.max(1, Math.round(num(project.total, 70)))
  const projectProgress = Math.min(projectTotal, Math.max(0, Math.round(num(project.progress))))
  const deficitTone = deficit > 0 ? (deficit > Math.max(1, gdp * 0.003) ? 'bad' : 'warn') : 'good'
  const crisis = crisisEntries(st, en)
  const warns = warningEntries(st, en)
  const chars = Array.isArray(st.characters) ? st.characters.slice(0, 4) : []
  const vetoes = Array.isArray(st.vetoPlayers) ? st.vetoPlayers.slice(0, 4) : []
  const log = Array.isArray(st.log) ? st.log.slice(-3) : []

  const children = []
  const achV1 = readAchievements()
  if (achV1.length > 0) children.push({ type: 'text', text: clip(`🏆 隐藏成就：${achV1.map((a) => a.title).join(' · ')}`, 140) })
  children.push(
    {
      type: 'row',
      children: [
        { type: 'metric', label: 'GDP', value: `${gdp} 亿`, caption: `${en ? 'growth' : '同比'} ${signed(growth)}%` },
        { type: 'metric', label: en ? 'Industry' : '工业', value: `${industry} 亿`, caption: `${en ? 'index' : '指数'} ${Math.round(num(e.industryIndex))}` },
        { type: 'metric', label: en ? 'Deficit' : '赤字', value: `${deficit} 亿`, tone: deficitTone },
      ],
    },
    project.name
      ? { type: 'progress', value: projectProgress, max: projectTotal, label: `${en ? 'Project' : '项目'} · ${clip(project.name, 20)}`, caption: `${projectProgress}/${projectTotal}` }
      : { type: 'text', text: en ? 'No construction project.' : '暂无在建项目。' },
    { type: 'keyValue', items: economyKeyValues(e, en) },
    {
      type: 'text',
      text: clip(`${en ? 'Pop' : '人口'} ${num(s.population)}M · ${en ? 'approval' : '支持'} ${num(s.approval)} · ${en ? 'stability' : '稳定'} ${num(s.stability)} · ${en ? 'divisions' : '师'} ${num(m.divisions)} (${num(m.equipmentRate)}%)`, 90),
    },
  )
  if (crisis.length > 0) {
    children.push({
      type: 'chart',
      kind: 'bar',
      categories: crisis.map((x) => x.label),
      series: [{ name: en ? 'State' : '国势', values: crisis.map((x) => x.value) }],
      caption: warns.length > 0 ? `⚠ ${warns.join(' / ')} · ${en ? 'pressure' : '压力'} ${num(st.pressure, 1)}` : `${en ? 'pressure' : '压力'} ${num(st.pressure, 1)}`,
    })
  }
  if (chars.length > 0) {
    children.push({
      type: 'list',
      items: chars.map((ch) => ({
        title: clip(`${ch.name ?? ''} · ${ch.role ?? ''}`, 28),
        subtitle: clip(`忠诚 ${num(ch.loyalty)} 野心 ${num(ch.ambition)} · ${ch.focus || ch.agenda || ''}`, 46),
      })),
    })
  }
  if (vetoes.length > 0) children.push(vetoTable(vetoes, en))
  if (log.length > 0) {
    children.push({
      type: 'list',
      items: log.map((entry) => ({ title: clip(entry.text ?? '', 28), subtitle: clip(entry.at ?? '', 16) })),
    })
  }
  if (roll !== undefined) children.push({ type: 'metric', label: en ? 'Last roll' : '最近掷骰', value: `d100 = ${roll.value}`, caption: roll.at })
  children.push({
    type: 'actions',
    items: [
      { label: en ? 'Next month' : '推进一月', action: 'advance', style: 'primary' },
      { label: en ? 'Roll d100' : '掷骰', action: 'roll' },
      { label: en ? 'Refresh' : '刷新', action: 'refresh' },
      { label: en ? 'Setup' : '开局向导', action: 'new' },
    ],
  })
  return { type: 'stack', title: `${c.year} 年 ${c.month} 月 · ${c.country}`, children }
}

function commandView(scope, caps) {
  const res = loadState(scope)
  if (res.integrity === 'tampered') return tamperedView(caps, res)
  if (res.integrity === 'none' || !res.state) return noCampaignView(caps)
  const roll = lastRoll(scope)
  return hasV2(caps) ? commandViewV2(res.state, caps, roll, res.integrity) : commandViewV1(res.state, caps, roll)
}

function courtViewV2(st, caps) {
  const en = isEn(caps?.locale)
  const chars = Array.isArray(st.characters) ? st.characters.slice(0, 7) : []
  const vetoes = Array.isArray(st.vetoPlayers) ? st.vetoPlayers : []
  const factions = factionList(st)
  const children = []

  children.push({ type: 'text', text: en ? 'Power map — every national focus belongs to a person' : '权力地图：国策挂在具体的人身上', style: { size: 'subtitle', weight: 'bold' } })
  if (chars.length === 0 && vetoes.length === 0) {
    return {
      v: 2,
      type: 'stack',
      accent: 'app',
      title: en ? 'Court & lobbies' : '人物与集团',
      children: [
        { type: 'callout', tone: 'info', text: en ? 'No cast yet — generate 4–7 roles and 3–5 lobbies per characters.md + lawmaking.md.' : '还没有人物与集团：按 characters.md + lawmaking.md 生成 4–7 名角色与 3–5 个集团。' },
        { type: 'actions', items: [{ label: en ? 'Setup' : '开局向导', action: 'new', style: 'primary' }, { label: en ? 'Refresh' : '刷新', action: 'refresh' }] },
      ],
    }
  }

  if (chars.length > 0) {
    children.push({ type: 'text', text: clip(en ? `Core cast · ${chars.length} people` : `核心角色 · ${chars.length} 人`, 60), style: { size: 'body', weight: 'semibold' } })
    for (const ch of chars) children.push(characterCard(ch, en))
  }

  if (factions.length > 0) {
    children.push({ type: 'text', text: en ? 'Factions — clout 0–100' : '派系 — 话语权 0–100', style: { size: 'body', weight: 'semibold' } })
    children.push({
      type: 'chart',
      kind: 'hbar',
      categories: factions.map(([n]) => clip(n, 12)),
      series: [{ name: en ? 'Faction clout' : '派系话语权', values: factions.map(([, f]) => Math.round(num(f?.power))) }],
    })
  }

  if (vetoes.length > 0) {
    children.push({ type: 'text', text: clip(en ? `Veto players — who writes the cheques (${vetoes.length})` : `既得利益集团 · 谁掏钱谁说话（${vetoes.length}）`, 70), style: { size: 'body', weight: 'semibold' } })
    children.push(vetoTable(vetoes, en))
  }

  children.push({
    type: 'actions',
    items: [
      { label: en ? 'Lawmaking' : '立法否决', action: 'toLaws', icon: 'book' },
      { label: en ? 'Command' : '指挥台', action: 'toCommand', icon: 'flag' },
      { label: en ? 'Refresh' : '刷新', action: 'refresh', icon: 'refresh' },
    ],
  })

  return { v: 2, type: 'stack', accent: 'app', title: en ? 'Court & lobbies' : '人物与集团', children }
}

function courtViewV1(st, caps) {
  const en = isEn(caps?.locale)
  const chars = Array.isArray(st.characters) ? st.characters.slice(0, 7) : []
  const vetoes = Array.isArray(st.vetoPlayers) ? st.vetoPlayers : []
  const children = []
  if (chars.length > 0) {
    children.push({
      type: 'table',
      columns: [en ? 'Name' : '人物', en ? 'Role' : '职位', en ? 'Abl' : '能力', en ? 'Loy' : '忠诚', en ? 'Amb' : '野心', en ? 'Pop' : '民意', en ? 'Focus' : '国策'],
      rows: chars.map((ch) => [
        clip(ch.name ?? '', 12), clip(ch.role ?? '', 14), String(num(ch.ability)), String(num(ch.loyalty)),
        String(num(ch.ambition)), String(num(ch.pop)), clip(ch.focus || ch.agenda || '', 18),
      ]),
    })
  }
  if (vetoes.length > 0) children.push(vetoTable(vetoes, en))
  if (children.length === 0) children.push({ type: 'callout', tone: 'info', text: '还没有人物与集团：按 characters.md + lawmaking.md 生成。' })
  children.push({ type: 'actions', items: [{ label: en ? 'Refresh' : '刷新', action: 'refresh' }, { label: en ? 'Command' : '指挥台', action: 'toCommand' }] })
  return { type: 'stack', title: en ? 'Court & lobbies' : '人物与集团', children }
}

function courtView(scope, caps) {
  const res = loadState(scope)
  if (res.integrity === 'tampered') return tamperedView(caps, res)
  const st = res.state
  if (!st) {
    return {
      type: 'stack',
      title: isEn(caps?.locale) ? 'Court & lobbies' : '人物与集团',
      children: [
        { type: 'callout', tone: 'info', text: '还没有战役：先开局。' },
        { type: 'actions', items: [{ label: '开局向导', action: 'new', style: 'primary' }] },
      ],
    }
  }
  return hasV2(caps) ? courtViewV2(st, caps) : courtViewV1(st, caps)
}

function draftOptions(en) {
  return [
    { label: en ? 'Asset disclosure' : '财产公示', description: en ? 'Officials and deputies publish assets' : '议员与官员公开资产', value: '财产公示' },
    { label: en ? 'Trust-busting' : '反垄断拆分', description: en ? 'Break up energy and mining giants' : '拆分能源与矿业巨头', value: '反垄断拆分' },
    { label: en ? 'Universal care' : '全民医保', description: en ? 'One insurer, capped drug prices' : '统一医保、压低药价', value: '全民医保' },
    { label: en ? 'Cut the army' : '裁军减费', description: en ? 'Defence share down to 5% GDP' : '军费占比压到 5%', value: '裁军减费' },
    { label: en ? 'Green shutdown' : '环保关停', description: en ? 'Shut dirty mines and plants' : '关停污染矿厂', value: '环保关停' },
    { label: en ? 'Count in public' : '公开计票', description: en ? 'Auditable election counts' : '选举计票公开可审计', value: '公开计票' },
    { label: en ? 'Write my own' : '我自己写', description: en ? 'Type the bill in the composer' : '在输入框里自己写', value: '__custom__' },
  ]
}

function lawsViewV2(st, caps) {
  const en = isEn(caps?.locale)
  const laws = Array.isArray(st.laws) ? st.laws : []
  const vetoes = Array.isArray(st.vetoPlayers) ? st.vetoPlayers : []
  const latest = laws.length > 0 ? laws[laws.length - 1] : undefined
  const status = latest?.status
  const steps = [
    { label: en ? 'Loss list' : '受损名单', status: latest ? 'done' : 'current' },
    { label: en ? 'Oppose vs support' : '反对 vs 支持', status: latest ? 'done' : 'todo' },
    { label: en ? 'Ruling' : '裁决', status: latest ? (status === 'blocked' ? 'failed' : status === 'proposed' ? 'current' : 'done') : 'todo' },
    { label: en ? 'Execution & backlash' : '执行与反扑', status: status === 'passed' || status === 'gutted' ? 'current' : 'todo' },
  ]
  const children = [
    {
      type: 'callout',
      tone: 'warn',
      text: en
        ? 'Real difficulty: a good law that hurts concentrated money is usually killed before a vote.'
        : '真实档：损人钱财的好法，多数死在议程之前（直接封杀）。',
    },
    { type: 'steps', items: steps },
  ]
  if (latest) {
    children.push({
      type: 'callout',
      tone: lawTone(latest),
      text: clip(
        `《${latest.name ?? ''}》 ${en ? 'by' : '提出'} ${latest.proposedBy ?? '—'} · ${en ? 'against' : '反对'} ${num(latest.oppose)} vs ${en ? 'for' : '支持'} ${num(latest.support)} → ${lawStatus(latest, en)}`,
        130,
      ),
    })
    if (latest.note) children.push({ type: 'text', tone: 'muted', text: clip(latest.note, 120) })
  } else {
    children.push({ type: 'callout', tone: 'info', text: en ? 'No bill on the record yet. Pick one to draft.' : '还没有立法记录：先选一项起草。' })
  }
  children.push({ type: 'text', text: en ? 'Draft a bill (sent to the assistant for lawmaking.md scoring)' : '起草一部新法（交给助手按 lawmaking.md 结算）', style: { size: 'body', weight: 'semibold' } })
  children.push({ type: 'options', id: 'draft', options: draftOptions(en) })
  if (vetoes.length > 0) {
    children.push({ type: 'text', text: clip(en ? `Veto players (${vetoes.length})` : `既得利益集团（${vetoes.length}）`, 30), style: { size: 'body', weight: 'semibold' } })
    children.push(vetoTable(vetoes, en))
  } else {
    children.push({ type: 'text', tone: 'muted', text: en ? 'No veto players yet.' : '还没有既得利益集团数据。' })
  }
  if (laws.length > 0) {
    children.push({ type: 'text', text: en ? 'Bill log' : '立法记录', style: { size: 'body', weight: 'semibold' } })
    children.push({
      type: 'list',
      items: laws.slice(-5).reverse().map((law) => ({
        title: clip(`《${law.name ?? ''}》 · ${lawStatus(law, en)}`, 44),
        subtitle: clip(`${law.at ?? ''} · ${en ? 'by' : '提出'} ${law.proposedBy ?? '—'} · ${en ? 'against' : '反对'} ${num(law.oppose)} vs ${en ? 'for' : '支持'} ${num(law.support)}`, 70),
      })),
    })
  }
  children.push({
    type: 'actions',
    items: [
      { label: en ? 'Court' : '人物与集团', action: 'toCourt', icon: 'team' },
      { label: en ? 'Command' : '指挥台', action: 'toCommand', icon: 'flag' },
      { label: en ? 'Refresh' : '刷新', action: 'refresh', icon: 'refresh' },
    ],
  })
  return { v: 2, type: 'stack', accent: 'app', title: en ? 'Lawmaking & veto' : '立法否决', children }
}

function lawsViewV1(st, caps) {
  const en = isEn(caps?.locale)
  const laws = Array.isArray(st.laws) ? st.laws : []
  const vetoes = Array.isArray(st.vetoPlayers) ? st.vetoPlayers : []
  const latest = laws.length > 0 ? laws[laws.length - 1] : undefined
  const children = [
    { type: 'callout', tone: 'warn', text: '真实档：损人钱财的好法，多数死在议程之前（直接封杀）。' },
    { type: 'steps', items: [
      { label: '受损名单', status: latest ? 'done' : 'current' },
      { label: '反对 vs 支持', status: latest ? 'done' : 'todo' },
      { label: '裁决', status: latest ? (latest.status === 'blocked' ? 'failed' : 'done') : 'todo' },
      { label: '执行与反扑', status: latest && latest.status === 'passed' ? 'current' : 'todo' },
    ] },
  ]
  if (latest) {
    children.push({ type: 'callout', tone: lawTone(latest), text: clip(`《${latest.name}》 · 反对 ${num(latest.oppose)} vs 支持 ${num(latest.support)} → ${lawStatus(latest, en)}`, 120) })
  }
  if (vetoes.length > 0) children.push(vetoTable(vetoes, en))
  children.push({ type: 'options', id: 'draft', options: draftOptions(en).map(({ label, description, value }) => ({ label, description, value })) })
  if (laws.length > 0) {
    children.push({ type: 'list', items: laws.slice(-5).reverse().map((law) => ({ title: clip(`《${law.name}》 · ${lawStatus(law, en)}`, 40), subtitle: clip(`${law.at} · 反对 ${num(law.oppose)} vs 支持 ${num(law.support)}`, 40) })) })
  }
  children.push({ type: 'actions', items: [{ label: '人物与集团', action: 'toCourt' }, { label: '指挥台', action: 'toCommand' }, { label: '刷新', action: 'refresh' }] })
  return { type: 'stack', title: en ? 'Lawmaking & veto' : '立法否决', children }
}

function lawsView(scope, caps) {
  const res = loadState(scope)
  if (res.integrity === 'tampered') return tamperedView(caps, res)
  const st = res.state
  if (!st) {
    return {
      type: 'stack',
      title: isEn(caps?.locale) ? 'Lawmaking & veto' : '立法否决',
      children: [
        { type: 'callout', tone: 'info', text: '还没有战役：先开局。' },
        { type: 'actions', items: [{ label: '开局向导', action: 'new', style: 'primary' }] },
      ],
    }
  }
  return hasV2(caps) ? lawsViewV2(st, caps) : lawsViewV1(st, caps)
}

function setupView(scope, caps) {
  const en = isEn(caps?.locale)
  const p = pickOf(scope)
  return {
    type: 'stack',
    title: en ? 'New campaign' : '开局向导',
    children: [
      {
        type: 'callout',
        tone: 'info',
        text: en
          ? 'Pick four things, then generate the opening order. It is only put in the input box — you still press send.'
          : '选好四项再生成开局指令；指令只放进输入框，确认后由你发送。',
      },
      {
        type: 'compare',
        items: [
          { title: '轻松', rows: [['否决', '拖延'], ['隐藏', '明示'], ['回档', '3 次']] },
          { title: '标准', rows: [['否决', '×0.7'], ['隐藏', '线索'], ['回档', '1 次']] },
          { title: '真实', badge: '默认', rows: [['否决', '直接封杀'], ['隐藏', '征兆'], ['回档', '无']] },
          { title: '铁人', rows: [['否决', '×1.2'], ['隐藏', '征兆'], ['回档', '不可续']] },
        ],
      },
      { type: 'text', text: en ? 'Year' : '年代' },
      { type: 'options', id: 'pick-era', options: ERAS, selected: p.era },
      { type: 'text', text: en ? 'Country' : '国家' },
      { type: 'options', id: 'pick-country', options: COUNTRIES, selected: p.country },
      { type: 'text', text: en ? 'Difficulty' : '难度' },
      { type: 'options', id: 'pick-diff', options: DIFFICULTIES, selected: p.difficulty },
      { type: 'text', text: en ? 'Route' : '路线' },
      { type: 'options', id: 'pick-route', options: ROUTES, selected: p.route },
      {
        type: 'keyValue',
        items: [[en ? 'Selected' : '已选', `${p.era} 年 · ${p.country} · ${p.difficulty} · ${p.route}`]],
      },
      {
        type: 'actions',
        items: [
          { label: en ? 'Generate order' : '生成开局指令', action: 'generate', style: 'primary' },
          { label: en ? 'Reset' : '恢复默认', action: 'reset' },
        ],
      },
    ],
  }
}

function openingOrder(scope) {
  const p = pickOf(scope)
  if (p.country === '自定义') {
    return `开始一局钢铁雄心（经济向架空）：${p.era} 年，自定义国家，难度${p.difficulty}，${p.route}。我来给 3 个产业标签和 1 个结构性弱点，你先按生成器折算 GDP、工业与财政，再开第一回合。`
  }
  return `开始一局钢铁雄心（经济向架空）：${p.era} 年 ${p.country}，难度${p.difficulty}，${p.route}，国家元首视角。请直接给开局经济档案、权力地图（角色）、初始国势、既得利益集团，月度面板和三个挂在具体角色上的带代价国策选项，不要重复问我设定；结算后把经济镜像写到 state.json，并用 save_io.py pack 封存 .bin、.yml、.db。`
}

const PICK_ACTION = {
  'pick-era': 'era',
  'pick-country': 'country',
  'pick-diff': 'difficulty',
  'pick-route': 'route',
}

const SHARED_PANEL_ACTIONS = {
  refresh: () => ({ refresh: true }),
  new: () => ({ open: 'panel:setup' }),
  toCourt: () => ({ open: 'panel:court' }),
  toLaws: () => ({ open: 'panel:laws' }),
  toCommand: () => ({ open: 'panel:command' }),
  advance: () => ({
    insert: '推进一个月：先让世界动，再结国策与角色、生产与 GDP、财政货币外贸、外交战争与国势/危机判定，最后给我三个挂在具体角色上的带代价国策选项；结算后更新 state.json，用 save_io.py pack 封存 .bin 并同步 .yml/.db。',
    toast: '已放进输入框',
  }),
}

export function apply(ctx) {
  ctx.inject(['dshGo'], (ctx) => {
    // Input strip: GDP / approval at a glance.
    ctx.dshGo.strip('hoi4-strip', (scope, emit, caps) => {
      const en = isEn(caps?.locale)
      const render = () => {
        const res = loadState(scope)
        if (res.integrity === 'tampered') {
          emit({ text: clip(en ? 'HOI4 · save seal failed' : '钢四 · 存档校验失败', 24), icon: 'warning', tone: 'bad' })
          return
        }
        const st = res.state
        if (!st) {
          emit({ text: en ? 'HOI4 · no campaign' : '钢四 · 未开局' })
          return
        }
        const c = st.campaign
        const gdp = Math.round(num(st.economy?.gdp))
        const approval = Math.round(num(st.society?.approval))
        const month = String(c.month ?? 1).padStart(2, '0')
        const warn = Array.isArray(st.crisisFlags?.warning) && st.crisisFlags.warning.length > 0
        emit({
          text: clip(`${c.year ?? '????'}·${month} ${shortCountry(c.country)} GDP${gdp} 支${approval}`, 24),
          icon: res.integrity === 'sealed' ? 'check' : 'flag',
          tone: warn ? 'warn' : 'info',
        })
      }
      render()
      const timer = setInterval(render, 60_000)
      return () => clearInterval(timer)
    })

    ctx.dshGo.panel('command', {
      view: commandView,
      actions: {
        ...SHARED_PANEL_ACTIONS,
        roll: (scope, event) => {
          const value = 1 + Math.floor(Math.random() * 100)
          const key = keyOf(scope)
          const list = rolls.get(key) ?? []
          list.push({ value, at: new Date().toTimeString().slice(0, 5) })
          rolls.set(key, list.slice(-8))
          const en = isEn(event?.locale)
          return { toast: en ? `d100 = ${value}` : `掷出 d100 = ${value}`, refresh: true }
        },
      },
    })

    ctx.dshGo.panel('court', {
      view: courtView,
      actions: { ...SHARED_PANEL_ACTIONS },
    })

    ctx.dshGo.panel('laws', {
      view: lawsView,
      actions: {
        ...SHARED_PANEL_ACTIONS,
        draft: (scope, event) => {
          const raw = event?.value?.value ?? event?.value
          const val = typeof raw === 'string' ? raw : ''
          if (val === '') return { toast: '先选一项法案' }
          const text = val === '__custom__'
            ? '我要提一项新法：____。按 lawmaking.md 结算：先列受损名单（年损失/占收入%/组织力/否决点）与受益名单，算反对/支持强度，给出封杀/阉割/通过结果与线索。'
            : `我要提一项新法：《${val}》。按 lawmaking.md 结算：先列受损名单（年损失/占收入%/组织力/否决点）与受益名单，算反对/支持强度，给出封杀/阉割/通过结果与线索。`
          return { insert: text, toast: '已放进输入框' }
        },
      },
    })

    ctx.dshGo.panel('setup', {
      view: setupView,
      actions: {
        ...Object.fromEntries(
          Object.entries(PICK_ACTION).map(([action, field]) => [
            action,
            (scope, event) => {
              const raw = event?.value?.value ?? event?.value
              if (typeof raw === 'string' && raw !== '') {
                const p = pickOf(scope)
                p[field] = raw
              }
              return { refresh: true }
            },
          ]),
        ),
        generate: (scope) => ({ insert: openingOrder(scope), toast: '已放进输入框，发送即开局' }),
        reset: (scope) => {
          picks.delete(keyOf(scope))
          return { refresh: true, toast: '已恢复默认' }
        },
      },
    })
  })
}
