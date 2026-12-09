using Dsh.Core;

namespace Dsh.App;

/// <summary>
/// 离线缓存的 SQLite 存储（offline-viewing，实现 Core 的 <see cref="IOfflineCacheStore"/>）：库文件 offline-cache.db
/// 放在应用私有数据目录，与地址、会话 cookie、窗口状态等各自独立。连接在第一次用到时才打开；打开失败或库损坏时
/// 关闭、删除、重建空库，再失败就停用（之后所有操作都是空操作）——缓存只是锦上添花，任何情况下不阻塞启动、
/// 不影响同一目录下的其它状态文件。所有操作在同一条连接上串行执行，多线程调用安全。
///
/// 只存读应答与团队列表的原文；cookie（经 DPAPI 另行保护）与写操作的应答不会进到这里。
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
        """;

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
            // 与淘汰策略约定一致：写入时间从旧到新，同一时刻按写入先后（rowid）
            using var statement = db.Prepare("""
                SELECT cache_key, written_at, length(CAST(body AS BLOB)) FROM responses
                WHERE origin = ?1 ORDER BY written_at, rowid
                """);
            statement.BindText(1, origin);
            while (statement.Step())
            {
                entries.Add(new OfflineCacheEntry(statement.Text(0) ?? string.Empty, statement.Long(1), (int)statement.Long(2)));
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
                db.Exec("COMMIT");
            }
            catch
            {
                db.Exec("ROLLBACK");
                throw;
            }
        });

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
