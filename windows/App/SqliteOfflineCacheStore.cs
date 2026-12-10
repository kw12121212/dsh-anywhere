using Dsh.Core;

namespace Dsh.App;

/// <summary>
/// 离线缓存的 SQLite 存储（offline-viewing 与 offline-cache-manage，实现 Core 的 <see cref="IOfflineCacheStore"/>）：
/// 库文件 offline-cache.db 放在应用私有数据目录，与地址、会话 cookie、窗口状态、发送队列（send-queue.db）各自独立。
/// 连接在第一次用到时才打开；打开失败或库损坏时关闭、删除、重建空库，再失败就停用（之后所有操作都是空操作）——
/// 缓存只是锦上添花，任何情况下不阻塞启动、不影响同一目录下的其它状态文件。所有操作在同一条连接上串行执行，
/// 多线程调用安全。
///
/// 存读应答、团队列表的原文与消息索引（messages 表，offline-cache-manage）；cookie（经 DPAPI 另行保护）、
/// 写操作的应答与发送队列不会进到这里。
/// </summary>
internal sealed class SqliteOfflineCacheStore : IOfflineCacheStore, IDisposable
{
    public const string FileName = "offline-cache.db";

    private const string Schema = """
        CREATE TABLE IF NOT EXISTS responses (
            cache_key TEXT PRIMARY KEY NOT NULL,
            origin TEXT NOT NULL,
            endpoint TEXT NOT NULL,
            body TEXT NOT NULL,
            written_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS responses_origin_time ON responses (origin, written_at);
        CREATE TABLE IF NOT EXISTS team_states (
            origin TEXT PRIMARY KEY NOT NULL,
            state_json TEXT NOT NULL,
            written_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS messages (
            origin TEXT NOT NULL,
            chat_kind TEXT NOT NULL,
            chat_ref TEXT NOT NULL,
            item_key TEXT NOT NULL,
            role TEXT NOT NULL,
            text TEXT NOT NULL,
            text_folded TEXT NOT NULL,
            time INTEGER,
            written_at INTEGER NOT NULL,
            PRIMARY KEY (origin, chat_kind, chat_ref, item_key)
        );
        CREATE INDEX IF NOT EXISTS messages_origin_time ON messages (origin, time);
        """;

    /// <summary>消息索引每个源最多保留的行数（offline-cache-manage），超出按写入时间从最旧的删起。</summary>
    private const long MaxMessageRowsPerOrigin = 20_000;

    private readonly object _sync = new();
    private readonly string _directory;
    private readonly string _path;
    private WinSqliteConnection? _connection;
    private bool _disabled;

    public SqliteOfflineCacheStore(string directory)
    {
        _directory = directory;
        _path = Path.Combine(directory, FileName);
    }

    public void PutResponse(string key, string origin, string endpoint, string bodyText, long timeMs) =>
        Run(db =>
        {
            using var statement = db.Prepare("""
                INSERT OR REPLACE INTO responses (cache_key, origin, endpoint, body, written_at)
                VALUES (?1, ?2, ?3, ?4, ?5)
                """);
            statement.BindText(1, key);
            statement.BindText(2, origin);
            statement.BindText(3, endpoint);
            statement.BindText(4, bodyText);
            statement.BindLong(5, timeMs);
            statement.Step();
        });

    public string? GetResponse(string key) =>
        Run(db =>
        {
            using var statement = db.Prepare("SELECT body FROM responses WHERE cache_key = ?1");
            statement.BindText(1, key);
            return statement.Step() ? statement.Text(0) : null;
        });

