// 会话分区里属于家里的 cookie：网关会话（由 Chromium 持久化，不另存文件）与旧 token 方式留下的 dsh 会话。
import { SESSION_COOKIE } from './gateway'
import type { SessionJar } from './gateway'

// CookieStore 是 Electron Cookies 中用到的部分。
export interface CookieStore {
  get(filter: { url?: string; name?: string }): Promise<{ name: string; value: string; domain?: string; path?: string; secure?: boolean }[]>
  set(details: {
    url: string
    name: string
    value: string
    path: string
    secure: boolean
    httpOnly: boolean
    sameSite: 'strict'
    expirationDate?: number
  }): Promise<void>
  remove(url: string, name: string): Promise<void>
  flushStore(): Promise<void>
}

export function sessionJar(cookies: CookieStore, host: string): SessionJar {
  const url = `https://${host}/`
  return {
    get: async () => (await cookies.get({ url, name: SESSION_COOKIE }))[0]?.value ?? null,
    set: async (value, maxAgeSeconds) => {
      await cookies.set({
        url,
        name: SESSION_COOKIE,
        value,
        path: '/',
        secure: true,
        httpOnly: true,
        sameSite: 'strict',
        ...(maxAgeSeconds === null ? {} : { expirationDate: Date.now() / 1000 + maxAgeSeconds })
      })
      await cookies.flushStore()
    },
    clear: async () => {
      await cookies.remove(url, SESSION_COOKIE)
      await cookies.flushStore()
    }
  }
}

// clearLegacyCookies 清除这台主机上旧 token 方式的会话（dsh-auth 开头，不分协议与端口）。
export async function clearLegacyCookies(cookies: CookieStore, host: string): Promise<void> {
  for (const c of await cookies.get({})) {
    if (!c.name.startsWith('dsh-auth') || (c.domain ?? '').replace(/^\./, '').toLowerCase() !== host) continue
    await cookies.remove(`${c.secure === true ? 'https' : 'http'}://${host}${c.path ?? '/'}`, c.name)
  }
  await cookies.flushStore()
}
