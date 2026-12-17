/**
 * 设计令牌 pixel 段的强类型常量（tech/design-tokens：pixel 段是像素场景配色的唯一来源）。
 *
 * 色值只从仓库根 testdata/design/tokens.json 解析，本文件不写任何色值字面量。
 * 每个键都显式取值：tokens.json 少一个键会在这里抛错，单测再逐项锁定与文件一致。
 * 调用方读入文件后交给 parsePixelTokens，本模块不读文件系统，不依赖 DOM、Electron API 与 node 模块。
 */

import { asObject, nonEmptyString } from './json'

/** 井号加六位十六进制的色值。 */
export type HexColor = string

export interface SceneMaterialTokens {
  readonly light: HexColor
  readonly base: HexColor
  readonly dark: HexColor
}

export interface PixelTokens {
  readonly scene: {
    readonly floor: SceneMaterialTokens
    readonly wall: SceneMaterialTokens
    readonly door: SceneMaterialTokens
    readonly corridor: SceneMaterialTokens
    readonly furniture: SceneMaterialTokens
    /** 小镇瓦片的草地与屋顶色（pixel-town-mockup-review）；渲染层暂不引用。 */
    readonly grass: SceneMaterialTokens
    readonly roof: SceneMaterialTokens
    /** 第二屋顶色 roofAlt（pixel-town-tileset）：小镇建筑按序号偶奇在 roof / roofAlt 间确定性取色。 */
    readonly roofAlt: SceneMaterialTokens
    /** 昼夜灯光三色（electron-office-daylight）：傍晚 / 夜晚叠加色与路灯暖色；渲染层经 daylight.ts 内嵌常量零漂移锁定。 */
    readonly daylight: { readonly dusk: HexColor; readonly night: HexColor; readonly lamp: HexColor }
    readonly outline: { readonly ink: HexColor }
  }
  readonly character: {
    readonly skin: { readonly light: HexColor; readonly dark: HexColor }
    readonly hair: { readonly dark: HexColor; readonly mid: HexColor; readonly light: HexColor }
    readonly status: {
      readonly idle: HexColor
      readonly working: HexColor
      readonly waiting: HexColor
      readonly error: HexColor
      readonly done: HexColor
      readonly paused: HexColor
      readonly offline: HexColor
    }
  }
  readonly botMainColors: {
    readonly red: HexColor
    readonly orange: HexColor
    readonly yellow: HexColor
    readonly green: HexColor
    readonly cyan: HexColor
    readonly blue: HexColor
    readonly violet: HexColor
    readonly magenta: HexColor
    readonly gray: HexColor
    readonly deepseek: HexColor
  }
}

export class PixelTokenError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'PixelTokenError'
  }
}

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/

function group(raw: unknown, path: string): { [key: string]: unknown } {
  const object = asObject(raw)
  if (object === null) throw new PixelTokenError(`tokens.json 的 ${path} 缺失或不是对象`)
  return object
}

function hex(object: { [key: string]: unknown }, key: string, path: string): HexColor {
  const field = nonEmptyString(object[key])
  if (field === null || !HEX_COLOR.test(field)) throw new PixelTokenError(`tokens.json 的 ${path}.${key} 缺失或不是井号加六位十六进制的色值`)
  return field
}

function material(raw: unknown, path: string): SceneMaterialTokens {
  const object = group(raw, path)
  return { light: hex(object, 'light', path), base: hex(object, 'base', path), dark: hex(object, 'dark', path) }
}

function freeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null) {
    for (const key of Object.keys(value as object)) freeze((value as Record<string, unknown>)[key])
    Object.freeze(value)
  }
  return value
}

/** 解析 tokens.json 的 pixel 段并返回冻结的强类型常量。 */
export function parsePixelTokens(raw: unknown): PixelTokens {
  const root = group(raw, '根对象')
  const pixel = group(root.pixel, 'pixel')
  const scene = group(pixel.scene, 'pixel.scene')
  const character = group(pixel.character, 'pixel.character')
  const skin = group(character.skin, 'pixel.character.skin')
  const hair = group(character.hair, 'pixel.character.hair')
  const status = group(character.status, 'pixel.character.status')
  const botMainColors = group(pixel.botMainColors, 'pixel.botMainColors')
  // 放在既有的全部分组之后：既有缺键场景报出的第一个错误路径保持不变
  const daylight = group(scene.daylight, 'pixel.scene.daylight')
  const path = 'pixel.botMainColors'
  return freeze({
    scene: {
      floor: material(scene.floor, 'pixel.scene.floor'),
      wall: material(scene.wall, 'pixel.scene.wall'),
      door: material(scene.door, 'pixel.scene.door'),
      corridor: material(scene.corridor, 'pixel.scene.corridor'),
      furniture: material(scene.furniture, 'pixel.scene.furniture'),
      grass: material(scene.grass, 'pixel.scene.grass'),
      roof: material(scene.roof, 'pixel.scene.roof'),
      roofAlt: material(scene.roofAlt, 'pixel.scene.roofAlt'),
      daylight: {
        dusk: hex(daylight, 'dusk', 'pixel.scene.daylight'),
        night: hex(daylight, 'night', 'pixel.scene.daylight'),
        lamp: hex(daylight, 'lamp', 'pixel.scene.daylight')
      },
      outline: { ink: hex(group(scene.outline, 'pixel.scene.outline'), 'ink', 'pixel.scene.outline') }
    },
    character: {
      skin: { light: hex(skin, 'light', 'pixel.character.skin'), dark: hex(skin, 'dark', 'pixel.character.skin') },
      hair: { dark: hex(hair, 'dark', 'pixel.character.hair'), mid: hex(hair, 'mid', 'pixel.character.hair'), light: hex(hair, 'light', 'pixel.character.hair') },
      status: {
        idle: hex(status, 'idle', 'pixel.character.status'),
        working: hex(status, 'working', 'pixel.character.status'),
        waiting: hex(status, 'waiting', 'pixel.character.status'),
        error: hex(status, 'error', 'pixel.character.status'),
        done: hex(status, 'done', 'pixel.character.status'),
        paused: hex(status, 'paused', 'pixel.character.status'),
        offline: hex(status, 'offline', 'pixel.character.status')
      }
    },
    botMainColors: {
      red: hex(botMainColors, 'red', path),
      orange: hex(botMainColors, 'orange', path),
      yellow: hex(botMainColors, 'yellow', path),
      green: hex(botMainColors, 'green', path),
      cyan: hex(botMainColors, 'cyan', path),
      blue: hex(botMainColors, 'blue', path),
      violet: hex(botMainColors, 'violet', path),
      magenta: hex(botMainColors, 'magenta', path),
      gray: hex(botMainColors, 'gray', path),
      deepseek: hex(botMainColors, 'deepseek', path)
    }
  })
}