    public IReadOnlyList<OfflineCacheEntry> Entries(string origin) =>
        Run(db =>
        {
            var entries = new List<OfflineCacheEntry>();
            // 与淘汰策略约定一致：写入时间从旧到新，同一时刻按写入先后（rowid）；端点供分类淘汰用
            using var statement = db.Prepare("""
                SELECT cache_key, endpoint, written_at, length(CAST(body AS BLOB)) FROM responses
                WHERE origin = ?1 ORDER BY written_at, rowid
                """);
            statement.BindText(1, origin);
            while (statement.Step())
            {
                entries.Add(new OfflineCacheEntry(
                    statement.Text(0) ?? string.Empty,
                    statement.Text(1) ?? string.Empty,
                    statement.Long(2),
                    (int)statement.Long(3)));
            }
            return entries;
        }) ?? [];

    public void DeleteResponses(IReadOnlyList<string> keys) =>
        Run(db =>
        {
            if (keys.Count == 0) return;
            db.Exec("BEGIN");
            try
            {
                using var statement = db.Prepare("DELETE FROM responses WHERE cache_key = ?1");
                foreach (var key in keys)
                {
                    statement.BindText(1, key);
                    statement.Step();
                    statement.Reset();
                }
                db.Exec("COMMIT");
            }
            catch
            {
                db.Exec("ROLLBACK");
                throw;
            }
        });

    public void PutState(string origin, string stateJson, long timeMs) =>
        Run(db =>
        {
            using var statement = db.Prepare("""
                INSERT OR REPLACE INTO team_states (origin, state_json, written_at) VALUES (?1, ?2, ?3)
                """);
            statement.BindText(1, origin);
            statement.BindText(2, stateJson);
            statement.BindLong(3, timeMs);
            statement.Step();
        });

    public string? GetState(string origin) =>
        Run(db =>
        {
            using var statement = db.Prepare("SELECT state_json FROM team_states WHERE origin = ?1");
            statement.BindText(1, origin);
            return statement.Step() ? statement.Text(0) : null;
        });

    public void PurgeOtherOrigins(string keep) =>
        Run(db =>
        {
            db.Exec("BEGIN");
            try
            {
                using (var responses = db.Prepare("DELETE FROM responses WHERE origin <> ?1"))
                {
                    responses.BindText(1, keep);
                    responses.Step();
                }
                using (var states = db.Prepare("DELETE FROM team_states WHERE origin <> ?1"))
                {
                    states.BindText(1, keep);
                    states.Step();
                }
                using (var messages = db.Prepare("DELETE FROM messages WHERE origin <> ?1"))
                {
                    messages.BindText(1, keep);
                    messages.Step();
                }
                db.Exec("COMMIT");
            }
            catch
            {
                db.Exec("ROLLBACK");
                throw;
            }
        });

    /// <summary>
    /// 批量写入消息索引行（一次应答抽取出的行在同一事务里落库；主键重复即覆盖）。写入后做每个源的行数上限：
    /// 超过 <see cref="MaxMessageRowsPerOrigin"/> 行的从写入时间最旧的删起（同一时刻按 rowid）。
    /// </summary>
    public void PutMessages(IReadOnlyList<MessageIndex.Row> rows) =>
        Run(db =>
        {
            if (rows.Count == 0) return;
            db.Exec("BEGIN");
            try
            {
                using (var statement = db.Prepare("""
                    INSERT OR REPLACE INTO messages (origin, chat_kind, chat_ref, item_key, role, text, text_folded, time, written_at)
                    VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
                    """))
                {
                    foreach (var row in rows)
                    {
                        statement.BindText(1, row.Origin);
                        statement.BindText(2, row.ChatKind);
                        statement.BindText(3, row.ChatRef);
                        statement.BindText(4, row.ItemKey);
                        statement.BindText(5, row.Role);
                        statement.BindText(6, row.Text);
                        statement.BindText(7, row.TextFolded);
                        if (row.Time is { } time) statement.BindLong(8, time);
                        else statement.BindNull(8);
                        statement.BindLong(9, row.WrittenAt);
                        statement.Step();
                        statement.Reset();
                    }
                }
                foreach (var origin in rows.Select(r => r.Origin).Distinct())
                {
                    TrimMessagesOver(db, origin);
                }
                db.Exec("COMMIT");
            }
            catch
            {
                db.Exec("ROLLBACK");
                throw;
            }
        });

