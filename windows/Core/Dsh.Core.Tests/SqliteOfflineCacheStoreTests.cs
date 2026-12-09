using Dsh.App;
using Dsh.Core;
using Xunit;

namespace Dsh.Core.Tests;

/// <summary>
/// offline-viewing：winsqlite3 适配器（SqliteOfflineCacheStore，以链接源文件方式编入本工程）在 Windows 宿主上
/// 真正跑通 SQL 与 P/Invoke——读写往返、排序、按源清除、并发、库损坏后重建、目录不可用时静默停用。
/// 非 Windows 平台没有 winsqlite3，用例直接通过（回归命令里的 dotnet test 在 Linux 上照常运行）。
/// </summary>
public sealed class SqliteOfflineCacheStoreTests
{
    private static string MakeTempDir()
    {
        var dir = Path.Combine(Path.GetTempPath(), $"dsh-win-offline-{Guid.NewGuid():N}");
        Directory.CreateDirectory(dir);
        return dir;
    }

    private static void DeleteTempDir(string dir)
    {
        try
        {
            Directory.Delete(dir, recursive: true);
        }
        catch
        {
            // 个别句柄释放稍慢：留给系统临时目录清理，不让它弄坏用例
        }
    }

    private static string DbPath(string dir) => Path.Combine(dir, SqliteOfflineCacheStore.FileName);

    private static string WriterState(int writer) => $"{{\"ok\":true,\"value\":{{\"writer\":{writer}}}}}";

    [Fact]
    public void ResponsesAndStates_RoundTrip_AndSurviveReopen()
    {
        if (!OperatingSystem.IsWindows()) return;
        var dir = MakeTempDir();
        try
        {
            using (var store = new SqliteOfflineCacheStore(dir))
            {
                store.PutResponse("http://a:1|chat|{}", "http://a:1", "chat", """{"ok":true,"value":{"text":"hello"}}""", 11);
                store.PutState("http://a:1", """{"ok":true,"value":{"revision":"r1"}}""", 12);
                Assert.Equal("""{"ok":true,"value":{"text":"hello"}}""", store.GetResponse("http://a:1|chat|{}"));
                Assert.Null(store.GetResponse("missing"));
            }

            // 关掉重开（相当于退出应用再启动）：数据还在
            using var reopened = new SqliteOfflineCacheStore(dir);
            Assert.Equal("""{"ok":true,"value":{"text":"hello"}}""", reopened.GetResponse("http://a:1|chat|{}"));
            Assert.Equal("""{"ok":true,"value":{"revision":"r1"}}""", reopened.GetState("http://a:1"));
            Assert.Null(reopened.GetState("http://never:1"));

            // 同一条再写就是替换，不是追加
            reopened.PutResponse("http://a:1|chat|{}", "http://a:1", "chat", """{"ok":true,"value":{"text":"again"}}""", 13);
            Assert.Equal("""{"ok":true,"value":{"text":"again"}}""", reopened.GetResponse("http://a:1|chat|{}"));
            Assert.Single(reopened.Entries("http://a:1"));
        }
        finally
        {
            DeleteTempDir(dir);
        }
    }

    [Fact]
    public void Entries_ListOnlyTheOrigin_OldestFirst_ThenInsertionOrder_WithUtf8ByteCounts()
    {
        if (!OperatingSystem.IsWindows()) return;
        var dir = MakeTempDir();
        try
        {
            using var store = new SqliteOfflineCacheStore(dir);
            store.PutResponse("a-new", "http://a:1", "chat", "older but newer timestamp", 9);
            store.PutResponse("b-old", "http://b:1", "chat", "other origin", 1);
            store.PutResponse("a-old", "http://a:1", "chat", "你好", 2);
            store.PutResponse("a-mid", "http://a:1", "room-chat", "mid", 5);
            store.PutResponse("a-same-1", "http://a:1", "chat", "same 1", 5);
            store.PutResponse("a-same-2", "http://a:1", "chat", "same 2", 5);

            var keys = store.Entries("http://a:1").Select(e => e.Key).ToList();
            Assert.Equal(["a-old", "a-mid", "a-same-1", "a-same-2", "a-new"], keys);
            var oldest = store.Entries("http://a:1")[0];
            Assert.Equal(2, oldest.TimeMs);
            Assert.Equal(6, oldest.Bytes); // 「你好」的 UTF-8 字节数
            Assert.Empty(store.Entries("http://none:1"));

            // 重新写入的条目排到最新
            store.PutResponse("a-old", "http://a:1", "chat", " rewritten", 20);
            Assert.Equal(["a-mid", "a-same-1", "a-same-2", "a-new", "a-old"], store.Entries("http://a:1").Select(e => e.Key).ToList());
        }
        finally
        {
            DeleteTempDir(dir);
        }
    }

