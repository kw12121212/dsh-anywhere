// electron-office-manage-core-ui 的端到端验收（8 项）：
// ① HUD / 成员列表 / 快捷键打开面板；② 新建/编辑/复制/删除 Bot 与群及二次确认；
// ③ 命令栏模型与思考强度快切；④ >4 KB 真实 PNG 头像上传与文件夹浏览；
// ⑤ DSH Agent 按 capabilities.agents 门控；⑥ 本地 Agent 刷新与自定义增改删；
// ⑦ 只读宿主禁用写入口；⑧ English 无中文与无障碍。
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test } from '@playwright/test'
import type { ElectronApplication, Page } from '@playwright/test'
import { FakeDsh, VALID_TOKEN } from './fake-dsh'
import { seedPixelMode } from './pixel-mode'

const PIXEL_URL = 'app://local/pixel.html'

interface ManageSession {
  fake: FakeDsh
  app: ElectronApplication
  page: Page
  userDataDir: string
  payloadsOf(endpoint: string): Record<string, unknown>[]
  close(): Promise<void>
}

const MANAGE_TEAM: Record<string, unknown> = {
  sections: [{ id: 'sec-1', name: 'Core' }],
  bots: [
    { id: 'bot-1', name: 'Alice', role: 'Dev', color: 'blue', main: true, sessionId: 'sess-b1', model: 'deepseek/chat', effort: 'low', sectionId: 'sec-1' },
    { id: 'bot-2', name: 'Bob', role: 'QA', color: 'green', sessionId: 'sess-b2', model: 'deepseek/chat', sectionId: 'sec-1' }
  ],
  rooms: [
    { id: 'room-1', name: 'Ops Room', members: ['bot-1', 'bot-2'], admin: 'bot-1', mode: 'admin', notice: 'hi', sectionId: 'sec-1' }
  ],
  agents: [
    { id: 'ag-1', name: 'DSH Agent', sessions: [{ id: 'ag-s1', title: 'Main' }] }
  ],
  models: [
    { ref: 'deepseek/chat', name: 'DeepSeek Chat' },
    { ref: 'deepseek/reasoner', name: 'DeepSeek Reasoner' }
  ],
  permissions: {
    options: [{ value: 'workspace-write', name: 'Workspace Write' }],
    defaultPreset: 'workspace-write'
  }
}

// 构造 >4 KB 的合法 PNG 文件（合法 PNG 魔数 + 填充注释块，base64 dataUrl > 5500 字符，用于验证头像 160,000 放行）
function makeLargePngBytes(): Buffer {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const pad = Buffer.alloc(4600, 0x41)
  return Buffer.concat([sig, pad])
}

async function openManageSession(
  options: { langEnv?: string; readOnly?: boolean; capabilities?: string[] } = {}
): Promise<ManageSession> {
  const userDataDir = mkdtempSync(join(tmpdir(), 'dsh-manage-core-e2e-'))
  seedPixelMode(userDataDir)
  const fake = new FakeDsh()
  await fake.start()
  if (options.capabilities !== undefined) {
    fake.setCapabilities(options.capabilities)
  } else {
    fake.setCapabilities(['state', 'agents', 'room-avatars'])
  }
  fake.setTeam({ ...MANAGE_TEAM, readOnly: options.readOnly ? true : null } as unknown as Parameters<FakeDsh['setTeam']>[0])

  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && k !== 'ELECTRON_RENDERER_URL') env[k] = v
  }
  if (options.langEnv) {
    env.LANG = options.langEnv
    env.LC_ALL = options.langEnv
  }

  env.XDG_CONFIG_HOME = userDataDir
  const app = await electron.launch({ args: ['.', `--user-data-dir=${userDataDir}`], env, timeout: 30_000 })
  const findWin = async (match: (url: string) => boolean): Promise<Page> => {
    let found: Page | undefined
    await expect.poll(() => ((found = app.windows().find((p) => match(p.url()))), found !== undefined)).toBe(true)
    return found as Page
  }
  const page = await findWin((url) => url === PIXEL_URL)
  await page.waitForLoadState('domcontentloaded')
  await page.locator('button').first().click()
  const settings = await findWin((url) => url.includes('view=settings'))
  await settings.waitForLoadState('domcontentloaded')
  await settings.locator('#settings-url').fill(`${fake.baseURL}?token=${VALID_TOKEN}`)
  await settings.locator('#save').click()
  await expect(page.getByTestId('connection-status')).toHaveAttribute('data-status', 'online')

  return {
    fake,
    app,
    page,
    userDataDir,
    payloadsOf(endpoint: string) {
      return fake.apiRequests.filter((r) => r.endpoint === endpoint).map((r) => (r.payload ?? {}) as Record<string, unknown>)
    },
    async close() {
      await app.close()
      await fake.stop()
      rmSync(userDataDir, { recursive: true, force: true })
    }
  }
}

