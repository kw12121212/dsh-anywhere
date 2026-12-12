/**
 * 测试专用的装载助手：从仓库根读入场景规格、像素图集、设计令牌与 golden 夹具。
 *
 * 只有 *.test.ts 引用它；生产代码不 import 本文件。夹具是 ok 与 value 信封，这里取 value。
 */

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { type Atlas, parseAtlas } from './atlas'
import type { SceneSpec } from './spec'
import { parseSceneSpec } from './spec'
import { parsePixelTokens, type PixelTokens } from './tokens'

export const repoRoot = fileURLToPath(new URL('../../../', import.meta.url))

export function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, 'utf8')) as unknown
}

/** 夹具应答的 value 对象（去掉 ok 与 value 信封）。 */
export function envelopeValue(path: string): unknown {
  const envelope = readJson(path) as { value?: unknown }
  return envelope.value
}

export function fixturePath(fixtureId: string, file: 'state' | 'live' | 'previous-scene'): string {
  return `${repoRoot}testdata/pixel-office/fixtures/${fixtureId}/${file}.json`
}

export function loadSceneSpec(): SceneSpec {
  return parseSceneSpec(readFileSync(`${repoRoot}testdata/pixel-office/scene-spec.json`, 'utf8'))
}

export function loadAtlas(): Atlas {
  return parseAtlas(
    readJson(`${repoRoot}assets/pixel/generated/frames.json`),
    new Uint8Array(readFileSync(`${repoRoot}assets/pixel/generated/atlas.bin`))
  )
}

export function loadPixelTokens(): PixelTokens {
  return parsePixelTokens(readJson(`${repoRoot}testdata/design/tokens.json`))
}

export function loadExpected(expectedId: string): { coversRules: string[]; result: unknown } {
  return readJson(`${repoRoot}testdata/pixel-office/expected/${expectedId}.json`) as { coversRules: string[]; result: unknown }
}

/** 夹具的来源清单条目。 */
export function manifestEntry(fixtureId: string): { coversRules: string[]; files: Record<string, string>; tick: number } {
  const manifest = readJson(`${repoRoot}testdata/pixel-office/fixtures-manifest.json`) as { fixtures: { id: string; coversRules: string[]; files: Record<string, string>; tick: number }[] }
  const entry = manifest.fixtures.find((item) => item.id === fixtureId)
  if (entry === undefined) throw new Error(`夹具来源清单里没有 ${fixtureId}`)
  return entry
}