    [Fact]
    public void DeleteResponses_RemovesOnlyTheGivenKeys()
    {
        if (!OperatingSystem.IsWindows()) return;
        var dir = MakeTempDir();
        try
        {
            using var store = new SqliteOfflineCacheStore(dir);
            foreach (var key in new[] { "k1", "k2", "k3", "k4" })
            {
                store.PutResponse(key, "http://a:1", "chat", key, 1);
            }
            store.DeleteResponses([]);
            Assert.Equal(4, store.Entries("http://a:1").Count);

            store.DeleteResponses(["k1", "k3", "not-there"]);
            Assert.Equal(["k2", "k4"], store.Entries("http://a:1").Select(e => e.Key).ToList());
            Assert.Null(store.GetResponse("k1"));
            Assert.Equal("k2", store.GetResponse("k2"));
        }
        finally
        {
            DeleteTempDir(dir);
        }
    }

    [Fact]
    public void PurgeOtherOrigins_KeepsOnlyTheGivenOrigin()
    {
        if (!OperatingSystem.IsWindows()) return;
        var dir = MakeTempDir();
        try
        {
            using var store = new SqliteOfflineCacheStore(dir);
            store.PutResponse("keep-1", "http://keep:1", "chat", "kept", 1);
            store.PutResponse("keep-2", "http://keep:1", "earlier", "kept too", 2);
            store.PutResponse("drop-1", "http://drop:1", "chat", "dropped", 3);
            store.PutResponse("drop-2", "http://drop:2", "chat", "dropped", 4);
            store.PutState("http://keep:1", """{"ok":true,"value":{"revision":"keep"}}""", 5);
            store.PutState("http://drop:1", """{"ok":true,"value":{"revision":"drop"}}""", 6);

            store.PurgeOtherOrigins("http://keep:1");

            Assert.Equal(["keep-1", "keep-2"], store.Entries("http://keep:1").Select(e => e.Key).ToList());
            Assert.Empty(store.Entries("http://drop:1"));
            Assert.Empty(store.Entries("http://drop:2"));
            Assert.Null(store.GetResponse("drop-1"));
            Assert.Null(store.GetResponse("drop-2"));
            Assert.Null(store.GetState("http://drop:1"));
            Assert.Equal("""{"ok":true,"value":{"revision":"keep"}}""", store.GetState("http://keep:1"));
        }
        finally
        {
            DeleteTempDir(dir);
        }
    }

    [Fact]
    public void Unicode_AndLargeBodies_RoundTrip()
    {
        if (!OperatingSystem.IsWindows()) return;
        var dir = MakeTempDir();
        try
        {
            using var store = new SqliteOfflineCacheStore(dir);
            var large = string.Concat(Enumerable.Repeat("离线缓存😀 \"quotes\" '单引号' \\ backslash \n\t", 8_000));
            Assert.True(large.Length > 200_000);
            store.PutResponse("big", "http://a:1", "chat", large, 1);
            var state = """{"ok":true,"value":{"name":"研究主管","note":"emoji 😀 and quotes \" stay intact"}}""";
            store.PutState("http://a:1", state, 2);

            Assert.Equal(large, store.GetResponse("big"));
            Assert.Equal(state, store.GetState("http://a:1"));
            Assert.Equal(OfflineCache.ByteCount(large), Assert.Single(store.Entries("http://a:1")).Bytes);
        }
        finally
        {
            DeleteTempDir(dir);
        }
    }

