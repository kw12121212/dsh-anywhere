import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  SCENE_COLOR_LIMIT,
  allowedSourceColors,
  collectSceneColors,
  findPixelSourceFiles,
  main,
  validatePixelSources,
  validatePixelTokens
} from './pixel-tokens.mts'

const repoRoot = fileURLToPath(new URL('..', import.meta.url))

function validTokens(): Record<string, unknown> {
  return {
    botColors: {
      red: { light: '#E53935', dark: '#EF5350' },
      gray: { light: '#757575', dark: '#9E9E9E' }
    },
    pixel: {
      scene: {
        floor: { light: '#d8c39a', base: '#c2a878', dark: '#a0865c' },
        wall: { light: '#e6e1d6', base: '#cdc7b9', dark: '#a59e8f' },
        door: { light: '#7fa3b5', base: '#5b8296', dark: '#3e5f71' },
        corridor: { light: '#bcbfc6', base: '#9a9ea7', dark: '#767a84' },
        furniture: { light: '#c98f6b', base: '#a66b48', dark: '#7b4c32' },
        grass: { light: '#a8d45e', base: '#74b23e', dark: '#4e8a2c' },
        roof: { light: '#d9805c', base: '#b65a3b', dark: '#85402a' },
        roofAlt: { light: '#9fb6dd', base: '#6b87bd', dark: '#4a6297' },
        daylight: { dusk: '#4a4e73', night: '#141833', lamp: '#f2c66d' },
        outline: { ink: '#26262e' }
      },
      character: {
        skin: { light: '#f1c9a5', dark: '#b8825a' },
        hair: { dark: '#2b1d14', mid: '#7a4a2a', light: '#d8b56d' },
        status: {
          idle: '#8a8f98',
          working: '#2f7de1',
          waiting: '#e8a33d',
          error: '#d94a4a',
          done: '#4caf50',
          paused: '#7a5cc4',
          offline: '#4a4f58'
        }
      },
      botMainColors: { red: '#E53935', gray: '#757575' }
    }
  }
}

function tokensWith(mutate: (tokens: Record<string, any>) => void): Record<string, unknown> {
  const tokens = validTokens()
  mutate(tokens)
  return tokens
}

const tempDirs: string[] = []

function tempRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-anywhere-pixel-tokens-'))
  tempDirs.push(dir)
  return dir
}

function writeTokens(repo: string, content: string): void {
  const dir = join(repo, 'testdata', 'design')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'tokens.json'), content)
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true })
  }
  vi.restoreAllMocks()
})

