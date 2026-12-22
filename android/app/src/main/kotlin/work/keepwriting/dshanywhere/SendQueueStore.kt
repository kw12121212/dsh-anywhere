package work.keepwriting.dshanywhere

import android.content.Context
import android.content.ContentValues
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import work.keepwriting.core.OfflineMedia
import work.keepwriting.core.SendQueue

/**
 * 离线发送队列库（chat-offline-send-queue）：应用私有目录下独立的 SQLite 库 send-queue.db，实现 core 的
 * [SendQueue.Store]。队列里是用户写下还没发出去的消息，所以不放进离线缓存库——缓存库损坏时按规则删除重建、
 * 清除缓存时也会清空，用户内容不能跟着丢（技术标准 user-content-separate-from-cache-store）。
 *
 * 容错打开：文件缺失直接建空库；打不开、结构损坏或操作出错时，把原库文件改名搁置（send-queue.db.<时间戳>.corrupt，
 * 每次一个新名字、不覆盖以前挪走的，保留找回的可能）后重建空库继续，异常不外抛、不阻断启动。重建后仍失败则本进程内停用：
 * 之后所有操作都失败，队列只在内存里保留（core 的 SendQueue 会记一笔并让界面提示）。
 * 明文保存在应用私有目录，不进日志与诊断；allowBackup=false，不进云备份。
 * v2（offline-media-outbox）：加 media（排队附件/录音的清单 JSON，字节本身在 OfflineMediaStore 的私有暂存文件里）与
 * pending_voice（语音行待转写标记）两列；v1 库逐版 ALTER TABLE 迁移，既有文字行原样保留。
 * 所有方法都是同步的数据库操作，只能在进程级写线程（AppGraph.offlineWriter）上调用。
 */
class SendQueueStore(context: Context) : SendQueue.Store {

    private class Helper(context: Context) : SQLiteOpenHelper(context, DATABASE_NAME, null, VERSION) {
        override fun onCreate(db: SQLiteDatabase) {
            db.execSQL(
                "CREATE TABLE send_queue (" +
                    "id INTEGER PRIMARY KEY AUTOINCREMENT, " +
                    "origin TEXT NOT NULL, " +
                    "chat_key TEXT NOT NULL, " +
                    "chat_id TEXT NOT NULL, " +
                    "session_id TEXT NOT NULL, " +
                    "text TEXT NOT NULL, " +
                    "display TEXT NOT NULL, " +
                    "window INTEGER NOT NULL, " +
                    "request_id TEXT, " +
                    "mode TEXT, " +
                    "via TEXT NOT NULL, " +
                    "outbox_id INTEGER NOT NULL, " +
                    "state TEXT NOT NULL, " +
                    "created_at INTEGER NOT NULL, " +
                    "media TEXT NOT NULL DEFAULT '[]', " +
                    "pending_voice INTEGER NOT NULL DEFAULT 0)",
            )
        }