    [Fact]
    public async Task ConcurrentWritersAndReaders_OnOneStore_AreSafe()
    {
        if (!OperatingSystem.IsWindows()) return;
        var dir = MakeTempDir();
        try
        {
            using var store = new SqliteOfflineCacheStore(dir);
            const int writers = 8;
            const int perWriter = 150;
            var writing = Parallel.ForAsync(0, writers, async (writer, ct) =>
            {
                await Task.Yield();
                for (var i = 0; i < perWriter; i++)
                {
                    store.PutResponse($"w{writer}-k{i}", $"http://o{writer}", "chat", $"body {writer}/{i} 你好", i);
                }
                store.PutState($"http://o{writer}", WriterState(writer), 1);
            });
            var polling = true;
            var readers = Task.Run(() =>
            {
                while (polling)
                {
                    for (var writer = 0; writer < writers; writer++)
                    {
                        store.Entries($"http://o{writer}");
                        store.GetState($"http://o{writer}");
                    }
                }
            });
            await writing;
            polling = false;
            await readers;

            for (var writer = 0; writer < writers; writer++)
            {
                Assert.Equal(perWriter, store.Entries($"http://o{writer}").Count);
                Assert.Equal(WriterState(writer), store.GetState($"http://o{writer}"));
                for (var i = 0; i < perWriter; i++)
                {
                    Assert.Equal($"body {writer}/{i} 你好", store.GetResponse($"w{writer}-k{i}"));
                }
            }
        }
        finally
        {
            DeleteTempDir(dir);
        }
    }

    [Fact]
    public void DamagedDatabase_IsRebuiltEmpty_UsableAgain_AndLeavesOtherFilesAlone()
    {
        if (!OperatingSystem.IsWindows()) return;
        var dir = MakeTempDir();
        try
        {
            var configFile = Path.Combine(dir, "config.json");
            File.WriteAllText(configFile, """{"url":"http://127.0.0.1:13080/"}""");
            using (var store = new SqliteOfflineCacheStore(dir))
            {
                store.PutResponse("k", "http://a:1", "chat", "before damage", 1);
                store.PutState("http://a:1", """{"ok":true,"value":{}}""", 1);
            }
            Assert.True(File.Exists(DbPath(dir)));

            // 整个文件被写成垃圾（例如断电后半截内容）：当作没有缓存，删掉重建空库，不抛异常
            File.WriteAllText(DbPath(dir), "this is not a sqlite database at all, just garbage");
            using (var store = new SqliteOfflineCacheStore(dir))
            {
                Assert.Null(store.GetResponse("k"));
                Assert.Null(store.GetState("http://a:1"));
                Assert.Empty(store.Entries("http://a:1"));
                store.PutResponse("k2", "http://a:1", "chat", "after rebuild", 2);
                Assert.Equal("after rebuild", store.GetResponse("k2"));
                Assert.Equal("""{"url":"http://127.0.0.1:13080/"}""", File.ReadAllText(configFile));
            }

            // 文件头还在但内容被截断：同样重建
            using (var stream = new FileStream(DbPath(dir), FileMode.Open, FileAccess.Write, FileShare.None))
            {
                stream.SetLength(97);
            }
            using var truncated = new SqliteOfflineCacheStore(dir);
            Assert.Null(truncated.GetResponse("k2"));
            truncated.PutState("http://a:1", """{"ok":true,"value":{"revision":"fresh"}}""", 3);
            Assert.Equal("""{"ok":true,"value":{"revision":"fresh"}}""", truncated.GetState("http://a:1"));
            Assert.Equal("""{"url":"http://127.0.0.1:13080/"}""", File.ReadAllText(configFile));
        }
        finally
        {
            DeleteTempDir(dir);
        }
    }

    [Fact]
    public void UnusableDirectory_DisablesTheStoreSilently_WithoutThrowingOrTouchingAnything()
    {
        if (!OperatingSystem.IsWindows()) return;
        var dir = MakeTempDir();
        try
        {
            // 目录位置上其实是一个文件：建不了目录也建不了库 → 停用，所有操作都是空操作
            var blocker = Path.Combine(dir, "blocker");
            File.WriteAllText(blocker, "do not touch");
            using var store = new SqliteOfflineCacheStore(blocker);

            store.PutResponse("k", "http://a:1", "chat", "never stored", 1);
            store.PutState("http://a:1", """{"ok":true}""", 1);
            Assert.Null(store.GetResponse("k"));
            Assert.Null(store.GetState("http://a:1"));
            Assert.Empty(store.Entries("http://a:1"));
            store.DeleteResponses(["k"]);
            store.PurgeOtherOrigins("http://a:1");

            Assert.Equal("do not touch", File.ReadAllText(blocker));
            Assert.Single(Directory.GetFiles(dir));
        }
        finally
        {
            DeleteTempDir(dir);
        }
    }

