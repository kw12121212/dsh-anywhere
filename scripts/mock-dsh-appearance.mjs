// mock-dsh-server --manage --v043 的外观（dsbot043-appearance 模拟器）：
// 按 ds-bot 0.4.3 src/host/appearance.js 与 src/shared/appearance.js 源码核对的形态模拟：
// prefs.themes（my-* 主题表）、prefs.appearance.background（团队背景）、bots/rooms 条目的 background；
// set-prefs 的 themes/appearance 键（applyPrefs 由 set-prefs 用例调用）、set-chat-background（rt.save → 推进 revision）
// 与 background-picture（READS 白名单，只读宿主可读，不存在的 id 回 null）。
// 样例图片为固定 2x2 PNG，id 取其 sha256（与上游内容寻址一致）。v043=false 时本模块不启用。
import { createHash } from 'node:crypto'
import { deflateSync } from 'node:zlib'

// 2x2 红/蓝相间 PNG（IHDR + IDAT + IEND，CRC 程序化计算）：内容寻址 id = sha256(字节)
const chunk = (type, data) => {
  const crcTable = []
  for (let n = 0; n < 256; n += 1) {
    let c = n
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    crcTable[n] = c >>> 0
  }
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
  let crc = 0xffffffff
  for (const byte of body) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8)
  const out = Buffer.alloc(8 + body.length)
  out.writeUInt32BE(data.length, 0)
  body.copy(out, 4)
  out.writeUInt32BE((crc ^ 0xffffffff) >>> 0, 4 + body.length)
  return out
}
const PNG_BYTES = Buffer.concat([
  Buffer.from('89504e470d0a1a0a', 'hex'),
  chunk('IHDR', (() => { const b = Buffer.alloc(13); b.writeUInt32BE(2, 0); b.writeUInt32BE(2, 4); b[8] = 8; b[9] = 2; return b })()),
  chunk('IDAT', deflateSync(Buffer.from([0, 255, 0, 0, 30, 144, 255, 0, 0, 0, 255, 30, 144, 255]))),
  chunk('IEND', Buffer.alloc(0)),
])
const SAMPLE_IMAGE_ID = createHash('sha256').update(PNG_BYTES).digest('hex')
const SAMPLE_IMAGE = `data:image/png;base64,${PNG_BYTES.toString('base64')}`

const HEX = /^#[0-9a-f]{6}$/i
const IMAGE_ID = /^[0-9a-f]{64}$/
const USER_THEME = /^my-[a-z0-9-]{1,28}$/
const THEME_KEYS = ['bg', 'sidebar', 'bubble', 'card', 'text', 'user', 'userText', 'accent']
const invalid = (message) => Object.assign(new Error(message), { code: 'bot/invalid' })
const isHex = (value) => typeof value === 'string' && HEX.test(value)

// shared/appearance.js cleanBackground：只保留 kind 用到的字段与合法的公共参数
function cleanBackground(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw invalid('A background needs a kind')
  const common = {}
  if (value.blur !== undefined) {
    if (!Number.isInteger(value.blur) || value.blur < 0 || value.blur > 40) throw invalid('Blur is a whole number from 0 to 40')
    if (value.blur > 0) common.blur = value.blur
  }
  if (value.dim !== undefined) {
    if (!Number.isInteger(value.dim) || value.dim < 0 || value.dim > 80) throw invalid('Dim is a whole percent from 0 to 80')
    if (value.dim > 0) common.dim = value.dim
  }
  if (value.surface !== undefined) {
    if (!Number.isInteger(value.surface) || value.surface < 70 || value.surface > 100) throw invalid('Surface opacity is a whole percent from 70 to 100')
    common.surface = value.surface
  }
  switch (value.kind) {
    case 'color':
      if (!isHex(value.color)) throw invalid('A color background needs a #rrggbb color')
      return { kind: 'color', color: value.color.toLowerCase(), ...common }
    case 'gradient':
      if (!isHex(value.from) || !isHex(value.to)) throw invalid('A gradient needs two #rrggbb colors')
      if (value.angle !== undefined && (!Number.isInteger(value.angle) || value.angle < 0 || value.angle > 359)) throw invalid('The gradient angle is a whole number from 0 to 359')
      return { kind: 'gradient', from: value.from.toLowerCase(), to: value.to.toLowerCase(), angle: value.angle ?? 180, ...common }
    case 'image':
      if (typeof value.image !== 'string' || !IMAGE_ID.test(value.image)) throw invalid('An image background needs a saved picture')
      if (value.fit !== undefined && !['cover', 'contain', 'tile'].includes(value.fit)) throw invalid('Fit is one of cover, contain, tile')
      return { kind: 'image', image: value.image, ...(value.fit && value.fit !== 'cover' ? { fit: value.fit } : {}), ...common }
    default:
      throw invalid('A background is a color, a gradient or an image')
  }
}

