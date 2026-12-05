package work.keepwriting.core

/**
 * 工作文件夹（dsbot-folders / dsbot047-folder-create）：folders / folder-list 应答解码、隐藏项过滤、完整路径校验、
 * 列表请求代号与写端点请求体；0.4.6 起 folder-mkdir 请求构造、应答解码、按路径形态的 win32/posix 名称预校验与
 * 父目录拼接。端点形态见 tech/dsbot-api 的 folder-endpoints-0310 与 0.4.7 实测登记（folder-list 无 browse 能力
 * 时内置兜底，应答形态同构）。手机端不调用 folder-pick（它在电脑桌面弹对话框）。
 */
object WorkFolders {
    data class Folder(val path: String, val title: String)

    /** folders 应答：团队工作区、宿主的选择方式（native/browse/null）与最近用过的文件夹。 */
    data class Overview(val team: String?, val picker: String?, val folders: List<Folder>) {
        /** 宿主支持 folder-list 逐级浏览。 */
        val canBrowse: Boolean get() = picker == "browse"
    }

    data class Entry(val name: String, val path: String, val hidden: Boolean)

    data class Listing(val path: String, val home: String?, val crumbs: List<Entry>, val entries: List<Entry>, val truncated: Boolean)

    private fun Json.Value.Object.str(k: String) = (members[k] as? Json.Value.StringValue)?.value
    private fun Json.Value.Object.bool(k: String) = (members[k] as? Json.Value.BoolValue)?.value == true
    private fun Json.Value.Object.arr(k: String) = (members[k] as? Json.Value.Array)?.items.orEmpty()

    private fun entries(list: List<Json.Value>): List<Entry> = list.mapNotNull { e ->
        val o = e as? Json.Value.Object ?: return@mapNotNull null
        val path = o.str("path") ?: return@mapNotNull null
        Entry(o.str("name") ?: path.trimEnd('/').substringAfterLast('/').ifEmpty { path }, path, o.bool("hidden"))
    }

    fun decodeOverview(value: Json.Value?): Overview {
        val o = value as? Json.Value.Object ?: return Overview(null, null, emptyList())
        val folders = o.arr("folders").mapNotNull { f ->
            val fo = f as? Json.Value.Object ?: return@mapNotNull null
            val path = fo.str("path") ?: return@mapNotNull null
            Folder(path, fo.str("title") ?: path)
        }
        return Overview(o.str("team"), o.str("picker")?.takeIf { it == "native" || it == "browse" }, folders)
    }

    /** folder-list 应答；缺 path 时为 null（调用方按读取失败处理）。 */
    fun decodeListing(value: Json.Value?): Listing? {
        val o = value as? Json.Value.Object ?: return null
        val path = o.str("path") ?: return null
        return Listing(path, o.str("home"), entries(o.arr("crumbs")), entries(o.arr("entries")), o.bool("truncated"))
    }

    /** folder-mkdir 应答 {path, name}（0.4.6 起；回显请求字段）；字段不全为 null。 */
    data class MkdirResult(val path: String, val name: String)

    fun decodeMkdir(value: Json.Value?): MkdirResult? {
        val o = value as? Json.Value.Object ?: return null
        val path = o.str("path")?.takeIf { it.isNotBlank() } ?: return null
        val name = o.str("name")?.takeIf { it.isNotBlank() } ?: return null
        return MkdirResult(path, name)
    }

    /** Windows 形态路径（盘符 X: 或 UNC \\server）——名称校验与拼接按 win32 规则处理。 */
    fun pathLooksWindows(path: String): Boolean =
        path.length >= 2 && path[0].isLetter() && path[1] == ':' || path.startsWith("\\\\")

    /** 父目录 + 单级名称 → 完整路径（win32 用反斜杠，其余用正斜杠；不重复分隔符；~ 原样交给服务端 expandHome）。 */
    fun joinPath(parent: String, name: String): String {
        val sep = if (pathLooksWindows(parent)) '\\' else '/'
        return if (parent.endsWith('\\') || parent.endsWith('/')) parent + name else parent + sep + name
    }

    private val WINDOWS_RESERVED = setOf(
        "CON", "PRN", "AUX", "NUL",
        "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9",
        "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
    )

    private val WINDOWS_ILLEGAL = Regex("[<>:\"/\\\\|?*]")

