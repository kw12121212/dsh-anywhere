import { describe, expect, it } from 'vitest'
import type { ConnectionSnapshot, ConnectionStatus } from '../../main/dsbot/connection'
import { STRINGS, langFrom, statusView } from './status'

const base: ConnectionSnapshot = {
  status: 'online',
  capabilityMode: 'declared',
  versionHint: null,
  counts: { bots: 19, rooms: 6, sections: 7, agents: 0 },
  revision: 1,
  lastEventAt: null
}

const ALL: ConnectionStatus[] = ['unconfigured', 'connecting', 'online', 'reconnecting', 'auth-expired', 'forbidden-host']
const HAN = /\p{Script=Han}/u

describe('langFrom', () => {
  it('English 系语言为 en，其余为 zh', () => {
    expect(langFrom('en-US')).toBe('en')
    expect(langFrom('EN')).toBe('en')
    expect(langFrom('zh-CN')).toBe('zh')
    expect(langFrom(undefined)).toBe('zh')
  })
})

describe('statusView', () => {
  it('每种状态的符号互不相同且都有文字标签（不只靠颜色）', () => {
    const icons = ALL.map((status) => statusView({ ...base, status }, 'zh').icon)
    expect(new Set(icons).size).toBe(ALL.length)
    for (const status of ALL) {
      expect(statusView({ ...base, status }, 'zh').label).not.toBe('')
    }
  })

  it('English 模式下所有可见文案无中文', () => {
    for (const status of ALL) {
      const view = statusView(
        { ...base, status, versionHint: { dsBot: '0.4.3', dsh: '?' }, capabilityMode: 'legacy', lastEventAt: 0 },
        'en'
      )
      const texts = [view.title, view.statusName, view.label, view.detail, view.versionHint, view.legacy, view.lastEvent]
        .concat(view.counts.map((c) => c.label))
        .concat(view.actions.map((a) => a.label))
      for (const text of texts) {
        expect(text ?? '').not.toMatch(HAN)
      }
    }
  })

  it('中英两套文案键齐全', () => {
    expect(Object.keys(STRINGS.en.statusLabel).sort()).toEqual(Object.keys(STRINGS.zh.statusLabel).sort())
    expect(Object.keys(STRINGS.en.statusDetail).sort()).toEqual(ALL.slice().sort())
  })

  it('缺失的计数不显示；版本提示与最近推送按快照显示', () => {
    const view = statusView(
      { ...base, counts: { bots: 2, rooms: null, sections: null, agents: null }, versionHint: { dsBot: '0.4.3', dsh: null }, lastEventAt: new Date(2026, 0, 1, 9, 5, 7).getTime() },
      'zh'
    )
    expect(view.counts).toEqual([{ label: 'Bot', value: 2 }])
    expect(view.versionHint).toContain('0.4.3')
    expect(view.versionHint).toContain('dsh ?')
    expect(view.lastEvent).toBe('最近推送：09:05:07')
  })

  it('按状态给出操作：会话失效打开设置、重连中可重试、在线无操作', () => {
    expect(statusView({ ...base, status: 'auth-expired' }, 'zh').actions.map((a) => a.action)).toEqual(['open-settings'])
    expect(statusView({ ...base, status: 'reconnecting' }, 'zh').actions.map((a) => a.action)).toEqual(['retry'])
    expect(statusView(base, 'zh').actions).toEqual([])
  })

  it('LEGACY 能力只在在线时提示', () => {
    expect(statusView({ ...base, capabilityMode: 'legacy' }, 'zh').legacy).not.toBeNull()
    expect(statusView({ ...base, status: 'connecting', capabilityMode: 'legacy' }, 'zh').legacy).toBeNull()
  })
})

describe('statusView 绑定家里电脑（desktop-home-access）', () => {
  it('按原因说明并给出对应操作，不提示粘贴 dsh-url', () => {
    const view = (kind: 'revoked' | 'code-rejected', lang: 'zh' | 'en') => statusView({ ...base, status: 'auth-expired', homeProblem: { kind } }, lang)
    expect(view('revoked', 'zh')).toMatchObject({ label: '这台电脑已被吊销', tone: 'bad', actions: [{ action: 'open-settings' }] })
    expect(view('code-rejected', 'zh').actions.map((a) => a.action)).toEqual(['retry', 'open-settings'])
    expect(view('revoked', 'zh').detail).not.toContain('dsh-url')
    expect(`${view('revoked', 'en').label}${view('revoked', 'en').detail}`).not.toMatch(HAN)
    expect(statusView({ ...base, status: 'reconnecting', homeProblem: { kind: 'revoked' } }, 'zh').label).toBe('重连中')
  })
})
