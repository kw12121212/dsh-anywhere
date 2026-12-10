using Dsh.Core;

namespace Dsh.App;

/// <summary>
/// 离线发送队列的 SQLite 存储（windows-offline-send-queue，实现 Core 的 <see cref="SendQueue.ISendQueueStore"/>）。
/// 库文件 send-queue.db 放在应用私有数据目录，与离线缓存（offline-cache.db）各自独立：这里存的是用户写下还没发出去的消息，
/// 不是可以随时丢弃的缓存，所以清除缓存不会碰它，库出了问题也不删除——只把库文件连同日志改名挪到旁边
/// （send-queue.db.&lt;时间戳&gt;.corrupt，每次一个新名字），保住找回的可能，然后重建空库继续用。
/// 重建后仍失败就停用（之后写入都报失败、读取为空，队列只在内存里保留，由 Core 的 <see cref="SendQueue"/> 记下并让界面提示）。
/// 连接在第一次用到时才打开；所有操作在同一条连接上串行执行，多线程调用安全；任何异常都不向外抛。
///
/// 明文保存在应用私有目录，不进日志与诊断。
/// </summary>
internal sealed class SqliteSendQueueStore : SendQueue.ISendQueueStore, IDisposable
{
    public const string FileName = "send-queue.db";

    /// <summary>库结构版本（PRAGMA user_version）。队列里是用户内容：改结构必须逐版迁移，不得清空重建。</summary>
    private const int SchemaVersion = 1;

    private const string Schema = """
        CREATE TABLE IF NOT EXISTS send_queue (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            origin TEXT NOT NULL,
            chat_key TEXT NOT NULL,
            session_id TEXT NOT NULL,
            text TEXT NOT NULL,
            window INTEGER NOT NULL,
            outbox_id INTEGER NOT NULL,
            state TEXT NOT NULL,
            created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS send_queue_origin ON send_queue (origin);
        """;

    private const string Columns = "id, origin, chat_key, session_id, text, window, outbox_id, state, created_at";
    private static readonly string[] FileSuffixes = [string.Empty, "-wal", "-shm", "-journal"];

    private readonly object _sync = new();
    private readonly string _directory;
    private readonly string _path;
    private WinSqliteConnection? _connection;
    private bool _disabled;

    public SqliteSendQueueStore(string directory)
    {
        _directory = directory;
        _path = Path.Combine(directory, FileName);
    }

    public long? Insert(SendQueue.Row row) =>
        Run<long?>(db =>
        {
            using var statement = db.Prepare("""
                INSERT INTO send_queue (origin, chat_key, session_id, text, window, outbox_id, state, created_at)
                VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
                """);
            statement.BindText(1, row.Origin);
            statement.BindText(2, row.ChatKey);
            statement.BindText(3, row.SessionId);
            statement.BindText(4, row.Text);
            statement.BindLong(5, row.Window);
            statement.BindLong(6, row.OutboxId);
            statement.BindText(7, row.State.ToString());
            statement.BindLong(8, row.CreatedAt);
            statement.Step();
            using var last = db.Prepare("SELECT last_insert_rowid()");
            return last.Step() ? last.Long(0) : null;
        });

    public bool Update(SendQueue.Row row) =>
        Run<bool?>(db =>
        {
            using var statement = db.Prepare("UPDATE send_queue SET state = ?2, outbox_id = ?3 WHERE id = ?1");
            statement.BindLong(1, row.Id);
            statement.BindText(2, row.State.ToString());
            statement.BindLong(3, row.OutboxId);
            statement.Step();
            return Changed(db) > 0;
        }) ?? false;

    public bool Delete(long id) =>
        Run<bool?>(db =>
        {
            using var statement = db.Prepare("DELETE FROM send_queue WHERE id = ?1");
            statement.BindLong(1, id);
            statement.Step();
            return Changed(db) > 0;
        }) ?? false;

    public void DeleteOtherOrigins(string origin) =>
        Run<object?>(db =>
        {
            using var statement = db.Prepare("DELETE FROM send_queue WHERE origin <> ?1");
            statement.BindText(1, origin);
            statement.Step();
            return null;
        });