    /**
     * 新建文件夹名称的本地预校验（dsbot047-folder-create，规则集按当前浏览路径形态选择）：
     * 返回 null 表示可用；否则返回可读原因（不发出请求）。服务端仍是最终裁决。
     */
    fun nameProblem(name: String, windows: Boolean): String? {
        val n = name.trim()
        if (n.isEmpty()) return I18n.tr("请输入文件夹名称。", "Enter a folder name.")
        if (n.length > 255) return I18n.tr("名称太长（最多 255 个字符）。", "Name is too long (255 characters at most).")
        if (windows) {
            if (WINDOWS_ILLEGAL.containsMatchIn(n)) {
                return I18n.tr("名称不能包含这些字符：< > : \" / \\ | ? *", "The name cannot contain these characters: < > : \" / \\ | ? *")
            }
            val stem = n.substringBefore('.').uppercase()
            if (stem in WINDOWS_RESERVED) return I18n.tr("这是 Windows 保留名称。", "This is a reserved Windows name.")
            if (n.endsWith('.') || n.endsWith(' ')) {
                return I18n.tr("名称不能以点或空格结尾。", "The name cannot end with a dot or a space.")
            }
        } else {
            if (n.contains('/')) return I18n.tr("名称不能包含 /。", "The name cannot contain /.")
            if (n == "." || n == "..") return I18n.tr("不能使用 . 或 .. 作为名称。", ". and .. cannot be used as a name.")
        }
        return null
    }

    /** 旧远端（0.4.5-）无 folder-mkdir 的提示。 */
    fun mkdirUnsupportedText(): String =
        I18n.tr("此远端不支持新建文件夹。", "This remote does not support creating folders here.")

    /** 列表中要显示的子文件夹：默认隐藏以 hidden 标记的项。 */
    fun visible(listing: Listing, showHidden: Boolean): List<Entry> =
        if (showHidden) listing.entries else listing.entries.filter { !it.hidden }

    /** 去掉首尾空白与成对引号（上游先 unquote：Windows「复制为路径」带双引号）。 */
    fun unquote(input: String): String {
        val t = input.trim()
        return if (t.length >= 2 && ((t.first() == '"' && t.last() == '"') || (t.first() == '\'' && t.last() == '\''))) t.substring(1, t.length - 1).trim() else t
    }

    /**
     * 手输路径的本地校验：只接受完整路径——/…、\…（含 UNC \\server\share）、~ 或 ~/…、盘符 X:\ 或 X:/，
     * 覆盖上游 cleanWorkDir（unquote 后 expandHome 再 isAbsolute）在 POSIX 与 Windows 宿主上接受的形态。
     */
    fun isFullPath(input: String): Boolean {
        val t = unquote(input)
        if (t.isEmpty()) return false
        if (t.startsWith("/") || t.startsWith("\\") || t == "~" || t.startsWith("~/") || t.startsWith("~\\")) return true
        return t.length >= 3 && t[0].isLetter() && t[1] == ':' && (t[2] == '\\' || t[2] == '/')
    }

    fun pathProblemText(): String =
        I18n.tr("请输入完整路径（以 /、~ 或盘符如 C:\\ 开头）", "Enter the full path (starting with /, ~ or a drive such as C:\\)")

    /**
     * 列表请求代号：每次发起浏览取新代号，只接受最新代号的应答——连续点进多级时，先发的慢应答不会覆盖后来的位置。
     * 只在主线程使用。
     */
    class ListingGate {
        private var latest = 0L
        fun next(): Long = ++latest
        fun accept(ticket: Long): Boolean = ticket == latest
    }

    object Requests {
        fun list(path: String?): String = if (path.isNullOrEmpty()) "{}" else "{\"path\":" + JsonString.of(path) + "}"

        /** 0.4.6 起 folder-mkdir：在 [path]（父目录完整路径，支持 ~）下创建单级 [name]。 */
        fun mkdir(path: String, name: String): String =
            "{\"path\":" + JsonString.of(path.trim()) + ",\"name\":" + JsonString.of(name.trim()) + "}"

        fun teamWorkspace(path: String): String = "{\"path\":" + JsonString.of(path.trim()) + "}"

        /** Bot 的文件夹：空串表示改回团队工作区。 */
        fun botFolder(id: String, path: String): String = "{\"id\":" + JsonString.of(id) + ",\"workDir\":" + JsonString.of(path.trim()) + "}"

        /** 群的文件夹：空串表示各 Bot 用自己的文件夹。 */
        fun roomFolder(id: String, path: String): String = "{\"id\":" + JsonString.of(id) + ",\"workDir\":" + JsonString.of(path.trim()) + "}"
    }

    /** team-workspace 应答 {team} 的实际路径。 */
    fun teamOf(value: Json.Value?): String? = ((value as? Json.Value.Object)?.members?.get("team") as? Json.Value.StringValue)?.value

    /** 群的工作文件夹（state rooms[].workDir）；没有群文件夹时为 null（各 Bot 用自己的文件夹）。 */
    fun roomFolder(state: Json.Value.Object?, roomId: String): String? =
        state?.arr("rooms")?.mapNotNull { it as? Json.Value.Object }?.firstOrNull { it.str("id") == roomId }?.str("workDir")

    /** 群名（群详情页标题）。 */
    fun roomName(state: Json.Value.Object?, roomId: String): String? =
        state?.arr("rooms")?.mapNotNull { it as? Json.Value.Object }?.firstOrNull { it.str("id") == roomId }?.str("name")
}
