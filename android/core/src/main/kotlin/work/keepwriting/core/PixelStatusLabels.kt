package work.keepwriting.core

/**
 * 小人七态的可读名称（对齐 Electron i18n.ts 的 STATUS_NAMES，waiting 的英文沿用 "Needs you"）。
 * 界面朗读名（例如小人热区的 contentDescription）经 [label] 取当前界面语言的可读名；
 * 状态名本身仍以字符串常量 [BOT_STATUSES] 为单源，与场景输出和 frames.json 的登记同名。
 */
object PixelStatusLabels {
    private val ZH: Map<String, String> = mapOf(
        "error" to "异常",
        "offline" to "离线",
        "paused" to "暂停",
        "waiting" to "等你处理",
        "working" to "工作中",
        "done" to "完成",
        "idle" to "空闲"
    )
    private val EN: Map<String, String> = mapOf(
        "error" to "Error",
        "offline" to "Offline",
        "paused" to "Paused",
        "waiting" to "Needs you",
        "working" to "Working",
        "done" to "Done",
        "idle" to "Idle"
    )

    /** 有可读名的七个状态，顺序与 [BOT_STATUSES] 相同。 */
    val statuses: List<String> get() = BOT_STATUSES

    /** 当前界面语言下的状态可读名；没有登记的状态原样返回（不抛错、不吞掉未知状态）。 */
    fun label(status: String): String = I18n.tr(ZH[status] ?: status, EN[status] ?: status)

    fun zh(status: String): String = ZH[status] ?: status

    fun en(status: String): String = EN[status] ?: status
}