        override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) {
            // 队列里是用户内容：结构升级必须逐版迁移数据，不得像缓存库那样清空重建。
            if (oldVersion < 2) {
                db.execSQL("ALTER TABLE send_queue ADD COLUMN media TEXT NOT NULL DEFAULT '[]'")
                db.execSQL("ALTER TABLE send_queue ADD COLUMN pending_voice INTEGER NOT NULL DEFAULT 0")
            }
            // 更旧的库结构若仍对不上，读写会出错，由上层按「改名搁置后重建」兜底。
        }
    }

    private val appContext = context.applicationContext
    private var helper = Helper(appContext)

    /** 重建后仍失败：本进程内停用，所有操作都报失败。 */
    @Volatile
    private var disabled = false

    override fun insert(row: SendQueue.Row): Long? = attempt { db ->
        db.insertOrThrow("send_queue", null, values(row, withId = false)).takeIf { it > 0 }
    }

    /** 整行写回：状态之外还要写回 text/display/media/pending_voice（离线语音转写成功后把文字写回该行并清待转写标记）。 */
    override fun update(row: SendQueue.Row): Boolean = attempt { db ->
        db.update(
            "send_queue",
            ContentValues().apply {
                put("state", row.state.name)
                put("text", row.text)
                put("display", row.display)
                put("media", OfflineMedia.encode(row.media))
                put("pending_voice", if (row.voicePending) 1 else 0)
            },
            "id = ?",
            arrayOf(row.id.toString()),
        ) > 0
    }

    override fun delete(id: Long): Boolean = attempt { db ->
        db.delete("send_queue", "id = ?", arrayOf(id.toString())) > 0
    }

    override fun deleteOtherOrigins(origin: String) {
        attempt { db ->
            db.delete("send_queue", "origin != ?", arrayOf(origin))
        }
    }

    override fun load(): List<SendQueue.Row> = attempt { db ->
        db.query("send_queue", COLUMNS, null, null, null, null, "id").use { cursor ->
            buildList {
                while (cursor.moveToNext()) {
                    add(
                        SendQueue.Row(
                            id = cursor.getLong(0),
                            outboxId = cursor.getLong(11),
                            origin = cursor.getString(1),
                            chatKey = cursor.getString(2),
                            chatId = cursor.getString(3),
                            sessionId = cursor.getString(4),
                            text = cursor.getString(5),
                            display = cursor.getString(6),
                            window = cursor.getLong(7),
                            requestId = cursor.getString(8),
                            mode = cursor.getString(9),
                            // 本版本不认识的状态名或通道名按未发送加载，不为此整库搁置（persisted-enum-unknown-fails-safe）
                            via = SendQueue.viaOf(cursor.getString(10)) ?: SendQueue.Via.BOT_SEND,
                            state = SendQueue.loadedState(cursor.getString(12), cursor.getString(10)),
                            createdAt = cursor.getLong(13),
                            media = OfflineMedia.decode(cursor.getString(14)),
                            voicePending = cursor.getInt(15) != 0,
                        ),
                    )
                }
            }
        }
    }

    private fun values(row: SendQueue.Row, withId: Boolean) = ContentValues().apply {
        if (withId) put("id", row.id)
        put("origin", row.origin)
        put("chat_key", row.chatKey)
        put("chat_id", row.chatId)
        put("session_id", row.sessionId)
        put("text", row.text)
        put("display", row.display)
        put("window", row.window)
        if (row.requestId == null) putNull("request_id") else put("request_id", row.requestId)
        if (row.mode == null) putNull("mode") else put("mode", row.mode)
        put("via", row.via.name)
        put("outbox_id", row.outboxId)
        put("state", row.state.name)
        put("created_at", row.createdAt)
        put("media", OfflineMedia.encode(row.media))
        put("pending_voice", if (row.voicePending) 1 else 0)
    }

    /** 一笔数据库操作：出错时把库文件改名搁置并重建空库再试一次；仍失败或已停用则抛给调用方（core 会记一笔，不外抛到界面）。 */
    private inline fun <T> attempt(block: (SQLiteDatabase) -> T): T {
        if (disabled) throw IllegalStateException("send queue store is disabled")
        return try {
            block(helper.writableDatabase)
        } catch (_: Exception) {
            if (!shelve()) throw IllegalStateException("send queue store is disabled")
            try {
                block(helper.writableDatabase)
            } catch (e: Exception) {
                disabled = true
                throw IllegalStateException("send queue store is disabled", e)
            }
        }
    }

    /**
     * 关掉连接，把库文件（含 -wal / -shm / -journal）改名搁置，不删除；下一次访问重建空库。
     * 每次损坏挪成一个新名字（<毫秒时间戳>.corrupt），不覆盖以前挪走的——那些同样是用户没发出去的消息。
     */
    private fun shelve(): Boolean = try {
        helper.close()
        val base = appContext.getDatabasePath(DATABASE_NAME)
        val stamp = System.currentTimeMillis()
        for (suffix in SUFFIXES) {
            val file = java.io.File(base.path + suffix)
            if (file.exists()) file.renameTo(java.io.File(base.path + suffix + ".$stamp.corrupt"))
        }
        helper = Helper(appContext)
        true
    } catch (_: Exception) {
        disabled = true
        false
    }

    companion object {
        const val DATABASE_NAME = "send-queue.db"
        private const val VERSION = 2
        private val COLUMNS = arrayOf(
            "id", "origin", "chat_key", "chat_id", "session_id", "text", "display", "window",
            "request_id", "mode", "via", "outbox_id", "state", "created_at",
            "media", "pending_voice",
        )
        private val SUFFIXES = listOf("", "-wal", "-shm", "-journal")
    }
}