    /// <summary>某源的消息行超过上限时删掉最旧的（事务内调用）。同一写入时刻按 rowid 分先后，恰好保留最新的 N 行。</summary>
    private static void TrimMessagesOver(WinSqliteConnection db, string origin)
    {
        bool haveCutoff = false;
        long cutoffWrittenAt = 0;
        long cutoffRowid = 0;
        using (var pick = db.Prepare("""
            SELECT written_at, rowid FROM messages WHERE origin = ?1
            ORDER BY written_at DESC, rowid DESC LIMIT 1 OFFSET ?2
            """))
        {
            pick.BindText(1, origin);
            pick.BindLong(2, MaxMessageRowsPerOrigin - 1);
            if (pick.Step())
            {
                cutoffWrittenAt = pick.Long(0);
                cutoffRowid = pick.Long(1);
                haveCutoff = true;
            }
        }
        if (!haveCutoff) return; // 不足上限行数
        using var delete = db.Prepare("""
            DELETE FROM messages WHERE origin = ?1 AND (written_at < ?2 OR (written_at = ?2 AND rowid < ?3))
            """);
        delete.BindText(1, origin);
        delete.BindLong(2, cutoffWrittenAt);
        delete.BindLong(3, cutoffRowid);
        delete.Step();
    }

    /// <summary>
    /// 按 LIKE 模式查某源的消息索引：匹配在折叠列 text_folded 上做（查询模式由 Core 先折叠再转义，配 ESCAPE 子句），
    /// 返回原文与时间并按时间从新到旧排序，最多 limit 条。注意 SQL 里 LIKE 的 ESCAPE 字符是反斜杠。
    /// </summary>
    public IReadOnlyList<MessageIndex.CachedMessage> SearchMessages(string origin, string likePattern, int limit) =>
        Run(db =>
        {
            var found = new List<MessageIndex.CachedMessage>();
            using var statement = db.Prepare("""
                SELECT chat_kind, chat_ref, item_key, text, time FROM messages
                WHERE origin = ?1 AND text_folded LIKE ?2 ESCAPE '\' ORDER BY time DESC, rowid DESC LIMIT ?3
                """);
            statement.BindText(1, origin);
            statement.BindText(2, likePattern);
            statement.BindLong(3, limit);
            while (statement.Step())
            {
                found.Add(new MessageIndex.CachedMessage(
                    statement.Text(0) ?? string.Empty,
                    statement.Text(1) ?? string.Empty,
                    statement.Text(2) ?? string.Empty,
                    statement.Text(3) ?? string.Empty,
                    statement.IsNull(4) ? null : statement.Long(4)));
            }
            return (IReadOnlyList<MessageIndex.CachedMessage>)found;
        }) ?? [];

    /// <summary>
    /// 清除全部源的离线内容（offline-cache-manage）：三张表清空后 VACUUM 把占用的空间真正还给磁盘。
    /// VACUUM 不能在事务里跑，放在 DELETE 事务提交之后；它失败（例如另一个连接正占用）只影响占用不回落，容忍。
    /// </summary>
    public void ClearAll()
    {
        Run(db =>
        {
            db.Exec("BEGIN");
            try
            {
                db.Exec("DELETE FROM responses");
                db.Exec("DELETE FROM team_states");
                db.Exec("DELETE FROM messages");
                db.Exec("COMMIT");
            }
            catch
            {
                db.Exec("ROLLBACK");
                throw;
            }
        });
        TryVacuum();
    }

