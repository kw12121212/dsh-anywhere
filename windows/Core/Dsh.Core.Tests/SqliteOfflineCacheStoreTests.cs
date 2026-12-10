using Dsh.App;
using Dsh.Core;
using Xunit;

namespace Dsh.Core.Tests;

/// <summary>
/// offline-viewing / offline-cache-manage：winsqlite3 适配器（SqliteOfflineCacheStore，以链接源文件方式编入本工程）
/// 在 Windows 宿主上真正跑通 SQL 与 P/Invoke——读写往返、排序、按源清除、并发、库损坏后重建、目录不可用时静默停用、
/// 消息索引（批量写入、主键覆盖、每源行数上限、按折叠列 LIKE 搜索）、清除全部（DELETE 后 VACUUM）与占用统计。
/// 非 Windows 平台没有 winsqlite3，用例直接通过（回归命令里的 dotnet test 在 Linux 上照常运行）。
/// [req:windows-app#windows-offline-cache-management]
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

            store.PutMessages([Msg("http://keep:1", "bot", "b1", "s1", "周报留下", 1), Msg("http://drop:1", "bot", "b1", "s1", "周报删掉", 1)]);

            store.PurgeOtherOrigins("http://keep:1");

            Assert.Equal(["keep-1", "keep-2"], store.Entries("http://keep:1").Select(e => e.Key).ToList());
            Assert.Empty(store.Entries("http://drop:1"));
            Assert.Empty(store.Entries("http://drop:2"));
            Assert.Null(store.GetResponse("drop-1"));
            Assert.Null(store.GetResponse("drop-2"));
            Assert.Null(store.GetState("http://drop:1"));
            Assert.Equal("""{"ok":true,"value":{"revision":"keep"}}""", store.GetState("http://keep:1"));
            // 换源清除同样清掉其它源的消息索引（offline-search：换源后不再命中之前的内容）
            Assert.Single(store.SearchMessages("http://keep:1", MessageIndex.SearchPattern("周报"), 10));
            Assert.Empty(store.SearchMessages("http://drop:1", MessageIndex.SearchPattern("周报"), 10));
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

    /// <summary>一条消息索引行（written_at 可控，供排序与上限断言）。</summary>
    private static MessageIndex.Row Msg(string origin, string chatKind, string chatRef, string itemKey, string text, long writtenAt, long? time = null) =>
        new(origin, chatKind, chatRef, itemKey, chatKind == "bot" ? "user" : "bot", text, MessageIndex.Fold(text), time, writtenAt);

    [Fact]
    public void Messages_RoundTrip_ReplaceByPrimaryKey_AndSearchByFoldedPattern()
    {
        if (!OperatingSystem.IsWindows()) return;
        var dir = MakeTempDir();
        try
        {
            using var store = new SqliteOfflineCacheStore(dir);
            store.PutMessages(
            [
                Msg("http://a:1", "bot", "b1", "s1", "今天整理周报", 1, time: 100),
                Msg("http://a:1", "bot", "b1", "s2", "预算充足", 2, time: 200),
                Msg("http://a:1", "room", "r1", "s1", "群里的周报", 3, time: 300),
                Msg("http://b:1", "bot", "b1", "s1", "别源的周报", 4, time: 400),
            ]);

            // 按源隔离、按时间从新到旧、带原文与标识
            var found = store.SearchMessages("http://a:1", MessageIndex.SearchPattern("周报"), 10);
            Assert.Equal(2, found.Count);
            Assert.Equal(("room", "r1", "s1"), (found[0].ChatKind, found[0].ChatRef, found[0].ItemKey));
            Assert.Equal("群里的周报", found[0].Text);
            Assert.Equal(300L, found[0].Time!.Value);
            Assert.Equal(("bot", "b1", "s1"), (found[1].ChatKind, found[1].ChatRef, found[1].ItemKey));

            // 主键相同（源、聊天引用、消息标识）重读即覆盖，不追加
            store.PutMessages([Msg("http://a:1", "bot", "b1", "s1", "改成预算了", 5, time: 100)]);
            Assert.DoesNotContain(store.SearchMessages("http://a:1", MessageIndex.SearchPattern("周报"), 10), m => m.ChatKind == "bot");
            Assert.Single(store.SearchMessages("http://a:1", MessageIndex.SearchPattern("预算"), 10), m => m.ChatKind == "bot" && m.ItemKey == "s1");

            // limit 生效：从新到旧截断
            Assert.Single(store.SearchMessages("http://b:1", MessageIndex.SearchPattern("周报"), 1));
            Assert.Empty(store.SearchMessages("http://c:1", MessageIndex.SearchPattern("周报"), 10));
        }
        finally
        {
            DeleteTempDir(dir);
        }
    }

    [Fact]
    public void Messages_SearchIsCaseInsensitive_BeyondAscii_AndWildcardsAreLiteral()
    {
        if (!OperatingSystem.IsWindows()) return;
        var dir = MakeTempDir();
        try
        {
            using var store = new SqliteOfflineCacheStore(dir);
            store.PutMessages(
            [
                Msg("http://a:1", "bot", "b1", "s1", "Die Übung für Отчёт ist fertig; done 50%_ok", 1),
            ]);

            // 折叠列匹配：小写查大写、全大写查混合、西里尔大小写互查都命中，返回的仍是原文
            foreach (var query in new[] { "übung", "ÜBUNG", "Übung", "ОТЧЁТ", "отчёт" })
            {
                var hit = Assert.Single(store.SearchMessages("http://a:1", MessageIndex.SearchPattern(query), 10));
                Assert.StartsWith("Die Übung", hit.Text);
            }
            Assert.Empty(store.SearchMessages("http://a:1", MessageIndex.SearchPattern("uebung"), 10));

            // LIKE 通配符按字面匹配：查询里的 % 与 _ 不是通配符
            Assert.Single(store.SearchMessages("http://a:1", MessageIndex.SearchPattern("0%_"), 10));
            Assert.Empty(store.SearchMessages("http://a:1", MessageIndex.SearchPattern("0%__"), 10));
        }
        finally
        {
            DeleteTempDir(dir);
        }
    }

    [Fact]
    public void PutMessages_TrimsEachOriginToTwentyThousandRows_ByWrittenAt()
    {
        if (!OperatingSystem.IsWindows()) return;
        var dir = MakeTempDir();
        try
        {
            using var store = new SqliteOfflineCacheStore(dir);
            const int total = 20_010;
            var rows = new List<MessageIndex.Row>(total);
            for (var i = 0; i < total; i++)
            {
                rows.Add(Msg("http://a:1", "bot", "b1", $"s{i}", $"消息 {i}", writtenAt: i, time: i));
            }
            store.PutMessages(rows);

            // 每源最多 20000 行：最旧的 10 行被淘汰，最新的一批（含最后写入的）保留
            var all = store.SearchMessages("http://a:1", MessageIndex.SearchPattern("消息"), 100_000);
            Assert.Equal(20_000, all.Count);
            Assert.Equal("s20009", all[0].ItemKey); // 最新在前
            Assert.Equal("s10", all[^1].ItemKey);
            // "消息 9" 是 "消息 99xx" 等的前缀，不能按子串断言单行：对全量行直接按标识断言
            Assert.DoesNotContain(all, m => m.ItemKey is "s0" or "s9");
            Assert.Contains(all, m => m.ItemKey == "s10");
            Assert.Single(store.SearchMessages("http://a:1", MessageIndex.SearchPattern("消息 20009"), 10));

            // 另一个源不受影响，且同一次批量写跨源各自计上限
            store.PutMessages([Msg("http://b:1", "bot", "b1", "k", "消息 B", writtenAt: 1)]);
            Assert.Single(store.SearchMessages("http://b:1", MessageIndex.SearchPattern("消息"), 10));
        }
        finally
        {
            DeleteTempDir(dir);
        }
    }

    [Fact]
    public void ClearAll_EmptiesAllThreeTables_AndUsageDropsAfterVacuum()
    {
        if (!OperatingSystem.IsWindows()) return;
        var dir = MakeTempDir();
        try
        {
            using var store = new SqliteOfflineCacheStore(dir);
            store.PutResponse("k", "http://a:1", "chat", string.Concat(Enumerable.Repeat("离线缓存内容", 20_000)), 1);
            store.PutState("http://a:1", """{"ok":true,"value":{"revision":"r1"}}""", 2);
            store.PutMessages([Msg("http://a:1", "bot", "b1", "s1", "今天整理周报", 3)]);
            var before = store.UsageBytes();
            Assert.True(before > 200_000, $"usage was {before}");

            store.ClearAll();

            Assert.Empty(store.Entries("http://a:1"));
            Assert.Null(store.GetResponse("k"));
            Assert.Null(store.GetState("http://a:1"));
            Assert.Empty(store.SearchMessages("http://a:1", MessageIndex.SearchPattern("周报"), 10));
            // 库文件还在（删表不是删库），占用真正降下来（VACUUM 把空间还给磁盘）
            Assert.True(File.Exists(DbPath(dir)));
            var after = store.UsageBytes();
            Assert.True(after < before / 2, $"usage {before} -> {after}");
            // 清空后还能继续用
            store.PutResponse("k2", "http://a:1", "chat", "again", 4);
            Assert.Equal("again", store.GetResponse("k2"));
        }
        finally
        {
            DeleteTempDir(dir);
        }
    }

    [Fact]
    public void UsageBytes_IsZeroBeforeTheDatabaseExists()
    {
        if (!OperatingSystem.IsWindows()) return;
        var dir = MakeTempDir();
        try
        {
            using var store = new SqliteOfflineCacheStore(dir);
            // 懒打开：还没写过任何东西时没有库文件，占用为 0
            Assert.Equal(0, store.UsageBytes());
            store.PutResponse("k", "http://a:1", "chat", "v", 1);
            Assert.True(store.UsageBytes() > 0);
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
