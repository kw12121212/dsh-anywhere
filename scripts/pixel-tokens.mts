// 像素令牌校验（tech/design-tokens 的 design-tokens-single-source 的 pixel 段约束）：
// 仓库根 testdata/design/tokens.json 的 pixel 段是像素场景配色的唯一来源。本脚本断言
// 结构与键名完整且没有额外键（场景色板不随明暗主题切换）、场景色板去重后不超过 32 色、
// 小人主色映射与 botColors 的 light 套逐字一致、scene 与 character 的色值为小写 #rrggbb，
// 以及像素相关源码不出现令牌外的硬编码色值；违例逐条打印并以非零退出。完整回归命令尾部执行本脚本。
import { readFileSync, readdirSync } from 'node:fs'
import type { Dirent } from 'node:fs'
import { join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

/** 场景色板（pixel.scene）去重后的色值上限；character 色与小人主色映射不计入。 */
export const SCENE_COLOR_LIMIT = 32

/**
 * 八种材质各自必须具备的三阶：室内五种，加 pixel-town-mockup-review 为小镇效果图新增的
 * grass（草地）与 roof（屋顶），以及 pixel-town-tileset 定稿的第二屋顶色 roofAlt（蓝灰屋顶）；
 * 三组供小镇瓦片使用，渲染层暂不引用。
 */
export const MATERIALS = ['floor', 'wall', 'door', 'corridor', 'furniture', 'grass', 'roof', 'roofAlt'] as const
export const MATERIAL_SHADES = ['light', 'base', 'dark'] as const
export const SKIN_SHADES = ['light', 'dark'] as const
export const HAIR_SHADES = ['dark', 'mid', 'light'] as const
export const STATUS_KEYS = ['idle', 'working', 'waiting', 'error', 'done', 'paused', 'offline'] as const
/**
 * 昼夜灯光三色（electron-office-daylight）：dusk 傍晚叠加色、night 夜晚叠加色、lamp 路灯暖色；
 * 与材质三阶一样键名固定，只按时段取用、不随明暗主题切换。
 */
export const DAYLIGHT_KEYS = ['dusk', 'night', 'lamp'] as const

/** pixel 段及其子对象的固定键集：键名固定即不允许再塞入随明暗主题切换的变体。 */
export const PIXEL_KEYS = ['scene', 'character', 'botMainColors'] as const
export const SCENE_KEYS = [...MATERIALS, 'daylight', 'outline'] as const
export const CHARACTER_KEYS = ['skin', 'hair', 'status'] as const

/** pixel 段 scene 与 character 的色值格式：小写 #rrggbb。 */
export const PIXEL_COLOR_PATTERN = /^#[0-9a-f]{6}$/
/** 源码扫描用的色值字面量（大小写不敏感匹配，再与令牌集合比较）。 */
export const SOURCE_COLOR_PATTERN = /#[0-9a-fA-F]{6}\b/g
/** 只扫描 Android 源码树，且只扫描路径含 pixel 的源文件（桌面端已统一为 Electron，令牌经 CSS 变量消费，不走本扫描）。 */
export const PIXEL_SOURCE_ROOTS = ['android'] as const
export const PIXEL_SOURCE_EXTENSIONS = ['.kt', '.kts'] as const
export const SKIPPED_DIRS = ['node_modules', 'build', 'bin', 'obj', '.gradle', 'out', '.git'] as const

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function toPosix(path: string): string {
  return path.split(sep).join('/')
}

function collectLeaves(node: unknown): string[] {
  const colors: string[] = []
  const walk = (value: unknown): void => {
    if (typeof value === 'string') {
      colors.push(value)
      return
    }
    if (isRecord(value)) {
      for (const child of Object.values(value)) walk(child)
    }
  }
  walk(node)
  return colors
}

/** 收集 pixel.scene 下的全部色值叶子（顺序即文件顺序）；32 色上限只约束场景色板。 */
export function collectSceneColors(pixel: unknown): string[] {
  return isRecord(pixel) ? collectLeaves(pixel.scene) : []
}

/** 收集 pixel 段 scene 与 character 下的全部色值叶子（顺序即文件顺序）。 */
export function collectPixelColors(pixel: unknown): string[] {
  if (!isRecord(pixel)) return []
  return [...collectLeaves(pixel.scene), ...collectLeaves(pixel.character)]
}

/** pixel 段允许出现在源码里的全部色值（小写比较用）。 */
export function allowedSourceColors(tokens: unknown): Set<string> {
  const allowed = new Set<string>()
  if (!isRecord(tokens) || !isRecord(tokens.pixel)) return allowed
  for (const color of collectPixelColors(tokens.pixel)) allowed.add(color.toLowerCase())
  const botMain = tokens.pixel.botMainColors
  if (isRecord(botMain)) {
    for (const value of Object.values(botMain)) {
      if (typeof value === 'string') allowed.add(value.toLowerCase())
    }
  }
  return allowed
}

function requireOnlyKeys(
  group: Record<string, unknown>,
  path: string,
  allowed: readonly string[],
  violations: string[]
): void {
  const extra = Object.keys(group).filter((key) => !allowed.includes(key))
  if (extra.length > 0) {
    violations.push(`${path} 出现未知键：${extra.join('、')}（pixel 段键名固定，场景色板不随明暗主题切换）`)
  }
}

function requireShades(
  group: unknown,
  path: string,
  shades: readonly string[],
  violations: string[]
): void {
  if (!isRecord(group)) {
    violations.push(`${path} 缺失或不是对象`)
    return
  }
  for (const shade of shades) {
    if (typeof group[shade] !== 'string') violations.push(`${path}.${shade} 缺失或不是字符串`)
  }
  requireOnlyKeys(group, path, shades, violations)
}

/** 校验 tokens.json 的 pixel 段，返回违例列表（空数组表示通过）。 */
export function validatePixelTokens(tokens: unknown): string[] {
  const violations: string[] = []
  if (!isRecord(tokens)) return ['tokens.json 顶层不是对象']

  const pixel = tokens.pixel
  if (!isRecord(pixel)) return ['tokens.json 缺少 pixel 段']
  requireOnlyKeys(pixel, 'pixel', PIXEL_KEYS, violations)

  const scene = pixel.scene
  if (!isRecord(scene)) {
    violations.push('pixel.scene 缺失或不是对象')
  } else {
    requireOnlyKeys(scene, 'pixel.scene', SCENE_KEYS, violations)
    for (const material of MATERIALS) {
      requireShades(scene[material], `pixel.scene.${material}`, MATERIAL_SHADES, violations)
    }
    requireShades(scene.daylight, 'pixel.scene.daylight', DAYLIGHT_KEYS, violations)
    requireShades(scene.outline, 'pixel.scene.outline', ['ink'], violations)
  }

  const character = pixel.character
  if (!isRecord(character)) {
    violations.push('pixel.character 缺失或不是对象')
  } else {
    requireOnlyKeys(character, 'pixel.character', CHARACTER_KEYS, violations)
    requireShades(character.skin, 'pixel.character.skin', SKIN_SHADES, violations)
    requireShades(character.hair, 'pixel.character.hair', HAIR_SHADES, violations)
    requireShades(character.status, 'pixel.character.status', STATUS_KEYS, violations)
  }

  for (const color of collectPixelColors(pixel)) {
    if (!PIXEL_COLOR_PATTERN.test(color)) {
      violations.push(`pixel 段 scene 与 character 的色值必须是小写 #rrggbb：${color}`)
    }
  }
  const distinct = new Set(collectSceneColors(pixel))
  if (distinct.size > SCENE_COLOR_LIMIT) {
    violations.push(`场景色板去重后 ${distinct.size} 色，超过上限 ${SCENE_COLOR_LIMIT} 色`)
  }

  const botMain = pixel.botMainColors
  const botColors = tokens.botColors
  if (!isRecord(botMain)) {
    violations.push('pixel.botMainColors 缺失或不是对象')
  } else if (!isRecord(botColors)) {
    violations.push('tokens.json 缺少 botColors 段，无法校验小人主色映射')
  } else {
    const expected = Object.keys(botColors)
    const actual = Object.keys(botMain)
    const missing = expected.filter((key) => !actual.includes(key))
    const extra = actual.filter((key) => !expected.includes(key))
    if (missing.length > 0) violations.push(`pixel.botMainColors 缺少 botColors 的键：${missing.join('、')}`)
    if (extra.length > 0) violations.push(`pixel.botMainColors 出现 botColors 没有的键：${extra.join('、')}`)
    for (const name of expected) {
      if (!(name in botMain)) continue
      const dual = botColors[name]
      const expectedHex = isRecord(dual) ? dual.light : undefined
      if (botMain[name] !== expectedHex) {
        violations.push(
          `pixel.botMainColors.${name} 必须逐字等于 botColors.${name}.light（当前 ${String(botMain[name])}，应为 ${String(expectedHex)}）`
        )
      }
    }
  }

  return violations
}

/** 列出三端源码树中路径含 pixel 的源文件。 */
export function findPixelSourceFiles(repoRoot: string): string[] {
  const files: string[] = []
  const walk = (dir: string): void => {
    let entries: Dirent[]
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) {
        if ((SKIPPED_DIRS as readonly string[]).includes(entry.name)) continue
        walk(full)
        continue
      }
      if (!entry.isFile()) continue
      const rel = toPosix(relative(repoRoot, full)).toLowerCase()
      if (!rel.includes('pixel')) continue
      if (!PIXEL_SOURCE_EXTENSIONS.some((ext) => rel.endsWith(ext))) continue
      files.push(full)
    }
  }
  for (const root of PIXEL_SOURCE_ROOTS) walk(join(repoRoot, root))
  return files
}