    /// <summary>
    /// VACUUM 与 WAL 截断合并单独兜错：失败不重建库（缓存内容仍已清空），不打扰同目录其它状态。
    /// WAL 日志模式下 VACUUM 重建主库，删除与重建的页还留在 -wal 里，不做 checkpoint 时占用（三份文件合计）降不下来。
    /// </summary>
    private void TryVacuum()
    {
        lock (_sync)
        {
            var db = _connection;
            if (db is null) return;
            try
            {
                db.Exec("VACUUM");
                db.Exec("PRAGMA wal_checkpoint(TRUNCATE)");
            }
            catch
            {
                // 另一个连接正活跃等情况会让 VACUUM 失败：占用统计会稍大，不影响功能
            }
        }
    }

    /// <summary>离线缓存库文件的占用字节数（库文件与 -wal / -shm 的合计）；库还没建过（文件不存在）时为 0。</summary>
    public long UsageBytes()
    {
        lock (_sync)
        {
            long total = 0;
            foreach (var suffix in new[] { string.Empty, "-wal", "-shm" })
            {
                try
                {
                    if (File.Exists(_path + suffix)) total += new FileInfo(_path + suffix).Length;
                }
                catch
                {
                    // 读不到大小就不计这一份
                }
            }
            return total;
        }
    }

    /// <summary>关闭连接并停用（应用退出时调用）：预写日志并回库文件，之后的所有操作都是空操作；库文件保留供下次启动继续用。</summary>
    public void Dispose()
    {
        lock (_sync)
        {
            _disabled = true;
            _connection?.Dispose();
            _connection = null;
        }
    }

    /// <summary>在锁内拿到连接执行一次操作；出任何异常都只让这次操作作废并重建库，不向外抛。</summary>
    private T? Run<T>(Func<WinSqliteConnection, T> action)
    {
        lock (_sync)
        {
            var db = Connection();
            if (db is null) return default;
            try
            {
                return action(db);
            }
            catch (Exception)
            {
                // 运行中出错（库损坏、磁盘故障等）：关闭并删除库文件，下次使用时重建空库
                _connection?.Dispose();
                _connection = null;
                DeleteDatabaseFiles();
                return default;
            }
        }
    }

    private void Run(Action<WinSqliteConnection> action) =>
        Run<object?>(db =>
        {
            action(db);
            return null;
        });

    /// <summary>
    /// 第一次用到时才打开：建目录、打开库、设日志模式、建表并做一次完整性检查。任何一步失败（文件不是合法的库、
    /// 损坏、无法创建）就删除库文件重试一次；仍失败则停用并清掉残留文件，绝不清空或改动目录里的其它文件。
    /// </summary>
    private WinSqliteConnection? Connection()
    {
        if (_connection is not null) return _connection;
        if (_disabled) return null;
        for (var attempt = 0; attempt < 2 && _connection is null; attempt++)
        {
            try
            {
                if (attempt == 1) DeleteDatabaseFiles();
                Directory.CreateDirectory(_directory);
                var connection = WinSqlite.Open(_path);
                try
                {
                    connection.Exec("PRAGMA journal_mode = WAL");
                    connection.Exec("PRAGMA synchronous = NORMAL");
                    connection.Exec(Schema);
                    using var check = connection.Prepare("PRAGMA quick_check");
                    if (!check.Step() || check.Text(0) != "ok")
                    {
                        throw new InvalidOperationException("offline cache database is damaged");
                    }
                    _connection = connection;
                }
                catch
                {
                    connection.Dispose();
                    throw;
                }
            }
            catch (Exception)
            {
                // 下一步删掉库文件重来
            }
        }
        if (_connection is null)
        {
            DeleteDatabaseFiles();
            _disabled = true;
        }
        return _connection;
    }

    private void DeleteDatabaseFiles()
    {
        foreach (var suffix in new[] { string.Empty, "-wal", "-shm", "-journal" })
        {
            try
            {
                File.Delete(_path + suffix);
            }
            catch
            {
                // 删不掉（被占用、无权限）：下次打开若仍失败会再试；不影响其它状态
            }
        }
    }
}
