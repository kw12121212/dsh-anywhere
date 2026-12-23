package work.keepwriting.dshanywhere

import android.content.Context
import android.content.SharedPreferences
import android.os.Handler
import android.os.Looper
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import work.keepwriting.core.ChatDrafts
import work.keepwriting.core.ChatBars
import work.keepwriting.core.AvatarSaved
import work.keepwriting.core.I18n
import work.keepwriting.core.Json
import work.keepwriting.core.PhonePrefs
import work.keepwriting.core.sanitizeAvatarSaved
import work.keepwriting.core.sanitizeAvatarSeed
import work.keepwriting.core.TownLedgerCache
import work.keepwriting.core.parseDailyNewsReadDay
import work.keepwriting.core.serializeDailyReadDay
import work.keepwriting.core.parseHarvestMarks
import work.keepwriting.core.parseTownCelebrated
import work.keepwriting.core.serializeTownCelebrated
import work.keepwriting.core.serializeTownLedgerCache
import work.keepwriting.core.serializeHarvestMarks

/**
 * 手机本机外观与语言（dsbot-phone-prefs）：独立偏好文件 phone（键 appearance/language），可观察状态供界面
 * 即时切换；core 的 I18n 经 source 读取 [lang]（读快照状态，任意线程安全）。主线程写。
 */
class PhonePrefsStore(context: Context) {
    private val prefs: SharedPreferences = context.getSharedPreferences("phone", Context.MODE_PRIVATE)
    /** 输入框草稿的独立存储（chat-draft-persistence）：与 phone 偏好、离线缓存分开，清除离线缓存不影响草稿。 */
    private val drafts: SharedPreferences = context.getSharedPreferences("chat_drafts", Context.MODE_PRIVATE)

    var appearance by mutableStateOf(PhonePrefs.appearance(prefs.getString(KEY_APPEARANCE, null)))
        private set
    var language by mutableStateOf(PhonePrefs.language(prefs.getString(KEY_LANGUAGE, null)))
        private set

    /** 实际界面语言（跟随系统时按系统语言解析）。组合期间读取即订阅，切换时界面重组。 */
    var lang by mutableStateOf(resolve(language))
        private set

    /** 像素办公室主界面开关（默认 false，切换不重连）。 */
    var pixelOfficeEnabled by mutableStateOf(prefs.getBoolean(KEY_PIXEL_OFFICE, false))
        private set

    /** 像素办公室 8-bit 音效静音开关（默认 false）。 */
    var pixelSoundMuted by mutableStateOf(prefs.getBoolean(KEY_PIXEL_SOUND_MUTED, false))
        private set

    /**
     * 「移动网络预取媒体」开关（all-chat-offline-cache-and-prefetch，老板 12-21 20:10 定）：默认关——图片 / 文件等媒体
     * 只在不限量网络预取，打开后计费的移动网络也预取；聊天文字的预取不受此开关影响。
     */
    var prefetchMediaOnMobile by mutableStateOf(prefs.getBoolean(KEY_PREFETCH_MEDIA_ON_MOBILE, false))
        private set

    init {
        I18n.source = { lang }
    }

    fun chooseAppearance(value: PhonePrefs.Appearance) {
        appearance = value
        prefs.edit().putString(KEY_APPEARANCE, value.stored).apply()
    }

    fun chooseLanguage(value: PhonePrefs.Language) {
        language = value
        prefs.edit().putString(KEY_LANGUAGE, value.stored).apply()
        refreshLang()
    }

    fun choosePixelOfficeEnabled(enabled: Boolean) {
        pixelOfficeEnabled = enabled
        prefs.edit().putBoolean(KEY_PIXEL_OFFICE, enabled).apply()
    }

    fun choosePixelSoundMuted(muted: Boolean) {
        pixelSoundMuted = muted
        prefs.edit().putBoolean(KEY_PIXEL_SOUND_MUTED, muted).apply()
    }

    fun choosePrefetchMediaOnMobile(enabled: Boolean) {
        prefetchMediaOnMobile = enabled
        prefs.edit().putBoolean(KEY_PREFETCH_MEDIA_ON_MOBILE, enabled).apply()
    }

    /** 系统语言可能在后台被改：回前台时重新解析（跟随系统时）。 */
    fun refreshLang() {
        lang = resolve(language)
    }

    /** 对话框收起记录的变化计数：写入后加一，读收起状态的组合以它为键重组（SharedPreferences 本身不可观察）。 */
    var roomDialogCollapseTick by mutableIntStateOf(0)
        private set

