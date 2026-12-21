package work.keepwriting.dshanywhere

import work.keepwriting.core.DsbotApi

/**
 * 两阶段读通道（offline-first-chat-display）：读线程先查持久化离线缓存——命中就先把上次的应答投回状态 executor
 * （[onCached]，供首屏立即显示），再发带重试的网络读并把最终结果投回（[onFresh]）；两次回调先后有序、都在状态 executor 上。
 *
 * [cachePayloadJson] 是查缓存用的请求体：群聊首屏的增量请求带 after，查缓存要用不带 after 的规范请求体；
 * null 表示与 [payloadJson] 相同。只用于页面类聊天读取。
 */
fun interface TwoPhaseRead {
    fun read(
        endpoint: String,
        payloadJson: String,
        cachePayloadJson: String?,
        onCached: (DsbotApi.Result) -> Unit,
        onFresh: (DsbotApi.Result) -> Unit,
    )
}
