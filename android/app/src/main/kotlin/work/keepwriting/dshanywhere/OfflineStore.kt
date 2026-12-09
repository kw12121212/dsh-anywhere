package work.keepwriting.dshanywhere

import android.content.Context
import android.content.ContentValues
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import work.keepwriting.core.OfflineCache

/**
 * 离线缓存库（offline-viewing）：应用私有目录下独立的 SQLite 库 offline-cache.db，实现 core 的
 * [OfflineCache.Store]。库里只有读应答与各源的团队列表，明文保存、不进日志与诊断；会话 cookie
 * 仍单独存放，不进这个库（设计决策 cache-plaintext-private-dir）。allowBackup=false，不进云备份。
 *
 * 容错打开（tech/state-persistence 的 database-cache-tolerant-open）：文件缺失直接建空库；打不开、
 * 结构损坏或查询出错时关掉并删除该库后重建空库，当作没有缓存继续，异常不外抛。重建后仍失败
 * 说明这台设备上库用不了，本进程内不再尝试——缓存只是锦上添花，不能拖累在线读取，更不能阻断启动。
 *
 * 所有方法都是同步的数据库操作，只能在后台线程调用：读取（回退、离线回填）在读取线程或连接
 * 线程上直接做，写入与淘汰由调用方放到单独的写线程（AppGraph.offlineWriter）上排队。
 */
class OfflineStore(context: Context) :
    SQLiteOpenHelper(context.applicationContext, DATABASE_NAME, null, VERSION),
    OfflineCache.Store {

    private val appContext = context.applicationContext

    /** 重建后仍失败：本进程内停用（所有读写都当作没有缓存）。 */
    @Volatile
    private var disabled = false

    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL(
            "CREATE TABLE responses (" +
                "cache_key TEXT PRIMARY KEY, " +
                "origin TEXT NOT NULL, " +
                "endpoint TEXT NOT NULL, " +
                "body TEXT NOT NULL, " +
                "written_at INTEGER NOT NULL)",
        )
        db.execSQL("CREATE INDEX responses_origin_time ON responses(origin, written_at)")
        db.execSQL(
            "CREATE TABLE team_states (" +
                "origin TEXT PRIMARY KEY, " +
                "state_json TEXT NOT NULL, " +
                "written_at INTEGER NOT NULL)",
        )
    }

    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) {
        // 缓存可以随时丢：结构升级直接清空重建
        db.execSQL("DROP TABLE IF EXISTS responses")
        db.execSQL("DROP TABLE IF EXISTS team_states")
        onCreate(db)
    }

    override fun putResponse(key: String, origin: String, endpoint: String, bodyText: String, timeMs: Long) {
        write { db ->
            db.insertWithOnConflict(
                "responses", null,
                ContentValues().apply {
                    put("cache_key", key)
                    put("origin", origin)
                    put("endpoint", endpoint)
                    put("body", bodyText)
                    put("written_at", timeMs)
                },
                SQLiteDatabase.CONFLICT_REPLACE,
            )
        }
    }

    override fun getResponse(key: String): String? = read { db ->
        db.query("responses", arrayOf("body"), "cache_key = ?", arrayOf(key), null, null, null)
            .use { cursor -> if (cursor.moveToFirst()) cursor.getString(0) else null }
    }

    override fun entries(origin: String): List<OfflineCache.Entry> = read { db ->
        db.query(
            "responses",
            arrayOf("cache_key", "written_at", "length(CAST(body AS BLOB))"),
            "origin = ?", arrayOf(origin), null, null, "written_at, rowid",
        ).use { cursor ->
            buildList {
                while (cursor.moveToNext()) {
                    add(OfflineCache.Entry(cursor.getString(0), cursor.getLong(1), cursor.getInt(2)))
                }
            }
        }
    } ?: emptyList()

    override fun deleteResponses(keys: List<String>) {
        if (keys.isEmpty()) return
        write { db ->
            db.inTransaction {
                for (key in keys) db.delete("responses", "cache_key = ?", arrayOf(key))
            }
        }
    }

    override fun putState(origin: String, stateJson: String, timeMs: Long) {
        write { db ->
            db.insertWithOnConflict(
                "team_states", null,
                ContentValues().apply {
                    put("origin", origin)
                    put("state_json", stateJson)
                    put("written_at", timeMs)
                },
                SQLiteDatabase.CONFLICT_REPLACE,
            )
        }
    }

    override fun getState(origin: String): String? = read { db ->
        db.query("team_states", arrayOf("state_json"), "origin = ?", arrayOf(origin), null, null, null)
            .use { cursor -> if (cursor.moveToFirst()) cursor.getString(0) else null }
    }

    override fun purgeOtherOrigins(keep: String) {
        write { db ->
            db.inTransaction {
                db.delete("responses", "origin != ?", arrayOf(keep))
                db.delete("team_states", "origin != ?", arrayOf(keep))
            }
        }
    }

    /** 读：失败时删除重建空库再试一次；仍失败或已停用则当作没有缓存。 */
    private inline fun <T> read(block: (SQLiteDatabase) -> T): T? {
        if (disabled) return null
        return try {
            block(readableDatabase)
        } catch (_: Exception) {
            if (!rebuild()) return null
            try {
                block(readableDatabase)
            } catch (_: Exception) {
                disabled = true
                null
            }
        }
    }

    /** 写：失败时删除重建空库再试一次；仍失败或已停用则放弃这一笔。 */
    private inline fun write(block: (SQLiteDatabase) -> Unit) {
        if (disabled) return
        try {
            block(writableDatabase)
        } catch (_: Exception) {
            if (!rebuild()) return
            try {
                block(writableDatabase)
            } catch (_: Exception) {
                disabled = true
            }
        }
    }

    private inline fun SQLiteDatabase.inTransaction(block: SQLiteDatabase.() -> Unit) {
        beginTransaction()
        try {
            block()
            setTransactionSuccessful()
        } finally {
            endTransaction()
        }
    }

    /** 关闭并删除整库（含 -wal / -shm），下次访问重建空库。 */
    private fun rebuild(): Boolean = try {
        close()
        appContext.deleteDatabase(DATABASE_NAME)
        true
    } catch (_: Exception) {
        disabled = true
        false
    }

    companion object {
        const val DATABASE_NAME = "offline-cache.db"
        private const val VERSION = 1
    }
}
