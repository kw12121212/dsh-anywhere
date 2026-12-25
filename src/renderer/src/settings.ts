import { startHomeBlock } from './home'
import { bindValidation } from './validation'
import { validateDiagnosticsEndpoint } from '../../main/diagnostics'
import type { UiMode } from '../../main/view-state'

function element(id: string): HTMLElement {
  const found = document.getElementById(id)
  if (found === null) {
    throw new Error(`missing #${id}`)
  }
  return found
}

const MAIN_WINDOW_SECTIONS = ['connecting', 'unconfigured', 'reauth', 'load-failed', 'home-problem']

// startSettingsPage 渲染设置窗口（?view=settings）：读取当前地址填入输入框并实时校验；
// 保存经主进程校验、写配置并按需让主窗口打开原始地址，成功后页面自行关窗，
// 失败时显示不含 token 的错误并保持打开；取消直接关窗，不改变配置与主窗口。
// 关窗一律由页面自己 window.close()，主进程不在本窗口的 IPC 处理函数里关它。
export async function startSettingsPage(): Promise<void> {
  for (const id of MAIN_WINDOW_SECTIONS) {
    element(id).hidden = true
  }
  const section = element('settings')
  const form = element('settings-form') as HTMLFormElement
  const input = element('settings-url') as HTMLInputElement
  const errorText = element('settings-error')
  const saveButton = element('save') as HTMLButtonElement
  const cancelButton = element('cancel') as HTMLButtonElement

  section.hidden = false
  startUiModeBlock()
  startDiagnosticsBlock()
  const validation = bindValidation(input, errorText, saveButton)
  try {
    // 与 Go 版 CurrentURL 一致：未配置或配置无效时为空字符串。
    input.value = await window.dsh.getSettingsURL()
  } catch {
    input.value = ''
  }
  validation.validate()
  // 绑定家里电脑期间，原来的地址与诊断端点只读（old-settings-while-bound）
  const diagInput = element('diag-endpoint') as HTMLInputElement
  const diagButtons = ['diag-save', 'diag-clear'].map((id) => element(id) as HTMLButtonElement)
  let bound = false
  await startHomeBlock(document.querySelector<HTMLElement>('#settings [data-home]')!, (home) => {
    const next = home.host !== null
    if (next === bound) {
      return
    }
    bound = next
    element('old-settings-note').hidden = !bound
    input.disabled = bound
    diagInput.disabled = bound
    if (bound) {
      for (const button of [saveButton, ...diagButtons]) {
        button.disabled = true
      }
    } else {
      validation.validate()
      diagButtons[1]!.disabled = false
      diagInput.dispatchEvent(new Event('input'))
    }
  }).catch(() => {})
  if (!bound) {
    input.focus()
  }

  form.addEventListener('submit', async (event) => {
    event.preventDefault()
    if (saveButton.disabled) {
      return
    }
    validation.invalidate()
    input.disabled = true
    errorText.textContent = ''
    const result = await window.dsh.saveSettings(input.value)
    if (!result.ok) {
      input.disabled = false
      // 先按当前输入恢复按钮状态，再显示本次保存的错误。
      validation.validate()
      errorText.textContent = result.error
      return
    }
    window.close()
  })

  cancelButton.addEventListener('click', () => {
    window.close()
  })
}

// startUiModeBlock 渲染设置窗口的「界面模式」切换区块：读取当前模式并支持即时在像素办公室/经典版之间切换。
export function startUiModeBlock(): void {
  const pixelRadio = element('ui-mode-pixel') as HTMLInputElement
  const classicRadio = element('ui-mode-classic') as HTMLInputElement
  const errorText = element('ui-mode-error')

  let currentMode: UiMode = 'classic'
  const syncRadios = (mode: UiMode): void => {
    currentMode = mode
    pixelRadio.checked = mode === 'pixel'
    classicRadio.checked = mode === 'classic'
  }

  void window.dsh
    .getUiMode()
    .then((mode) => syncRadios(mode))
    .catch(() => syncRadios('classic'))

  const onChange = async (target: UiMode): Promise<void> => {
    if (target === currentMode) {
      return
    }
    errorText.textContent = ''
    pixelRadio.disabled = true
    classicRadio.disabled = true
    try {
      const result = await window.dsh.setUiMode(target)
      if (!result.ok) {
        syncRadios(currentMode)
        errorText.textContent = result.error
      } else {
        syncRadios(target)
      }
    } catch {
      syncRadios(currentMode)
      errorText.textContent = '切换界面模式失败，请重试。'
    } finally {
      pixelRadio.disabled = false
      classicRadio.disabled = false
    }
  }

  pixelRadio.addEventListener('change', () => {
    if (pixelRadio.checked) {
      void onChange('pixel')
    }
  })
  classicRadio.addEventListener('change', () => {
    if (classicRadio.checked) {
      void onChange('classic')
    }
  })
}

// startDiagnosticsBlock 渲染设置窗口的「诊断上报」区块（diagnostics-reporting）：默认未配置；
// 实时校验（仅 https 可保存），保存原子持久化并触发补报；清除回到未配置并清空待发队列。
export function startDiagnosticsBlock(): void {
  const input = element('diag-endpoint') as HTMLInputElement
  const errorText = element('diag-error')
  const saveButton = element('diag-save') as HTMLButtonElement
  const clearButton = element('diag-clear') as HTMLButtonElement

  const validate = (): void => {
    const raw = input.value.trim()
    if (raw === '' || input.disabled) {
      errorText.textContent = ''
      saveButton.disabled = true
      return
    }
    if (validateDiagnosticsEndpoint(raw) === null) {
      errorText.textContent = '仅支持 https 地址'
      saveButton.disabled = true
    } else {
      errorText.textContent = ''
      saveButton.disabled = false
    }
  }
  input.addEventListener('input', validate)

  void window.dsh.getDiagEndpoint().then((endpoint) => {
    input.value = endpoint
    validate()
  })

  saveButton.addEventListener('click', async () => {
    if (saveButton.disabled) {
      return
    }
    saveButton.disabled = true
    const result = await window.dsh.saveDiagEndpoint(input.value)
    if (!result.ok) {
      errorText.textContent = result.error
      return
    }
    // 保存成功：以规范化后的端点回显。
    input.value = await window.dsh.getDiagEndpoint()
    validate()
  })

  clearButton.addEventListener('click', async () => {
    await window.dsh.clearDiagEndpoint()
    input.value = ''
    validate()
  })
}