    /// <summary>按插入先后读出全部行。状态名不认识（库来自更新的版本）的行按未发送处理：留在界面上等用户处理，绝不自动重发。</summary>
    public IReadOnlyList<SendQueue.Row> Load() =>
        Run<IReadOnlyList<SendQueue.Row>?>(db =>
        {
            var rows = new List<SendQueue.Row>();
            using var statement = db.Prepare($"SELECT {Columns} FROM send_queue ORDER BY id");
            while (statement.Step())
            {
                var name = statement.Text(7) ?? string.Empty;
                var state = Enum.TryParse<SendQueue.RowState>(name, out var parsed) && Enum.IsDefined(parsed)
                    ? parsed
                    : SendQueue.RowState.Failed;
                rows.Add(new SendQueue.Row(
                    statement.Long(0),
                    statement.Long(6),
                    statement.Text(1) ?? string.Empty,
                    statement.Text(2) ?? string.Empty,
                    statement.Text(3) ?? string.Empty,
                    statement.Text(4) ?? string.Empty,
                    statement.Long(5),
                    state,
                    statement.Long(8)));
            }
            return rows;
        }) ?? [];

    /// <summary>关闭连接并停用（应用退出时调用）：把预写日志并回库文件，之后的所有操作都报失败；库文件保留供下次启动继续用。</summary>
    public void Dispose()
    {
        lock (_sync)
        {
            _disabled = true;
            _connection?.Dispose();
            _connection = null;
        }
    }

    private static long Changed(WinSqliteConnection db)
    {
        using var statement = db.Prepare("SELECT changes()");
        return statement.Step() ? statement.Long(0) : 0;
    }

    /// <summary>在锁内拿到连接执行一次操作。出任何异常都只让这次操作作废，并把库挪到旁边下次重建，不向外抛。</summary>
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
                // 运行中出错（库损坏、磁盘故障等）：把库挪到旁边（不删除），下次使用时重建空库
                Shelve();
                return default;
            }
        }
    }

    /// <summary>
    /// 第一次用到时才打开：建目录、打开库、设日志模式、建表并做一次完整性检查。任何一步失败（文件不是合法的库、损坏、
    /// 无法创建）就把库文件挪到旁边重试一次；仍失败则停用。全程不删除任何库文件，也不改动目录里的其它文件。
    /// </summary>
    private WinSqliteConnection? Connection()
    {
        if (_connection is not null) return _connection;
        if (_disabled) return null;
        try
        {
            _connection = OpenNew();
        }
        catch (Exception)
        {
            // 打不开或库损坏：挪到旁边（不删除）后重建空库再试一次；再失败就停用
            Shelve();
            try
            {
                _connection = OpenNew();
            }
            catch (Exception)
            {
                Shelve();
                _disabled = true;
            }
        }
        return _connection;
    }

    private WinSqliteConnection OpenNew()
    {
        Directory.CreateDirectory(_directory);
        var connection = WinSqlite.Open(_path);
        try
        {
            connection.Exec("PRAGMA journal_mode = WAL");
            // 队列里是用户内容：断电也不丢最后一笔，宁可写得慢一点
            connection.Exec("PRAGMA synchronous = FULL");
            connection.Exec(Schema);
            connection.Exec($"PRAGMA user_version = {SchemaVersion}");
            using var check = connection.Prepare("PRAGMA quick_check");
            if (!check.Step() || check.Text(0) != "ok")
            {
                throw new InvalidOperationException("send queue database is damaged");
            }
            return connection;
        }
        catch
        {
            connection.Dispose();
            throw;
        }
    }

    /// <summary>
    /// 关掉连接，把库文件与预写日志改名挪到旁边（&lt;原文件名&gt;.&lt;毫秒时间戳&gt;.corrupt，每次一个新名字，不覆盖以前挪走的）。
    /// 挪不动（被占用、无权限）的留在原地：下次打开若仍是坏库会再试一次。
    /// </summary>
    private void Shelve()
    {
        _connection?.Dispose();
        _connection = null;
        var stamp = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        foreach (var suffix in FileSuffixes)
        {
            var source = _path + suffix;
            try
            {
                if (File.Exists(source)) File.Move(source, $"{source}.{stamp}.corrupt");
            }
            catch
            {
                // 挪不动就算了：不影响目录里的其它状态
            }
        }
    }
}
