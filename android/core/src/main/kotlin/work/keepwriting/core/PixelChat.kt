package work.keepwriting.core

/**
 * Android 像素办公室聊天与房间对象纯 JVM 逻辑（对齐 Electron 像素版）：
 * - 任务进度仅在房间内可见
 * - 附件入口由 imageLimits 门控
 * - 在线发送失败绝不自动重发，手动重试复用同一 requestId
 * - 沙箱 HTML 宿主安全策略（拦截全部导航/网络子资源、无桥接、非持久化）
 * - 小屏/窄屏自适应布局判定
 */
enum class PixelRoomLayoutMode {
    COMPACT_STACK,
    WIDE_SPLIT
}

object PixelChatPolicy {
    const val WIDE_BREAKPOINT_DP = 600
    const val FILE_CHUNK_BYTES = 512 * 1024

    fun layoutModeForWidthDp(widthDp: Int): PixelRoomLayoutMode =
        if (widthDp >= WIDE_BREAKPOINT_DP) PixelRoomLayoutMode.WIDE_SPLIT else PixelRoomLayoutMode.COMPACT_STACK

    /** 任务进度仅在房间内可见（楼层/总览隐藏）。 */
    fun isTaskProgressVisible(level: PixelNavLevel): Boolean = level is PixelNavLevel.Room

    /** 附件入口由 state.imageLimits 字段存在性门控。 */
    fun isAttachmentEntryEnabled(hasImageLimits: Boolean, readOnly: Boolean): Boolean =
        hasImageLimits && !readOnly

    /** 在线发送失败永不自动重发；仅离线排队在恢复联网后补发。 */
    fun shouldAutoRetrySend(failedOnline: Boolean, queuedOffline: Boolean): Boolean =
        !failedOnline && queuedOffline

    /** 手动重试必须复用原始 requestId，保证服务端幂等去重。 */
    fun retryRequestId(originalRequestId: String): String {
        require(originalRequestId.isNotBlank()) { "originalRequestId 不能为空" }
        return originalRequestId
    }

    /** 沙箱 HTML 宿主（隔离 WebView）一律拦截非 about:blank/data 的外部导航与网络请求。 */
    fun allowSandboxSubresourceOrNavigation(url: String): Boolean =
        url == "about:blank" || url.startsWith("data:image/")
}
