// 像素办公室页面的 IPC（electron-layout-security：ipc-sender-validation、dsbot-ipc-generated-whitelist）。
// 每个处理函数先校验发送方是允许来源的主 frame，再按生成的白名单校验端点名与参数形状；
// 返回给页面的错误只有失败原因与固定哨兵文本，不含 cookie、令牌、地址或原始输入。
import { FAILURE_TEXT } from './dsbot/api'
import type { ApiResult, FailureReason } from './dsbot/api'
import type { ConnectionSnapshot } from './dsbot/connection'
import { IPC_WHITELIST } from './dsbot/ipc-whitelist.generated'
import { isTrustedSender } from './ipc'
import { PIXEL_CHANNELS } from './pixel-channels'
import type { PixelCallResult, PixelFileResult } from './pixel-channels'
import { FILE_FETCH_ERRORS, isAllowedApiFilePath } from './pixel-file'
import type { IpcEvent, IpcRegistrar } from './ipc'

export { PIXEL_CHANNELS }

export type { PixelCallResult }

export interface PixelIpcDeps {
  allowedOrigins: readonly string[]
  call(endpoint: string, payload: Record<string, unknown>): Promise<ApiResult>
  getSnapshot(): ConnectionSnapshot
  retry(): void
  openSettings(): void
  markRead?(chatId: string): boolean
  fetchFile?(filePath: string): Promise<PixelFileResult>
}

// 参数值只允许 JSON 原始值或原始值数组，序列化后不超过该长度。
const MAX_PAYLOAD_LENGTH = 4096
const REJECTED = '拒绝来自非本地页面或参数无效的请求'

export function failure(reason: FailureReason): PixelCallResult {
  return { ok: false, reason, error: FAILURE_TEXT[reason] }
}

function isPrimitive(value: unknown): boolean {
  return value === null || typeof value === 'string' || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))
}

// validCall 判定一次调用是否在白名单内：端点为可调用（post）登记端点，参数为普通对象且只含允许的键。
export function validCall(endpoint: unknown, payload: unknown): payload is Record<string, unknown> {
  const entry = IPC_WHITELIST.find((e) => e.endpoint === endpoint && e.kind === 'post')
  if (entry === undefined || typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    return false
  }
  if (Object.getPrototypeOf(payload) !== Object.prototype) {
    return false
  }
  for (const [key, value] of Object.entries(payload)) {
    if (!entry.payloadKeys.includes(key)) {
      return false
    }
    if (!isPrimitive(value) && !(Array.isArray(value) && value.every(isPrimitive))) {
      return false
    }
  }
  return JSON.stringify(payload).length <= MAX_PAYLOAD_LENGTH
}

export function registerPixelIpc(ipc: IpcRegistrar, deps: PixelIpcDeps): void {
  const guard = (event: IpcEvent, args: unknown[], count: number): void => {
    if (!isTrustedSender(event, deps.allowedOrigins) || args.length !== count) {
      throw new Error(REJECTED)
    }
  }
  ipc.handle(PIXEL_CHANNELS.call, async (event, ...args): Promise<PixelCallResult> => {
    guard(event, args, 2)
    const [endpoint, payload] = args
    if (!validCall(endpoint, payload)) {
      return failure('not-allowed')
    }
    const result = await deps.call(endpoint as string, payload)
    return result.ok ? { ok: true, value: result.value } : failure(result.reason)
  })
  ipc.handle(PIXEL_CHANNELS.getSnapshot, (event, ...args) => {
    guard(event, args, 0)
    return deps.getSnapshot()
  })
  ipc.handle(PIXEL_CHANNELS.retry, (event, ...args) => {
    guard(event, args, 0)
    deps.retry()
  })
  ipc.handle(PIXEL_CHANNELS.openSettings, (event, ...args) => {
    guard(event, args, 0)
    deps.openSettings()
  })
  ipc.handle(PIXEL_CHANNELS.markRead, (event, ...args) => {
    guard(event, args, 1)
    const [chatId] = args
    if (typeof chatId !== 'string' || chatId === '' || !(deps.markRead?.(chatId) ?? false)) {
      throw new Error(REJECTED)
    }
  })
  ipc.handle(PIXEL_CHANNELS.fetchFile, async (event, ...args): Promise<PixelFileResult> => {
    guard(event, args, 1)
    const [filePath] = args
    if (!isAllowedApiFilePath(filePath) || !deps.fetchFile) {
      return { ok: false, code: 'invalid-path', error: FILE_FETCH_ERRORS['invalid-path'] }
    }
    return deps.fetchFile(filePath)
  })
}