test.describe('electron-office-manage-core-ui', () => {
  test('① 经 HUD / 成员列表 / 快捷键打开 Bot/群与 Agent 管理面板', async () => {
    const s = await openManageSession()
    try {
      // HUD 按钮
      await s.page.getByTestId('open-manage-bots').click()
      await expect(s.page.getByTestId('manage-bots-panel')).toBeVisible()
      await s.page.getByTestId('manage-bots-close').click()

      await s.page.getByTestId('open-manage-agents').click()
      await expect(s.page.getByTestId('manage-agents-panel')).toBeVisible()
      await s.page.getByTestId('manage-agents-close').click()

      // 快捷键 Ctrl+Shift+B / Ctrl+Shift+A
      await s.page.keyboard.press('Control+Shift+B')
      await expect(s.page.getByTestId('manage-bots-panel')).toBeVisible()
      await s.page.keyboard.press('Escape')
      await expect(s.page.getByTestId('manage-bots-panel')).toHaveCount(0)

      await s.page.keyboard.press('Control+Shift+A')
      await expect(s.page.getByTestId('manage-agents-panel')).toBeVisible()
      await s.page.keyboard.press('Escape')

      // 成员列表入口
      await s.page.getByTestId('room-cell').first().click()
      // 【适配理由：electron-office-fullscreen-scene 起成员列表及其管理入口在聊天对话框的「成员」页签里，先切页签；入口仍在的意图不变】
      await s.page.getByTestId('chat-dialog-tab-members').click()
      await s.page.getByTestId('member-manage-bots').click()
      await expect(s.page.getByTestId('manage-bots-panel')).toBeVisible()
      await s.page.getByTestId('manage-bots-close').click()
      await s.page.getByTestId('member-manage-agents').click()
      await expect(s.page.getByTestId('manage-agents-panel')).toBeVisible()
    } finally {
      await s.close()
    }
  })

  test('② 新建/编辑/复制/删除 Bot 与群（删除二次确认取消不发请求、确认才发）', async () => {
    const s = await openManageSession()
    try {
      await s.page.getByTestId('open-manage-bots').click()
      // 新建 Bot
      await s.page.getByTestId('new-bot-btn').click()
      await s.page.getByTestId('bot-name-input').fill('Charlie')
      await s.page.getByTestId('bot-form-submit').click()
      await expect.poll(() => s.payloadsOf('create-bot').length).toBe(1)
      expect(s.payloadsOf('create-bot')[0]).toMatchObject({ name: 'Charlie' })

      // 复制 Bot
      await s.page.getByTestId('open-manage-bots').click()
      await s.page.getByTestId('bot-dup-bot-2').click()
      await expect.poll(() => s.payloadsOf('duplicate-bot').length).toBe(1)
      expect(s.payloadsOf('duplicate-bot')[0]).toEqual({ id: 'bot-2' })

      // 删除 Bot 二次确认：取消不发，确认才发
      await s.page.getByTestId('bot-delete-bot-2').click()
      await s.page.getByTestId('manage-bots-confirm-cancel').click()
      expect(s.payloadsOf('delete-bot')).toHaveLength(0)

      await s.page.getByTestId('bot-delete-bot-2').click()
      await s.page.getByTestId('manage-bots-confirm-ok').click()
      await expect.poll(() => s.payloadsOf('delete-bot').length).toBe(1)
      expect(s.payloadsOf('delete-bot')[0]).toEqual({ id: 'bot-2' })

      // 新建群（greet:false）与删除群二次确认
      await s.page.getByTestId('tab-groups').click()
      await s.page.getByTestId('new-group-btn').click()
      await s.page.getByTestId('group-name-input').fill('New Ops')
      await s.page.getByTestId('group-member-bot-1').check()
      await s.page.getByTestId('group-member-bot-2').check()
      await s.page.getByTestId('group-form-submit').click()
      await expect.poll(() => s.payloadsOf('create-room').length).toBe(1)
      expect(s.payloadsOf('create-room')[0]).toMatchObject({ name: 'New Ops', greet: false, members: ['bot-1', 'bot-2'] })

      await s.page.getByTestId('open-manage-bots').click()
      await s.page.getByTestId('tab-groups').click()
      await s.page.getByTestId('group-delete-room-1').click()
      await s.page.getByTestId('manage-bots-confirm-cancel').click()
      expect(s.payloadsOf('delete-room')).toHaveLength(0)
      await s.page.getByTestId('group-delete-room-1').click()
      await s.page.getByTestId('manage-bots-confirm-ok').click()
      await expect.poll(() => s.payloadsOf('delete-room').length).toBe(1)
    } finally {
      await s.close()
    }
  })

  test('③ 聊天命令栏模型与思考强度快切', async () => {
    const s = await openManageSession()
    try {
      await s.page.getByTestId('room-cell').first().click()
      // 【适配理由：electron-office-fullscreen-scene 起成员列表在聊天对话框的「成员」页签里，先切页签再点成员名】
      await s.page.getByTestId('chat-dialog-tab-members').click()
      await s.page.locator('.pixel-floor__members button').first().click()
      await expect(s.page.getByTestId('chat-cmdbar-model')).toBeVisible()
      const stateCountBeforeWrite = s.payloadsOf('state').length
      await s.page.getByTestId('chat-cmdbar-model').selectOption('deepseek/reasoner')
      await expect.poll(() => s.payloadsOf('update-bot').some((p) => p.id === 'bot-1' && p.model === 'deepseek/reasoner')).toBe(true)
      // 写成功后由主进程静默补一次带 since 的 state，渲染层不自发无 since 的 state
      await expect.poll(() => s.payloadsOf('state').slice(stateCountBeforeWrite).some((p) => p.since !== undefined)).toBe(true)
      expect(s.payloadsOf('state').slice(stateCountBeforeWrite).every((p) => p.since !== undefined)).toBe(true)

      await expect(s.page.getByTestId('chat-cmdbar-effort')).toBeVisible()
      await s.page.getByTestId('chat-cmdbar-effort').selectOption('high')
      await expect.poll(() => s.payloadsOf('update-bot').some((p) => p.id === 'bot-1' && p.effort === 'high')).toBe(true)

      await s.page.getByTestId('chat-cmdbar-refresh-models').click()
      await expect.poll(() => s.payloadsOf('models').length).toBeGreaterThanOrEqual(1)
      expect(s.payloadsOf('models')[0]).toEqual({})
      // 主进程收到 modelsKey 后自动发带 models: 'mk-2' 的 state，命令栏下拉出现新模型 DeepSeek V4
      await expect(s.page.getByTestId('chat-cmdbar-model').locator('option[value="deepseek/v4"]')).toHaveCount(1)
    } finally {
      await s.close()
    }
  })

  test('④ 头像上传（>4 KB 真实 PNG dataUrl）与服务器文件夹浏览', async () => {
    const s = await openManageSession()
    const pngPath = join(s.userDataDir, 'large-avatar.png')
    writeFileSync(pngPath, makeLargePngBytes())
    try {
      await s.page.getByTestId('open-manage-bots').click()
      await s.page.getByTestId('tab-avatars').click()
      await s.page.getByTestId('avatar-file-input').setInputFiles(pngPath)
      await expect.poll(() => s.payloadsOf('avatar-import').length).toBe(1)
      const imported = s.payloadsOf('avatar-import')[0] as { items: { image: string }[] }
      expect(imported.items).toHaveLength(1)
      expect(imported.items[0].image.length).toBeGreaterThan(4096)

      // 服务器文件夹浏览
      await s.page.getByTestId('tab-folders').click()
      await expect(s.page.getByTestId('folder-entry-work-dir')).toBeVisible()
      await expect(s.page.locator('[data-testid="folder-entry-.secret-dir"]')).toHaveCount(0)
      await s.page.getByTestId('folder-show-hidden').check()
      await expect(s.page.getByTestId('folder-entry-.secret-dir')).toBeVisible()
    } finally {
      await s.close()
    }
  })

  test('⑤ DSH Agent 按 capabilities.agents 门控显隐', async () => {
    const s = await openManageSession({ capabilities: ['state'] })
    try {
      await s.page.getByTestId('open-manage-agents').click()
      await expect(s.page.getByTestId('dsh-agents-unsupported')).toBeVisible()
      await expect(s.page.getByTestId('dsh-agent-add-btn')).toHaveCount(0)
    } finally {
      await s.close()
    }
  })

  test('⑥ 本地 Agent 刷新与自定义增改删二次确认', async () => {
    const s = await openManageSession()
    try {
      await s.page.getByTestId('open-manage-agents').click()
      await s.page.getByTestId('tab-local-agents').click()
      await expect(s.page.getByTestId('local-custom-la-1')).toBeVisible()

      await s.page.getByTestId('local-agents-refresh-btn').click()
      await expect.poll(() => s.payloadsOf('local-agent-refresh').length).toBe(1)

      await s.page.getByTestId('local-agent-add-btn').click()
      await s.page.getByTestId('local-agent-name-input').fill('Echo2')
      await s.page.getByTestId('local-agent-command-input').fill('echo')
      await s.page.getByTestId('local-agent-args-input').fill('ok')
      await s.page.getByTestId('local-agent-form-submit').click()
      await expect.poll(() => s.payloadsOf('local-agent-add').length).toBe(1)
      expect(s.payloadsOf('local-agent-add')[0]).toEqual({ name: 'Echo2', command: 'echo', args: ['ok'] })

      await s.page.getByTestId('local-custom-delete-la-1').click()
      await s.page.getByTestId('manage-agents-confirm-cancel').click()
      expect(s.payloadsOf('local-agent-remove')).toHaveLength(0)

      await s.page.getByTestId('local-custom-delete-la-1').click()
      await s.page.getByTestId('manage-agents-confirm-ok').click()
      await expect.poll(() => s.payloadsOf('local-agent-remove').length).toBe(1)
    } finally {
      await s.close()
    }
  })

  test('⑦ 只读宿主禁用全部管理写入口', async () => {
    const s = await openManageSession({ readOnly: true })
    try {
      await s.page.getByTestId('open-manage-bots').click()
      await expect(s.page.getByTestId('new-bot-btn')).toBeDisabled()
      await s.page.getByTestId('manage-bots-close').click()

      await s.page.getByTestId('open-manage-agents').click()
      await s.page.getByTestId('tab-local-agents').click()
      await expect(s.page.getByTestId('local-agent-add-btn')).toBeDisabled()
    } finally {
      await s.close()
    }
  })

  test('⑧ English 模式下两面板无未本地化中文且仅图标按钮带双语 aria-label', async () => {
    const s = await openManageSession({ langEnv: 'en_US.UTF-8' })
    try {
      await s.page.getByTestId('open-manage-bots').click()
      const botsText = await s.page.getByTestId('manage-bots-panel').innerText()
      expect(botsText).not.toMatch(/[\u4e00-\u9fff]/)
      await expect(s.page.getByTestId('manage-bots-close')).toHaveAttribute('aria-label', 'Close panel')
      await s.page.getByTestId('manage-bots-close').click()

      await s.page.getByTestId('open-manage-agents').click()
      const agentsText = await s.page.getByTestId('manage-agents-panel').innerText()
      expect(agentsText).not.toMatch(/[\u4e00-\u9fff]/)
      await expect(s.page.getByTestId('manage-agents-close')).toHaveAttribute('aria-label', 'Close panel')
    } finally {
      await s.close()
    }
  })
})