    /**
     * 建筑内部聊天对话框是否被用户收起（android-pixel-building，按目标 id 记忆；缺省展开，读取失败按展开）。
     * 只存本机 SharedPreferences：不入库、不上传、不进日志。
     */
    fun isPixelRoomDialogCollapsed(targetId: String): Boolean =
        runCatching { prefs.getBoolean(KEY_PIXEL_ROOM_DIALOG_COLLAPSED + targetId, false) }.getOrDefault(false)

    /** 记住（collapsed = true）或清除（collapsed = false）某个目标的对话框收起记录。 */
    fun setPixelRoomDialogCollapsed(targetId: String, collapsed: Boolean) {
        runCatching {
            val editor = prefs.edit()
            if (collapsed) editor.putBoolean(KEY_PIXEL_ROOM_DIALOG_COLLAPSED + targetId, true)
            else editor.remove(KEY_PIXEL_ROOM_DIALOG_COLLAPSED + targetId)
            editor.apply()
        }
        roomDialogCollapseTick++
    }

    /** 私聊对话框收起记录的变化计数（与房间的互不影响）：写入后加一，读收起状态的组合以它为键重组。 */
    var botDialogCollapseTick by mutableIntStateOf(0)
        private set

    /**
     * 像素内 Bot 私聊对话框是否被用户收起（fix-android-pixel-private-chat-collapse，按 botId 记忆；缺省展开，读取失败按展开）。
     * 键与房间对话框的收起记录互不复用。只存本机 SharedPreferences：不入库、不上传、不进日志。
     */
    fun isPixelBotDialogCollapsed(botId: String): Boolean =
        runCatching { prefs.getBoolean(KEY_PIXEL_BOT_DIALOG_COLLAPSED + botId, false) }.getOrDefault(false)

    /** 记住（collapsed = true）或清除（collapsed = false）某个 Bot 的私聊对话框收起记录。 */
    fun setPixelBotDialogCollapsed(botId: String, collapsed: Boolean) {
        runCatching {
            val editor = prefs.edit()
            if (collapsed) editor.putBoolean(KEY_PIXEL_BOT_DIALOG_COLLAPSED + botId, true)
            else editor.remove(KEY_PIXEL_BOT_DIALOG_COLLAPSED + botId)
            editor.apply()
        }
        botDialogCollapseTick++
    }

    // ---- 输入框草稿（chat-draft-persistence）：独立文件 chat_drafts，只存本机、不写日志、不上传、不随离线缓存清除 ----

    /**
     * 草稿变化计数：失败回退（[restoreChatDraft]）写入后在主线程加一；页面以它为 LaunchedEffect 的键重读草稿并回填输入框
     * （只在读到的草稿与当前输入不同时回写，其它会话的回退不打断正在编辑的光标）。
     */
    var chatDraftRevision by mutableIntStateOf(0)
        private set

    /**
     * 草稿读写的同一把锁（实现评审 R1 B3）：后台线程的失败回退（读-合并-写）与主线程的保存 / 清除互斥，
     * 退回写到一半不会被页面的保存插队覆盖。锁内只碰 SharedPreferences 与纯函数，不阻塞别的东西。
     */
    private val draftLock = Any()

    /** 锁内用的裸读（不自己加锁）：没有或读失败按空草稿。 */
    private fun readDraftText(key: String): String = runCatching { drafts.getString(KEY_CHAT_DRAFT_TEXT + key, null) }.getOrNull() ?: ""

    /** 读某个会话的草稿文字（键为 ChatDrafts.key 的宿主 + 种类 + id 口径）；没有或读失败按空草稿。 */
    fun loadChatDraft(key: String?): String = if (key == null) "" else synchronized(draftLock) { readDraftText(key) }

    /** 失败前那条消息留下的待复用 requestId；没有、为空串或读失败按 null。 */
    fun chatDraftRequestId(key: String?): String? =
        if (key == null) null
        else synchronized(draftLock) { runCatching { drafts.getString(KEY_CHAT_DRAFT_REQUEST_ID + key, null) }.getOrNull()?.takeIf { it.isNotEmpty() } }

