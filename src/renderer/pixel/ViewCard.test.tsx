// @vitest-environment happy-dom
import { render } from 'preact'
import { afterEach, describe, expect, it } from 'vitest'
import { ViewCard } from './ViewCard'

afterEach(() => {
  render(null, document.body)
  document.body.innerHTML = ''
})

describe('ViewCard（electron-office-view-cards）', () => {
  it('渲染布局、指标、表格、图表与进度条段', () => {
    render(
      <ViewCard
        lang="en"
        title="Metrics"
        view={{
          type: 'stack',
          children: [
            { type: 'metric', label: 'Latency', value: '12ms' },
            { type: 'chart', kind: 'bar', categories: ['Mon', 'Tue'], series: [{ values: [5, 10] }] },
            { type: 'table', columns: [{ key: 'a', label: 'Col A' }], rows: [['val']] },
            { type: 'progress', label: 'Done', percent: 60 }
          ]
        }}
      />,
      document.body
    )
    expect(document.body.querySelector('[data-testid="pixel-view-card"]')?.getAttribute('data-degraded')).toBe('false')
    expect(document.body.querySelector('[data-view-type="chart"]')).toBeTruthy()
    expect(document.body.querySelector('[data-view-type="table"]')).toBeTruthy()
    expect(document.body.querySelector('[data-view-type="progress"]')).toBeTruthy()
  })

  it('畸形或未知组件树降级为只读摘要', () => {
    render(<ViewCard lang="zh" view={{ type: 'unknown-x', summary: '安全摘要' }} />, document.body)
    const degraded = document.body.querySelector('[data-testid="view-card-degraded"]')
    expect(degraded).toBeTruthy()
    expect(degraded?.textContent).toContain('安全摘要')
  })
})
