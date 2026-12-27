package work.keepwriting.core

/**
 * 进入对话时「先本地后同步」的纯状态判定（all-platform-chat-cache-first）。
 *
 * 控制器与页面只做映射：当前目标是否已绑定、当前目标是否已有可显示内容、首屏（缓存查询与首次刷新）
 * 是否仍在途、是否离线、是否加载失败/离线无缓存，决定显示加载态、内容、空态还是错误态；
 * 「同步失败，正在显示缓存内容」提示只在线、目标已绑定且有可读内容时显示（离线沿用既有离线提示）。
 */
object ChatEntryState {
    enum class Phase { LOADING, OFFLINE_LOADING, CONTENT, EMPTY, ERROR, OFFLINE_EMPTY }

    data class Input(
        /** 当前内容是否已绑定到正在查看的目标（目标切换首帧为 false，禁止显示上一目标内容或空态）。 */
        val targetBound: Boolean,
        /** 当前目标的缓存查询与首次刷新尚未落定。 */
        val loading: Boolean,
        /** 处于离线查看（沿用既有离线提示口径）。 */
        val offline: Boolean,
        /** 当前目标已有可显示行（内存或本地缓存）。 */
        val hasRows: Boolean,
        /** 当前目标加载失败（无内容时的恢复卡路径）。 */
        val failed: Boolean,
        /** 离线且确实没有本地缓存/可显示内容。 */
        val offlineEmpty: Boolean = false,
    )

    /** 进入对话后的呈现阶段：有内容优先显示内容，其次加载态，最后才允许空态/错误态。 */
    fun phase(input: Input): Phase = when {
        // 目标未绑定（切换首帧）时绝不把上一目标残留的行/空态当成当前目标内容
        !input.targetBound -> if (input.offline) Phase.OFFLINE_LOADING else Phase.LOADING
        input.hasRows -> Phase.CONTENT
        input.loading -> if (input.offline) Phase.OFFLINE_LOADING else Phase.LOADING
        input.offlineEmpty -> Phase.OFFLINE_EMPTY
        input.failed -> Phase.ERROR
        else -> Phase.EMPTY
    }

    /** 是否显示明确加载态（占位不是空白，也不先显示「还没有消息/群聊还没有消息」）。 */
    fun isEntryLoading(phase: Phase): Boolean = phase == Phase.LOADING || phase == Phase.OFFLINE_LOADING

    /**
     * 面板内联「同步失败，正在显示缓存内容」提示是否可见：仅在线、当前目标已绑定且有可读内容时显示；
     * 离线或没有内容时交给既有离线提示/错误卡/加载态。
     */
    fun showSyncFailed(online: Boolean, targetBound: Boolean, hasRows: Boolean, syncFailed: Boolean): Boolean =
        online && targetBound && hasRows && syncFailed

    /** 空态（「还没有消息/群聊还没有消息」）只在当前目标加载完成且确认无内容时显示。 */
    fun showEmpty(phase: Phase): Boolean = phase == Phase.EMPTY
}