    /**
     * 输入框每一次变化即保存（onValueChange / 听写追加 / 换行替换）：写文字并清除待复用 requestId（用户编辑过的文字重发按新消息算）；
     * 文字为空即删除该会话草稿。主线程调用，SharedPreferences.apply 异步落盘；写入失败静默、不抛。
     *
     * 实现评审 R1（B3）：带上页面的旧值 [base]，锁内发现存储已不等于 base（失败文字刚退回到存储、页面还没重读）就先按
     * [ChatDrafts.reconcileSavedDraft] 把退回文字并入再写；返回实际写入的内容，页面据此立即回填输入框，这一帧内再敲字也不会盖掉退回的那条。
     */
    fun saveChatDraft(key: String?, text: String, base: String): String {
        if (key == null) return text
        return synchronized(draftLock) {
            val effective = ChatDrafts.reconcileSavedDraft(readDraftText(key), base, text)
            runCatching {
                val editor = drafts.edit()
                if (effective.isEmpty()) {
                    editor.remove(KEY_CHAT_DRAFT_TEXT + key).remove(KEY_CHAT_DRAFT_REQUEST_ID + key)
                } else {
                    editor.putString(KEY_CHAT_DRAFT_TEXT + key, effective).remove(KEY_CHAT_DRAFT_REQUEST_ID + key)
                }
                editor.apply()
            }
            effective
        }
    }

    /**
     * 发送失败的纯文字退回该会话草稿（chat-draft-persistence）：按 [ChatDrafts.mergeDraft] 与现有草稿合并，仅当现有草稿为空时
     * 保存待复用 requestId（[ChatDrafts.keepRequestId]）。可在任意线程调用（离线队列回收在写线程）：在 [draftLock] 内读-合并-写
     * SharedPreferences，再经主线程 Handler 递增 Compose 可观察的 [chatDraftRevision]（Compose 状态只在主线程改）。
     */
    fun restoreChatDraft(key: String?, failedText: String, requestId: String?) {
        if (key == null) return
        synchronized(draftLock) {
            val current = readDraftText(key)
            val merged = ChatDrafts.mergeDraft(current, failedText)
            val keptRequestId = if (ChatDrafts.keepRequestId(current)) requestId?.takeIf { it.isNotEmpty() } else null
            runCatching {
                val editor = drafts.edit()
                if (merged.isEmpty()) {
                    editor.remove(KEY_CHAT_DRAFT_TEXT + key).remove(KEY_CHAT_DRAFT_REQUEST_ID + key)
                } else {
                    editor.putString(KEY_CHAT_DRAFT_TEXT + key, merged)
                    if (keptRequestId != null) editor.putString(KEY_CHAT_DRAFT_REQUEST_ID + key, keptRequestId)
                    else editor.remove(KEY_CHAT_DRAFT_REQUEST_ID + key)
                }
                editor.apply()
            }
        }
        Handler(Looper.getMainLooper()).post { chatDraftRevision++ }
    }

    /**
     * 发送被受理（在线派发或离线入队成功）后清掉该会话草稿与待复用 requestId。
     * 实现评审 R1（B3）：带 [expected]（刚发出的内容）时只在存储仍是它才清——发送极快失败、退回已先一步写进存储的文字不被清掉；
     * 守卫未过返回 false 且不改动，页面据此把存储里的内容回填输入框。[expected] 缺省 null 兼容无条件清除。
     * 实现评审 R2（NIT1）：守卫未过时顺手把存储回写成 `reconcileSavedDraft(stored, expected, "")`——极快失败把刚发出的那份又退回来
     * （「hello」→「hello\nhello」），去掉已发 / 重复只剩一份退回文字（空则删），页面回填后不会再发两遍。
     */
    fun clearChatDraft(key: String?, expected: String? = null): Boolean {
        if (key == null) return true
        return synchronized(draftLock) {
            val stored = readDraftText(key)
            if (expected != null && !ChatDrafts.sentDraftUnchanged(stored, expected)) {
                val remaining = ChatDrafts.reconcileSavedDraft(stored, expected, "")
                runCatching {
                    val editor = drafts.edit()
                    if (remaining.isEmpty()) {
                        editor.remove(KEY_CHAT_DRAFT_TEXT + key).remove(KEY_CHAT_DRAFT_REQUEST_ID + key)
                    } else {
                        editor.putString(KEY_CHAT_DRAFT_TEXT + key, remaining).remove(KEY_CHAT_DRAFT_REQUEST_ID + key)
                    }
                    editor.apply()
                }
                return@synchronized false
            }
            runCatching { drafts.edit().remove(KEY_CHAT_DRAFT_TEXT + key).remove(KEY_CHAT_DRAFT_REQUEST_ID + key).apply() }
            true
        }
    }