    [Fact]
    public void Dispose_MergesTheWriteAheadLogIntoTheDatabase_AndLaterCallsDoNothing()
    {
        if (!OperatingSystem.IsWindows()) return;
        var dir = MakeTempDir();
        try
        {
            var store = new SqliteOfflineCacheStore(dir);
            store.PutResponse("k", "http://a:1", "chat", "kept", 1);
            store.Dispose();

            // 退出后的目录里只有一个库文件：预写日志已并回，不留 -wal / -shm
            Assert.Equal([SqliteOfflineCacheStore.FileName], Directory.GetFiles(dir).Select(Path.GetFileName).ToList());

            // 关闭后不再重新打开库：迟到的写入是空操作，也不会把文件再建出来
            store.PutResponse("late", "http://a:1", "chat", "dropped", 2);
            Assert.Null(store.GetResponse("k"));
            Assert.Single(Directory.GetFiles(dir));

            using var reopened = new SqliteOfflineCacheStore(dir);
            Assert.Equal("kept", reopened.GetResponse("k"));
            Assert.Null(reopened.GetResponse("late"));
        }
        finally
        {
            DeleteTempDir(dir);
        }
    }

    [Fact]
    public void DatabaseIsItsOwnFile_InTheDataDirectory_AndOpensLazily()
    {
        if (!OperatingSystem.IsWindows()) return;
        var dir = Path.Combine(MakeTempDir(), "data", "offline");
        try
        {
            using (var untouched = new SqliteOfflineCacheStore(dir))
            {
                // 构造与存活都不建目录、不碰磁盘：第一次用到才打开
                Assert.False(Directory.Exists(dir));
            }

            using var store = new SqliteOfflineCacheStore(dir);
            store.PutResponse("k", "http://a:1", "chat", "v", 1);
            store.PutState("http://a:1", """{"ok":true}""", 1);
            Assert.True(File.Exists(DbPath(dir)));
            string[] expectedNames = [SqliteOfflineCacheStore.FileName, $"{SqliteOfflineCacheStore.FileName}-wal", $"{SqliteOfflineCacheStore.FileName}-shm"];
            Assert.All(Directory.GetFiles(dir), path => Assert.Contains(Path.GetFileName(path), expectedNames));
        }
        finally
        {
            DeleteTempDir(dir);
        }
    }

    [Fact]
    public void SecondStoreOnTheSameDirectory_SeesCommittedData()
    {
        if (!OperatingSystem.IsWindows()) return;
        var dir = MakeTempDir();
        try
        {
            using var first = new SqliteOfflineCacheStore(dir);
            using var second = new SqliteOfflineCacheStore(dir);
            first.PutResponse("k", "http://a:1", "chat", "from first", 1);
            first.PutState("http://a:1", """{"ok":true,"value":{"who":"first"}}""", 1);

            Assert.Equal("from first", second.GetResponse("k"));
            Assert.Equal("""{"ok":true,"value":{"who":"first"}}""", second.GetState("http://a:1"));
            second.PutResponse("k2", "http://a:1", "chat", "from second", 2);
            Assert.Equal("from second", first.GetResponse("k2"));
        }
        finally
        {
            DeleteTempDir(dir);
        }
    }

    [Fact]
    public void RunsOnTheSystemWinsqlite_WithWalJournaling()
    {
        if (!OperatingSystem.IsWindows()) return;
        var dir = MakeTempDir();
        try
        {
            using var store = new SqliteOfflineCacheStore(dir);
            store.PutResponse("k", "http://a:1", "chat", "v", 1);

            // 适配器只用了 3.7（WAL）之前就有的 API 与语法：更老系统自带的 winsqlite3 也能跑
            using var connection = WinSqlite.Open(DbPath(dir));
            using (var version = connection.Prepare("SELECT sqlite_version()"))
            {
                Assert.True(version.Step());
                var parts = (version.Text(0) ?? "0").Split('.').Select(int.Parse).ToList();
                Assert.True(parts[0] > 3 || (parts[0] == 3 && parts[1] >= 7), $"sqlite {version.Text(0)}");
            }
            using var mode = connection.Prepare("PRAGMA journal_mode");
            Assert.True(mode.Step());
            Assert.Equal("wal", mode.Text(0));
        }
        finally
        {
            DeleteTempDir(dir);
        }
    }
}