// shared/appearance.js cleanTheme：label ≤40，明暗各 8 色
function cleanTheme(theme) {
  if (theme === null || typeof theme !== 'object') throw invalid('A theme needs a name and its light and dark colors')
  const label = String(theme.label ?? '').trim().slice(0, 40)
  if (label === '') throw invalid('A theme needs a name')
  const out = { label }
  for (const mode of ['light', 'dark']) {
    out[mode] = {}
    for (const key of THEME_KEYS) {
      const color = theme[mode]?.[key]
      if (!isHex(color)) throw invalid(`Theme ${mode}.${key} must be a #rrggbb color`)
      out[mode][key] = color.toLowerCase()
    }
  }
  return out
}

// 样例自定义主题（/mock/appearance?themes=1 下发；颜色与内置主题明显不同便于验收）
const SAMPLE_THEME = {
  label: 'Mock 夜航',
  light: { bg: '#eef4f7', sidebar: '#e4edf2', bubble: '#dce8ef', card: '#f6fafc', text: '#12232c', user: '#274b5e', userText: '#eef4f7', accent: '#2f6f8f' },
  dark: { bg: '#0d1a21', sidebar: '#122430', bubble: '#1b3340', card: '#152a35', text: '#e2edf2', user: '#3f7d99', userText: '#0d1a21', accent: '#6fb3d0' },
}