    /**
     * 玩家化身的本机种子（android-pixel-avatar，pixel-office-player-avatar）：只影响外观派生，不含可识别信息。
     * 非空且不超过 64 个字符才采用，否则回缺省值 pixel-avatar（core sanitizeAvatarSeed）；缺省不落盘。
     */
    fun pixelAvatarSeed(): String = sanitizeAvatarSeed(runCatching { prefs.getString(KEY_PIXEL_AVATAR_SEED, null) }.getOrNull())

    /**
     * 按主机读回玩家化身的位置（格与所在建筑）：没有主机、读不到或记录形状 / 坐标不合法一律回 null，
     * 交由 core restoreAvatar 按当前布局回广场中心。读取失败静默，不抛、不记日志。
     */
    fun loadPixelAvatar(host: String?): AvatarSaved? {
        if (host.isNullOrEmpty()) return null
        val raw = runCatching { prefs.getString(KEY_PIXEL_AVATAR + host, null) }.getOrNull() ?: return null
        return runCatching { sanitizeAvatarSaved(Json.parse(raw)) }.getOrNull()
    }

    /**
     * 按主机记下玩家化身的位置（只存格与所在建筑）。没有主机或写入失败静默：位置只存本机，不写 DS-Bot、不上传、不进日志。
     */
    fun savePixelAvatar(host: String?, saved: AvatarSaved) {
        if (host.isNullOrEmpty()) return
        runCatching {
            val cell = Json.Value.Object(
                linkedMapOf(
                    "x" to Json.Value.NumberValue(saved.cell.x.toString()),
                    "y" to Json.Value.NumberValue(saved.cell.y.toString())
                )
            )
            val record = Json.Value.Object(
                linkedMapOf(
                    "cell" to cell,
                    "roomId" to (saved.roomId?.let { Json.Value.StringValue(it) } ?: Json.Value.NullValue)
                )
            )
            prefs.edit().putString(KEY_PIXEL_AVATAR + host, Json.encode(record)).apply()
        }
    }

    /**
     * 按主机读回农场的收获标记（task id → updatedAt）：没有主机不读；读不到、损坏或形状不合法回空表，读取失败静默。
     * 只存 id 与时间戳，不存任务正文；超过 [HARVEST_KEEP_MS] 的旧标记由 core 淘汰。
     */
    fun loadPixelHarvest(host: String?, now: Long): Map<String, Long> {
        if (host.isNullOrEmpty()) return emptyMap()
        val raw = runCatching { prefs.getString(KEY_PIXEL_HARVEST + host, null) }.getOrNull() ?: return emptyMap()
        return runCatching { parseHarvestMarks(Json.parse(raw), now) }.getOrNull() ?: emptyMap()
    }

    /**
     * 按主机记下农场的收获标记（去重、键码点序、只含 id 与时间戳）。没有主机或写入失败静默：只存本机，不写 DS-Bot、不上传、不进日志。
     */
    fun savePixelHarvest(host: String?, marks: Map<String, Long>) {
        if (host.isNullOrEmpty()) return
        runCatching {
            prefs.edit().putString(KEY_PIXEL_HARVEST + host, Json.encode(serializeHarvestMarks(marks))).apply()
        }
    }

    /**
     * 按主机读回小镇账本缓存：没有主机不读；读不到、损坏或版本 / 形状不合法回 null（core computeTownLedger 按空缓存重算）。
     * 读取失败静默，不抛、不记日志。
     */
    fun loadTownLedger(host: String?): Json.Value? {
        if (host.isNullOrEmpty()) return null
        val raw = runCatching { prefs.getString(KEY_TOWN_LEDGER + host, null) }.getOrNull() ?: return null
        return runCatching { Json.parse(raw) }.getOrNull()
    }

    /** 按主机记下小镇账本缓存（core serializeTownLedgerCache 的形态）。没有主机或写入失败静默：只存本机，不写 DS-Bot、不上传、不进日志。 */
    fun saveTownLedger(host: String?, cache: TownLedgerCache) {
        if (host.isNullOrEmpty()) return
        runCatching { prefs.edit().putString(KEY_TOWN_LEDGER + host, serializeTownLedgerCache(cache)).apply() }
    }

    /** 按主机读回已庆祝的项目 id：没有主机不读；读不到、损坏或不合法回空表。 */
    fun loadTownCelebrated(host: String?): List<String> {
        if (host.isNullOrEmpty()) return emptyList()
        val raw = runCatching { prefs.getString(KEY_TOWN_CELEBRATED + host, null) }.getOrNull() ?: return emptyList()
        return runCatching { parseTownCelebrated(Json.parse(raw)) }.getOrNull() ?: emptyList()
    }

