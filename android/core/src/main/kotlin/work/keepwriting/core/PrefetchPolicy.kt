package work.keepwriting.core

/**
 * 预取的网络策略（all-chat-offline-cache-and-prefetch，老板 12-21 20:10 定）。
 *  - 文字类（会话首页与更早分页）体量小，任意网络都预取，不受本类限制；
 *  - 图片 / 文件等媒体默认只在不限量网络（Wi‑Fi 等）预取，计费的移动网络只有用户在设置页打开
 *    「移动网络预取媒体」时才预取。媒体预取同时仍受媒体配额与 LRU 淘汰约束（[OfflineCache.Limits]）。
 */
object PrefetchPolicy {
    /** 当前网络是否允许预取媒体：不限量网络恒允许；计费网络仅当 [mobileEnabled]（设置开关，默认关）。 */
    fun allowMediaPrefetch(metered: Boolean, mobileEnabled: Boolean): Boolean = !metered || mobileEnabled
}