describe('validatePixelTokens', () => {
  it('仓库根 tokens.json 的 pixel 段通过全部断言', () => {
    const tokens = JSON.parse(readFileSync(join(repoRoot, 'testdata', 'design', 'tokens.json'), 'utf8'))
    expect(validatePixelTokens(tokens)).toEqual([])
  })

  it('仓库根 pixel.scene 含 grass、roof、roofAlt 三组三阶与 daylight 三色，场景色板去重后为 28 色、仍在 32 色上限内', () => {
    const tokens = JSON.parse(readFileSync(join(repoRoot, 'testdata', 'design', 'tokens.json'), 'utf8'))
    const scene = tokens.pixel.scene as Record<string, Record<string, string>>
    expect(Object.keys(scene.grass!).sort()).toEqual(['base', 'dark', 'light'])
    expect(Object.keys(scene.roof!).sort()).toEqual(['base', 'dark', 'light'])
    expect(Object.keys(scene.roofAlt!).sort()).toEqual(['base', 'dark', 'light'])
    expect(Object.keys(scene.daylight!).sort()).toEqual(['dusk', 'lamp', 'night'])
    const distinct = new Set(collectSceneColors(tokens.pixel))
    expect(distinct.size).toBe(28)
    expect(distinct.size).toBeLessThanOrEqual(SCENE_COLOR_LIMIT)
    // 新增三组色值不得与既有场景色重复，否则白占去重预算。
    const legacy = collectSceneColors({
      ...tokens.pixel,
      scene: { ...scene, grass: undefined, roof: undefined, roofAlt: undefined, daylight: undefined }
    })
    expect(legacy).toHaveLength(16)
    expect(new Set(legacy).size).toBe(16)
    const added = [...Object.values(scene.grass!), ...Object.values(scene.roof!), ...Object.values(scene.roofAlt!)]
    expect(added).toHaveLength(9)
    expect(new Set(added).size).toBe(9)
    expect(legacy.some((color) => added.includes(color))).toBe(false)
    // electron-office-daylight 新增的灯光三色同样不得与既有 25 色重复。
    const daylight = Object.values(scene.daylight!)
    expect(daylight).toEqual(['#4a4e73', '#141833', '#f2c66d'])
    expect(new Set(daylight).size).toBe(3)
    expect([...legacy, ...added].some((color) => daylight.includes(color))).toBe(false)
  })

  it('结构完整且同源时无违例', () => {
    expect(validatePixelTokens(validTokens())).toEqual([])
  })

  it('顶层不是对象或缺少 pixel 段时直接报违例', () => {
    expect(validatePixelTokens('nope')).toEqual(['tokens.json 顶层不是对象'])
    expect(validatePixelTokens({ botColors: {} })).toEqual(['tokens.json 缺少 pixel 段'])
  })

  it('scene、character 与各材质缺键时报出具体路径', () => {
    const missingScene = tokensWith((t) => {
      delete t.pixel.scene
    })
    expect(validatePixelTokens(missingScene)).toContain('pixel.scene 缺失或不是对象')

    const missingMaterial = tokensWith((t) => {
      delete t.pixel.scene.door
    })
    expect(validatePixelTokens(missingMaterial)).toContain('pixel.scene.door 缺失或不是对象')

    const missingShade = tokensWith((t) => {
      delete t.pixel.scene.floor.dark
    })
    expect(validatePixelTokens(missingShade)).toContain('pixel.scene.floor.dark 缺失或不是字符串')

    const missingGrass = tokensWith((t) => {
      delete t.pixel.scene.grass
    })
    expect(validatePixelTokens(missingGrass)).toContain('pixel.scene.grass 缺失或不是对象')

    const missingRoofShade = tokensWith((t) => {
      delete t.pixel.scene.roof.dark
    })
    expect(validatePixelTokens(missingRoofShade)).toContain('pixel.scene.roof.dark 缺失或不是字符串')

    const missingRoofAlt = tokensWith((t) => {
      delete t.pixel.scene.roofAlt
    })
    expect(validatePixelTokens(missingRoofAlt)).toContain('pixel.scene.roofAlt 缺失或不是对象')

    const missingRoofAltShade = tokensWith((t) => {
      delete t.pixel.scene.roofAlt.dark
    })
    expect(validatePixelTokens(missingRoofAltShade)).toContain('pixel.scene.roofAlt.dark 缺失或不是字符串')

    const missingOutline = tokensWith((t) => {
      delete t.pixel.scene.outline
    })
    expect(validatePixelTokens(missingOutline)).toContain('pixel.scene.outline 缺失或不是对象')

    const missingDaylight = tokensWith((t) => {
      delete t.pixel.scene.daylight
    })
    expect(validatePixelTokens(missingDaylight)).toContain('pixel.scene.daylight 缺失或不是对象')

    const missingLamp = tokensWith((t) => {
      delete t.pixel.scene.daylight.lamp
    })
    expect(validatePixelTokens(missingLamp)).toContain('pixel.scene.daylight.lamp 缺失或不是字符串')

    const missingCharacter = tokensWith((t) => {
      delete t.pixel.character
    })
    expect(validatePixelTokens(missingCharacter)).toContain('pixel.character 缺失或不是对象')

    const missingStatus = tokensWith((t) => {
      delete t.pixel.character.status.error
    })
    expect(validatePixelTokens(missingStatus)).toContain('pixel.character.status.error 缺失或不是字符串')

    const missingSkin = tokensWith((t) => {
      delete t.pixel.character.skin.dark
    })
    expect(validatePixelTokens(missingSkin)).toContain('pixel.character.skin.dark 缺失或不是字符串')

    const missingHair = tokensWith((t) => {
      delete t.pixel.character.hair.mid
    })
    expect(validatePixelTokens(missingHair)).toContain('pixel.character.hair.mid 缺失或不是字符串')
  })

  it('scene 与 character 的色值必须是小写 #rrggbb', () => {
    for (const bad of ['#D8C39A', '#abc', '#zzzzzz', 'd8c39a']) {
      const tokens = tokensWith((t) => {
        t.pixel.scene.floor.light = bad
      })
      expect(validatePixelTokens(tokens)).toContain(`pixel 段 scene 与 character 的色值必须是小写 #rrggbb：${bad}`)
    }

    const upperDaylight = tokensWith((t) => {
      t.pixel.scene.daylight.dusk = '#4a4e73'.toUpperCase()
    })
    expect(validatePixelTokens(upperDaylight)).toContain('pixel 段 scene 与 character 的色值必须是小写 #rrggbb：#4A4E73')
  })

  it('场景色板去重后超过上限即报违例', () => {
    const tokens = tokensWith((t) => {
      t.pixel.scene.extra = {}
      for (let i = 0; i < SCENE_COLOR_LIMIT; i += 1) {
        t.pixel.scene.extra[`c${i}`] = `#${i.toString(16).padStart(6, '0')}`
      }
    })
    const colors = collectSceneColors(tokens.pixel)
    expect(new Set(colors).size).toBeGreaterThan(SCENE_COLOR_LIMIT)
    expect(validatePixelTokens(tokens)).toContain(
      `场景色板去重后 ${new Set(colors).size} 色，超过上限 ${SCENE_COLOR_LIMIT} 色`
    )
  })

  it('character 色不计入场景色板上限', () => {
    const tokens = tokensWith((t) => {
      for (let i = 0; i < SCENE_COLOR_LIMIT; i += 1) {
        t.pixel.character.status[`extra${i}`] = `#${i.toString(16).padStart(6, '0')}`
      }
    })
    const violations = validatePixelTokens(tokens)
    expect(violations.some((violation) => violation.includes('超过上限'))).toBe(false)
    // 多出来的键仍按未知键报出，不因不计入上限而静默放行
    expect(violations.some((violation) => violation.includes('pixel.character.status 出现未知键'))).toBe(true)
  })

  it('pixel、scene、character 与各材质出现未知键即报违例（场景色板不随明暗主题切换）', () => {
    const suffix = '（pixel 段键名固定，场景色板不随明暗主题切换）'
    const pixelExtra = tokensWith((t) => {
      t.pixel.themes = { dark: {} }
    })
    expect(validatePixelTokens(pixelExtra)).toContain(`pixel 出现未知键：themes${suffix}`)

    const sceneExtra = tokensWith((t) => {
      t.pixel.scene.rug = { light: '#111111', base: '#222222', dark: '#333333' }
    })
    expect(validatePixelTokens(sceneExtra)).toContain(`pixel.scene 出现未知键：rug${suffix}`)

    const shadeExtra = tokensWith((t) => {
      t.pixel.scene.floor.night = '#000000'
    })
    expect(validatePixelTokens(shadeExtra)).toContain(`pixel.scene.floor 出现未知键：night${suffix}`)

    const daylightExtra = tokensWith((t) => {
      t.pixel.scene.daylight.noon = '#ffffff'
    })
    expect(validatePixelTokens(daylightExtra)).toContain(`pixel.scene.daylight 出现未知键：noon${suffix}`)

    const characterExtra = tokensWith((t) => {
      t.pixel.character.outfit = { light: '#111111' }
    })
    expect(validatePixelTokens(characterExtra)).toContain(`pixel.character 出现未知键：outfit${suffix}`)
  })

  it('小人主色映射必须与 botColors 的 light 套逐字一致', () => {
    const wrongValue = tokensWith((t) => {
      t.pixel.botMainColors.red = '#e53935'
    })
    expect(validatePixelTokens(wrongValue)).toContain(
      'pixel.botMainColors.red 必须逐字等于 botColors.red.light（当前 #e53935，应为 #E53935）'
    )

    const missingKey = tokensWith((t) => {
      delete t.pixel.botMainColors.gray
    })
    expect(validatePixelTokens(missingKey)).toContain('pixel.botMainColors 缺少 botColors 的键：gray')

    const extraKey = tokensWith((t) => {
      t.pixel.botMainColors.teal = '#008080'
    })
    expect(validatePixelTokens(extraKey)).toContain('pixel.botMainColors 出现 botColors 没有的键：teal')

    const missingMapping = tokensWith((t) => {
      delete t.pixel.botMainColors
    })
    expect(validatePixelTokens(missingMapping)).toContain('pixel.botMainColors 缺失或不是对象')

    const missingBotColors = tokensWith((t) => {
      delete t.botColors
    })
    expect(validatePixelTokens(missingBotColors)).toContain('tokens.json 缺少 botColors 段，无法校验小人主色映射')
  })
})