    /** 按主机记下已庆祝的项目 id（去重、码点序）。没有主机或写入失败静默。 */
    fun saveTownCelebrated(host: String?, ids: List<String>) {
        if (host.isNullOrEmpty()) return
        runCatching { prefs.edit().putString(KEY_TOWN_CELEBRATED + host, serializeTownCelebrated(ids)).apply() }
    }

    /** 按主机读回小镇日报的已读日期：没有主机不读；读不到、损坏或形状不合法按未读（null）。读取失败静默。 */
    fun loadDailyNewsReadDay(host: String?): String? {
        if (host.isNullOrEmpty()) return null
        val raw = runCatching { prefs.getString(KEY_DAILY_NEWS_READ + host, null) }.getOrNull() ?: return null
        return runCatching { parseDailyNewsReadDay(Json.parse(raw)) }.getOrNull()
    }

    /**
     * 按主机记下小镇日报的已读日期（只存 {version:1, day}）。没有主机或写入失败静默、不抛错，返回 false，
     * 调用方据此不更新内存里的已读日期（旗标保留）。
     */
    fun saveDailyNewsReadDay(host: String?, day: String): Boolean {
        if (host.isNullOrEmpty()) return false
        return runCatching { prefs.edit().putString(KEY_DAILY_NEWS_READ + host, serializeDailyReadDay(day)).apply() }.isSuccess
    }

    private fun resolve(language: PhonePrefs.Language): ChatBars.Lang =
        PhonePrefs.resolve(language, java.util.Locale.getDefault().toLanguageTag())

    companion object {
        private const val KEY_APPEARANCE = "appearance"
        private const val KEY_LANGUAGE = "language"
        private const val KEY_PIXEL_OFFICE = "pixel_office_enabled"
        private const val KEY_PIXEL_SOUND_MUTED = "pixel_sound_muted"
        private const val KEY_PREFETCH_MEDIA_ON_MOBILE = "prefetch_media_on_mobile"

        /** 建筑内部聊天对话框的收起记录前缀（后接目标 id；键名只在存储内部使用，不暴露给界面）。 */
        private const val KEY_PIXEL_ROOM_DIALOG_COLLAPSED = "pixel_room_dialog_collapsed."

        /** Bot 私聊对话框的收起记录前缀（后接 botId；与房间的键互不复用，键名只在存储内部使用，不暴露给界面）。 */
        private const val KEY_PIXEL_BOT_DIALOG_COLLAPSED = "pixel_bot_dialog_collapsed."

        /** 输入框草稿文字的前缀（后接 ChatDrafts.key 的宿主 + 种类 + id；独立文件 chat_drafts）。 */
        private const val KEY_CHAT_DRAFT_TEXT = "draft."

        /** 草稿待复用 requestId 的前缀（后接同一草稿键；只在用户未编辑时保留）。 */
        private const val KEY_CHAT_DRAFT_REQUEST_ID = "draft.request_id."

        /** 玩家化身的本机种子（缺省不落盘）。 */
        private const val KEY_PIXEL_AVATAR_SEED = "pixel_avatar_seed"

        /** 玩家化身位置的前缀（后接主机键 connection.readHost；键名只在存储内部使用，不暴露给界面）。 */
        private const val KEY_PIXEL_AVATAR = "pixel_avatar."

        /** 农场收获标记的前缀（后接主机键 connection.readHost；值只含 task id → 更新时间戳，不含任务正文）。 */
        private const val KEY_PIXEL_HARVEST = "pixel_harvest."

        /** 小镇账本缓存的前缀（后接主机键；值只含任务 id / 计数 / 日期，不含正文）。 */
        private const val KEY_TOWN_LEDGER = "pixel_town_ledger."

        /** 已庆祝项目 id 的前缀（后接主机键；值只含项目 id）。 */
        private const val KEY_TOWN_CELEBRATED = "pixel_town_celebrated."

        /** 小镇日报已读日期的前缀（后接主机键；值只含 {version, day}）。 */
        private const val KEY_DAILY_NEWS_READ = "pixel_daily_news_read."

        /** 当前存储实例（AppGraph 创建）；tr() 经它读取可观察的语言状态。 */
        @Volatile
        var current: PhonePrefsStore? = null
    }
}

/**
 * 界面文案中英文对照（同 core 的 I18n.tr）：组合期间调用即订阅可观察的语言状态，切换语言时调用处重组。
 */
fun tr(zh: String, en: String): String = I18n.tr(zh, en)