export function createAppearance({ pushLive, bump, v043, botsMap, roomsMap, prefs, readOnly }) {
  const invalidBot = () => Object.assign(new Error('Unknown Bot'), { code: 'bot/not-found' })
  const invalidRoom = () => Object.assign(new Error('Unknown group chat'), { code: 'bot/not-found' })

  /** set-prefs 的 themes/appearance 键（host appearance.js applyPrefs）；非法形态抛 bot/invalid。 */
  function applyPrefs(body) {
    const pr = prefs()
    if (body.appearance !== undefined) {
      if (body.appearance === null || typeof body.appearance !== 'object' || Array.isArray(body.appearance)) throw invalid('An appearance change names its fields')
      const next = { ...(pr.appearance ?? {}) }
      for (const [field, value] of Object.entries(body.appearance)) {
        if (field === 'background') {
          if (value === null) delete next.background
          else next.background = cleanBackground(value)
          continue
        }
        // 手机不会发送其余字段；未知字段与上游 FIELDS 校验一致拒绝
        throw invalid(`Unknown appearance field: ${field}`)
      }
      if (Object.keys(next).length === 0) delete pr.appearance
      else pr.appearance = next
    }
    if (body.themes !== undefined) {
      if (body.themes === null || typeof body.themes !== 'object' || Array.isArray(body.themes)) throw invalid('Themes are named by their ids')
      const themes = { ...(pr.themes ?? {}) }
      for (const [id, theme] of Object.entries(body.themes)) {
        if (!USER_THEME.test(id)) throw invalid('A theme of your own has an id that starts with my-')
        if (theme === null) delete themes[id]
        else themes[id] = cleanTheme(theme)
      }
      if (Object.keys(themes).length > 32) throw invalid('You can keep at most 32 themes of your own')
      if (Object.keys(themes).length === 0) delete pr.themes
      else pr.themes = themes
      // 删除在用 my-* 主题时同时删除 prefs.theme（上游回落默认）
      if (USER_THEME.test(pr.theme ?? '') && themes[pr.theme] === undefined) delete pr.theme
    }
  }

  const endpoints = {
    'set-chat-background'(p) {
      const owner = typeof p.roomId === 'string' ? roomsMap()[p.roomId] : botsMap()[String(p.botId ?? '')]
      if (owner === undefined) throw typeof p.roomId === 'string' ? invalidRoom() : invalidBot()
      if (p.background === null) delete owner.background
      else owner.background = cleanBackground(p.background)
      bump()
      pushLive()
      return owner.background ?? null
    },
    'background-picture'(p) {
      // READS 白名单：只读宿主可读；样例图按内容 id 命中，其余（含非法 id）为 null
      if (String(p.id ?? '') === SAMPLE_IMAGE_ID) return { id: SAMPLE_IMAGE_ID, mime: 'image/png', image: SAMPLE_IMAGE }
      return null
    },
  }

  function handle(endpoint, p, ok, fail) {
    if (!v043) return null
    if (!(endpoint in endpoints)) return null
    try {
      // 只有 background-picture 在 READS 白名单；set-chat-background 在只读宿主上拒绝
      if (endpoint !== 'background-picture' && readOnly() !== null) {
        throw Object.assign(new Error(readOnly()), { code: 'bot/read-only' })
      }
      return ok(endpoints[endpoint](p ?? {}))
    } catch (error) {
      return error.code ? { ok: false, error: { code: error.code, message: error.message, details: {} } } : fail(error.message)
    }
  }

  // /mock/appearance：?themes=0|1（种/清样例 my-* 主题）；?teamBg=<JSON 编码背景或 null>；
  // ?botBg=<botId>:<JSON 或 null>；?roomBg=<roomId>:<JSON 或 null>；?sample=1（种团队渐变背景+
  // 第一个 Bot 颜色背景+第一个群图片背景，便于验收）；?reset=1。写入走 bump+pushLive。
  function set(params) {
    if (!v043) return { v043: false }
    if (params.get('reset') === '1') {
      const pr = prefs()
      delete pr.themes
      delete pr.appearance
      for (const b of Object.values(botsMap())) delete b.background
      for (const r of Object.values(roomsMap())) delete r.background
    }
    const t = params.get('themes')
    if (t === '0' || t === '1') {
      const pr = prefs()
      if (t === '1') pr.themes = { 'my-mock': cleanTheme(SAMPLE_THEME) }
      else delete pr.themes
    }
    if (params.has('teamBg')) {
      const pr = prefs()
      const v = JSON.parse(params.get('teamBg') ?? 'null')
      if (v === null) delete pr.appearance
      else pr.appearance = { ...(pr.appearance ?? {}), background: cleanBackground(v) }
    }
    for (const [param, map] of [['botBg', botsMap], ['roomBg', roomsMap]]) {
      const spec = params.get(param)
      if (!spec) continue
      const at = spec.indexOf(':')
      const id = at > 0 ? spec.slice(0, at) : ''
      const owner = map()[id]
      const value = JSON.parse(spec.slice(at + 1) || 'null')
      if (owner !== undefined) {
        if (value === null) delete owner.background
        else owner.background = cleanBackground(value)
      }
    }
    if (params.get('sample') === '1') {
      const pr = prefs()
      pr.themes = { 'my-mock': cleanTheme(SAMPLE_THEME) }
      pr.appearance = { ...(pr.appearance ?? {}), background: cleanBackground({ kind: 'gradient', from: '#9ab6ff', to: '#f7c6d9' }) }
      const firstBot = Object.values(botsMap())[0]
      if (firstBot !== undefined) firstBot.background = cleanBackground({ kind: 'color', color: '#223344' })
      const firstRoom = Object.values(roomsMap())[0]
      if (firstRoom !== undefined) firstRoom.background = cleanBackground({ kind: 'image', image: SAMPLE_IMAGE_ID, blur: 6, dim: 20 })
    }
    bump()
    pushLive()
    return { imageId: SAMPLE_IMAGE_ID, prefs: prefs() }
  }

  return { handle, set, applyPrefs }
}