describe('像素源码硬编码色值扫描', () => {
  it('只收集三端源码树中路径含 pixel 的源文件，并跳过构建与依赖目录', () => {
    const repo = tempRepo()
    mkdirSync(join(repo, 'android', 'app', 'src', 'main', 'kotlin', 'pixel'), { recursive: true })
    mkdirSync(join(repo, 'android', 'app', 'build', 'generated'), { recursive: true })
    mkdirSync(join(repo, 'android', 'app', 'src', 'main', 'kotlin', 'ui'), { recursive: true })
    writeFileSync(join(repo, 'android', 'app', 'src', 'main', 'kotlin', 'pixel', 'Scene.kt'), 'val a = 1')
    writeFileSync(join(repo, 'android', 'app', 'src', 'main', 'kotlin', 'pixel', 'notes.md'), '#d8c39a')
    writeFileSync(join(repo, 'android', 'app', 'build', 'generated', 'PixelGenerated.kt'), 'val c = "#123456"')
    writeFileSync(join(repo, 'android', 'app', 'src', 'main', 'kotlin', 'ui', 'ContentView.kt'), 'val c = "#123456"')

    const found = findPixelSourceFiles(repo).map((file) => file.replace(/\\/g, '/'))
    expect(found).toHaveLength(1)
    expect(found[0]).toContain('android/app/src/main/kotlin/pixel/Scene.kt')
  })

  it('令牌外色值报违例并带文件与行号，令牌内色值放行', () => {
    const repo = tempRepo()
    const dir = join(repo, 'android', 'app', 'src', 'main', 'kotlin', 'pixel')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'PixelScene.kt'), 'val ok = "#D8C39A"\nval bad = "#123456"\n')

    const allowed = allowedSourceColors(validTokens())
    expect(allowed.has('#d8c39a')).toBe(true)
    expect(allowed.has('#4a4e73')).toBe(true)
    const violations = validatePixelSources(repo, allowed)
    expect(violations).toEqual(['android/app/src/main/kotlin/pixel/PixelScene.kt:2 出现令牌外的硬编码色值 #123456'])
  })

  it('源码根目录不存在时返回空列表', () => {
    expect(validatePixelSources(tempRepo(), new Set())).toEqual([])
  })
})

describe('main', () => {
  it('合法仓库返回 0', () => {
    const repo = tempRepo()
    writeTokens(repo, JSON.stringify(validTokens()))
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    expect(main(repo)).toBe(0)
    expect(log).toHaveBeenCalledWith('像素令牌校验通过')
  })

  it('违例、非法 JSON 与缺文件都以非零退出并打印原因', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})

    const violating = tempRepo()
    writeTokens(violating, JSON.stringify(tokensWith((t) => {
      t.pixel.botMainColors.red = '#000000'
    })))
    expect(main(violating)).toBe(1)

    const broken = tempRepo()
    writeTokens(broken, '{not json')
    expect(main(broken)).toBe(1)
    expect(error).toHaveBeenCalledWith('像素令牌校验失败：tokens.json 不是合法 JSON')

    expect(main(tempRepo())).toBe(1)
    expect(error).toHaveBeenCalledWith(expect.stringContaining('无法读取'))
  })
})
