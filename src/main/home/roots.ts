// 家里根证书由构建配置写入（electron.vite.config.ts 的 __HOME_ROOTS__，来源见 scripts/home-roots.mts）；没有时绑定不可用。
declare const __HOME_ROOTS__: string[] | undefined

export const HOME_ROOTS: readonly string[] = typeof __HOME_ROOTS__ === 'undefined' ? [] : __HOME_ROOTS__