/** 扫描像素相关源码，报告令牌集合之外的硬编码色值。 */
export function validatePixelSources(repoRoot: string, allowed: Set<string>): string[] {
  const violations: string[] = []
  for (const file of findPixelSourceFiles(repoRoot)) {
    const lines = readFileSync(file, 'utf8').split(/\r?\n/)
    const rel = toPosix(relative(repoRoot, file))
    lines.forEach((line, index) => {
      for (const match of line.matchAll(SOURCE_COLOR_PATTERN)) {
        if (!allowed.has(match[0].toLowerCase())) {
          violations.push(`${rel}:${index + 1} 出现令牌外的硬编码色值 ${match[0]}`)
        }
      }
    })
  }
  return violations
}

/** 校验指定仓库根：读 tokens.json、校验 pixel 段与像素源码，返回进程退出码。 */
export function main(repoRoot: string): number {
  const tokensPath = join(repoRoot, 'testdata', 'design', 'tokens.json')
  let raw: string
  try {
    raw = readFileSync(tokensPath, 'utf8')
  } catch {
    console.error(`像素令牌校验失败：无法读取 ${tokensPath}`)
    return 1
  }
  let tokens: unknown
  try {
    tokens = JSON.parse(raw)
  } catch {
    console.error('像素令牌校验失败：tokens.json 不是合法 JSON')
    return 1
  }
  const violations = [
    ...validatePixelTokens(tokens),
    ...validatePixelSources(repoRoot, allowedSourceColors(tokens))
  ]
  if (violations.length > 0) {
    for (const violation of violations) console.error(`像素令牌校验失败：${violation}`)
    return 1
  }
  console.log('像素令牌校验通过')
  return 0
}

const repoRoot = fileURLToPath(new URL('..', import.meta.url))
const selfPath = fileURLToPath(import.meta.url)
const entryPath = process.argv[1]
// 作为回归门禁不能静默放行：入口判定在 Windows 上按大小写不敏感比较，避免盘符大小写差异让门禁空转。
const isEntry =
  entryPath !== undefined &&
  (process.platform === 'win32'
    ? resolve(entryPath).toLowerCase() === selfPath.toLowerCase()
    : resolve(entryPath) === selfPath)
if (isEntry) {
  process.exit(main(repoRoot))
}
