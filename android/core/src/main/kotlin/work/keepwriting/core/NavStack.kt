package work.keepwriting.core

/**
 * 原生外壳返回栈（android-shell-scaffold）：push/back/reset 与聊天页的「保留栈/重置栈」两种进入语义，
 * 外加页面过渡所需的最近一次方向标记。纯 JVM、不依赖 android.*（tech 规则 pure-logic-in-core），
 * 行为由 NavStackTest 锁定并随完整回归运行；App 侧经 mutableStateOf 包装 current 保持 Compose 重组。
 */
class NavStack<T>(private val root: T) {

    /** 最近一次导航方向：AnimatedContent 过渡据此决定滑入方向。 */
    enum class Direction { PUSH, BACK }

    private val back = ArrayList<T>()
    private var current_: T = root
    private var direction_: Direction = Direction.PUSH

    val current: T get() = current_
    val lastDirection: Direction get() = direction_

    /** 是否在根页（无可返回；对应旧 BackHandler 的 page !is Team 判定）。 */
    fun atRoot(): Boolean = current_ == root

    /** 前进：当前页压入返回栈并显示 [next]。 */
    fun push(next: T) {
        back.add(current_)
        current_ = next
        direction_ = Direction.PUSH
    }

    /** 返回：弹出并显示上一页；返回栈为空时留在根页。返回显示的页。 */
    fun back(): T {
        current_ = if (back.isEmpty()) root else back.removeAt(back.size - 1)
        direction_ = Direction.BACK
        return current_
    }

    /** 原地替换当前页（不改栈、不算导航：用量页把新范围写回将被返回的那一页）。 */
    fun replaceCurrent(page: T) {
        current_ = page
    }

    /** 返回栈快照（栈底→栈顶），只读检查用（如用量共享缓存的保留判定）。 */
    fun backEntries(): List<T> = back.toList()

    /** 清空返回栈回到根页（删除对象后回团队页）。 */
    fun resetToRoot() {
        back.clear()
        current_ = root
        direction_ = Direction.BACK
    }

    /**
     * 进入聊天页（对应旧 openChat）：[keepBackStack]=true 时当前页压栈（返回回到来源页）；
     * 否则重置为「根页在栈底 + 聊天页」（返回一律回团队页，不沿用上个地址的深层栈）。
     */
    fun openChat(keepBackStack: Boolean, page: T) {
        if (keepBackStack) {
            back.add(current_)
        } else {
            back.clear()
            back.add(root)
        }
        current_ = page
        direction_ = Direction.PUSH
    }
}
