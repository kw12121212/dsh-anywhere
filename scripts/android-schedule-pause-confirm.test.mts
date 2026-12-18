// 安卓定时任务暂停二次确认结构断言（android-schedule-pause-confirm）：
// 进行中任务点按「暂停」只打开 ConfirmDialog，取消不发请求并清空 pausing，确认后才发
// schedule-pause（active=false）；已暂停任务的「恢复」保持直接发送、不弹确认。
// Android :app 没有 Compose 单测环境，本测试按项目既有 scripts/*.test.mts 做法锁定端侧结构契约；
// 真机点按（取消无请求/确认发送/恢复直发）由变更的 device 证据覆盖。
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const repoRoot = fileURLToPath(new URL('..', import.meta.url))
const schedulePages = join(repoRoot, 'android/app/src/main/kotlin/work/keepwriting/dshanywhere/SchedulePages.kt')
const read = (path: string): string => readFileSync(path, 'utf8').replaceAll('\r\n', '\n')

/** 从给定位置找最近的 `{` 并按花括号配对取块（返回内部文本与结束位置）。 */
function braceBlock(src: string, from: number): { inner: string; after: number } {
  const open = src.indexOf('{', from)
  expect(open, 'missing opening brace').toBeGreaterThanOrEqual(0)
  let depth = 0
  for (let i = open; i < src.length; i++) {
    if (src[i] === '{') depth += 1
    else if (src[i] === '}') {
      depth -= 1
      if (depth === 0) return { inner: src.slice(open + 1, i), after: i + 1 }
    }
  }
  throw new Error('unbalanced braces')
}

function schedulesPageBody(src: string): string {
  const start = src.indexOf('fun SchedulesPage(')
  expect(start, 'missing fun SchedulesPage(').toBeGreaterThanOrEqual(0)
  return braceBlock(src, start).inner
}

describe('定时任务暂停二次确认（android-schedule-pause-confirm）', () => {
  it('进行中任务点暂停只设置 pausing 弹确认框；取消清空且不发请求，确认后才发 schedule-pause(active=false)', () => {
    const body = schedulesPageBody(read(schedulePages))
    expect(body, 'pausing 必须是与 deleting 独立的 Schedules.Task? 状态').toMatch(
      /var\s+pausing\s+by\s+remember\s*\{\s*mutableStateOf<Schedules\.Task\?>\(null\)\s*\}/,
    )

    const canPauseAt = body.indexOf('if (Schedules.canPause(view, t, now))')
    expect(canPauseAt, 'missing canPause 按钮分支').toBeGreaterThanOrEqual(0)
    const buttonAt = body.indexOf('TextButton(', canPauseAt)
    expect(buttonAt, 'missing 暂停/恢复按钮').toBeGreaterThanOrEqual(0)
    const clickAt = body.indexOf('onClick = {', buttonAt)
    expect(clickAt, 'missing 暂停/恢复按钮 onClick').toBeGreaterThanOrEqual(0)
    const click = braceBlock(body, clickAt).inner

    const activeAt = click.indexOf('if (t.status == "active")')
    expect(activeAt, 'onClick 必须按 t.status 区分暂停与恢复').toBeGreaterThanOrEqual(0)
    const activeBlock = braceBlock(click, activeAt)
    expect(activeBlock.inner, '暂停分支只记录待确认任务 pausing = t').toContain('pausing = t')
    expect(activeBlock.inner, '暂停分支不得直接发 schedule-pause（必须先确认）').not.toContain('schedule-pause')
    expect(activeBlock.inner, '暂停分支不得直接调用 act').not.toContain('act(')

    const rest = click.slice(activeBlock.after)
    expect(rest, '必须保留恢复分支（else）').toMatch(/^\s*else\s*\{/)
    const elseBlock = braceBlock(rest, rest.indexOf('else')).inner
    expect(elseBlock, '恢复保持原路径直接发送 schedule-pause').toContain('"schedule-pause"')
    expect(elseBlock, '恢复仍调用 act 发请求').toContain('act(')
    expect(elseBlock, '恢复必须发 Requests.pause(t, t.status != "active") 即 active=true，不能误发暂停').toContain(
      'Schedules.Requests.pause(t, t.status != "active")',
    )
    expect(elseBlock, '恢复不得再弹确认').not.toContain('pausing = t')

    const pauseLetAt = body.indexOf('pausing?.let')
    expect(pauseLetAt, 'missing pausing?.let 确认块').toBeGreaterThanOrEqual(0)
    const dialog = braceBlock(body, pauseLetAt).inner
    expect(dialog, '暂停确认复用 ConfirmDialog').toContain('ConfirmDialog(')
    expect(dialog, '确认框标题含任务名（中文）').toContain('暂停「${t.title}」？')
    expect(dialog, '确认框标题含任务名（英文）').toContain('Pause \\"${t.title}\\"?')
    expect(dialog, '确认框正文说明暂停后不自动运行、可随时恢复（中文）').toContain('暂停后不再自动运行，可随时恢复。')
    expect(dialog, '确认框正文说明暂停后不自动运行、可随时恢复（英文）').toContain('It will not run automatically until you resume it.')
    expect(dialog, '确认按钮为「暂停」').toContain('tr("暂停", "Pause")')
    expect(dialog, 'onDismiss 必须清空 pausing').toMatch(/onDismiss\s*=\s*\{\s*pausing\s*=\s*null\s*\}/)

    const confirmAt = dialog.indexOf('onConfirm')
    expect(confirmAt, 'missing onConfirm').toBeGreaterThanOrEqual(0)
    const confirmBlock = braceBlock(dialog, confirmAt).inner
    expect(confirmBlock, '确认后调用 act 发 schedule-pause').toContain('"schedule-pause"')
    expect(confirmBlock, '确认后发送暂停（active=false）').toContain('Schedules.Requests.pause(t, false)')

    const pauseRefs = body.match(/"schedule-pause"/g) ?? []
    expect(pauseRefs.length, 'SchedulesPage 内 "schedule-pause" 恰 2 处（恢复直发 + 暂停确认）').toBe(2)
  })
})
