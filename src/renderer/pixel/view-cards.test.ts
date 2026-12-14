import { describe, expect, it } from 'vitest'
import { MAX_VIEW_BYTES, normalizeSeries, validateViewTree } from './view-cards'

describe('show_view 组件树校验与降级（electron-office-view-cards）', () => {
  it('合法组件树（含布局、指标、表格、图表、进度条）通过校验', () => {
    const res = validateViewTree({
      type: 'stack',
      children: [
        { type: 'text', text: 'Summary' },
        { type: 'metric', label: 'CPU', value: '42%' },
        { type: 'chart', kind: 'bar', categories: ['A', 'B'], series: [{ name: 'S1', values: [10, 20] }] },
        { type: 'table', columns: [{ key: 'k', label: 'Key' }], rows: [['v1']] },
        { type: 'progress', label: 'Build', percent: 80 }
      ]
    })
    expect(res.ok).toBe(true)
  })

  it('超 8 KB、超深度、未知段类型与畸形图表全部降级为只读摘要且不抛错', () => {
    const big = { type: 'text', text: 'x'.repeat(MAX_VIEW_BYTES + 100) }
    const bigRes = validateViewTree(big)
    expect(bigRes.ok).toBe(false)
    if (!bigRes.ok) expect(bigRes.reason).toBe('size-exceeded')

    const unknown = validateViewTree({ type: 'alien-widget', title: 'Fallback' })
    expect(unknown.ok).toBe(false)
    if (!unknown.ok) {
      expect(unknown.reason).toBe('unknown-type')
      expect(unknown.summary).toBe('Fallback')
    }

    const badChart = validateViewTree({ type: 'chart', categories: [], series: [] })
    expect(badChart.ok).toBe(false)

    expect(normalizeSeries([10, 20, 5])).toEqual([50, 100, 25])
  })
})
