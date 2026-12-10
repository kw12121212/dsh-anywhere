using Dsh.App;
using Dsh.Core;
using Xunit;

namespace Dsh.Core.Tests;

/// <summary>
/// windows-offline-send-queue：离线发送队列的 winsqlite3 适配器（SqliteSendQueueStore，以链接源文件方式编入本工程）
/// 在 Windows 宿主上真正跑通——读写往返、改状态与删除、按源清除、重开后还在、并发写入、库损坏后挪到旁边（不删除）
/// 并重建、目录不可用时静默报失败。非 Windows 平台没有 winsqlite3，用例直接通过（回归命令里的 dotnet test 在 Linux 上照常运行）。
/// </summary>
public sealed class SqliteSendQueueStoreTests
{
    private static string MakeTempDir()
    {
        var dir = Path.Combine(Path.GetTempPath(), $"dsh-win-sendqueue-{Guid.NewGuid():N}");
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

    private static string DbPath(string dir) => Path.Combine(dir, SqliteSendQueueStore.FileName);

    private static SendQueue.Row Row(long id, long outboxId, string origin = "https://a.example.test", string chat = "key-a", SendQueue.RowState state = SendQueue.RowState.Queued) =>
        new(id, outboxId, origin, chat, "s1", $"消息 {outboxId}", 10 * outboxId, state, 1_700_000_000_000 + outboxId);

    [Fact]
    public void Rows_RoundTrip_AndSurviveReopen()
    {
        if (!OperatingSystem.IsWindows()) return;
        var dir = MakeTempDir();
        try
        {
            using (var store = new SqliteSendQueueStore(dir))
            {
                var first = store.Insert(Row(0, 1));
                var second = store.Insert(Row(0, 2, chat: "key-b"));
                Assert.Equal(1, first);
                Assert.Equal(2, second);
                // 补发推进：排队 → 发送中 → 已发送；认领后行号不变
                Assert.True(store.Update(Row(1, 1, state: SendQueue.RowState.Sending)));
                Assert.True(store.Update(Row(1, 1, state: SendQueue.RowState.Sent)));
                Assert.Equal(
                    [Row(1, 1, state: SendQueue.RowState.Sent), Row(2, 2, chat: "key-b")],
                    store.Load());
            }

            // 关掉重开（相当于退出应用再启动）：每一列都还在，状态与顺序都对
            using var reopened = new SqliteSendQueueStore(dir);
            Assert.Equal(
                [Row(1, 1, state: SendQueue.RowState.Sent), Row(2, 2, chat: "key-b")],
                reopened.Load());

            // 新行接着自增，不会与旧行撞号；删除后再读就没有了
            Assert.Equal(3, reopened.Insert(Row(0, 3)));
            Assert.True(reopened.Delete(2));
            Assert.Equal(
                [Row(1, 1, state: SendQueue.RowState.Sent), Row(3, 3)],
                reopened.Load());
        }
        finally
        {
            DeleteTempDir(dir);
        }
    }

    [Fact]
    public void Load_ListsEveryOrigin_InInsertionOrder_AndPurgeKeepsOnlyTheCurrentOrigin()
    {
        if (!OperatingSystem.IsWindows()) return;
        var dir = MakeTempDir();
        try
        {
            using var store = new SqliteSendQueueStore(dir);
            const string originB = "https://b.example.test";
            store.Insert(Row(0, 1));
            store.Insert(Row(0, 2, origin: originB, chat: "key-b1"));
            store.Insert(Row(0, 3));
            store.Insert(Row(0, 4, origin: "https://old.example.test", chat: "key-old"));

            Assert.Equal([1L, 2L, 3L, 4L], store.Load().Select(r => r.Id).ToArray());
            store.DeleteOtherOrigins(originB);
            Assert.Equal([Row(2, 2, origin: originB, chat: "key-b1")], store.Load());
            store.DeleteOtherOrigins(originB); // 再清一次没有副作用
            Assert.Single(store.Load());
        }
        finally
        {
            DeleteTempDir(dir);
        }
    }

    [Fact]
    public void UpdateAndDelete_ReportWhetherTheRowExisted()
    {
        if (!OperatingSystem.IsWindows()) return;
        var dir = MakeTempDir();
        try
        {
            using var store = new SqliteSendQueueStore(dir);
            var id = store.Insert(Row(0, 1))!.Value;
            Assert.False(store.Update(Row(id + 100, 1, state: SendQueue.RowState.Failed)));
            Assert.False(store.Delete(id + 100));
            Assert.True(store.Delete(id));
            Assert.False(store.Delete(id)); // 已经删掉
            Assert.False(store.Update(Row(id, 1, state: SendQueue.RowState.Failed)));
            Assert.Empty(store.Load());
        }
        finally
        {
            DeleteTempDir(dir);
        }
    }

    [Fact]
    public void UnknownStateNames_LoadAsFailed_SoTheyAreNeverResentAutomatically()
    {
        if (!OperatingSystem.IsWindows()) return;
        var dir = MakeTempDir();
        try
        {
            using (var store = new SqliteSendQueueStore(dir))
            {
                store.Insert(Row(0, 1));
            }
            // 模拟库来自更新的版本：状态名本版本不认识
            using (var db = WinSqlite.Open(DbPath(dir)))
            {
                db.Exec("UPDATE send_queue SET state = 'SomethingNew'");
                db.Dispose();
            }
            using var reopened = new SqliteSendQueueStore(dir);
            Assert.Equal([Row(1, 1, state: SendQueue.RowState.Failed)], reopened.Load());
        }
        finally
        {
            DeleteTempDir(dir);
        }
    }

    [Fact]
    public async Task Concurrent_Writers_GetUniqueIds_AndNothingIsLost()
    {
        if (!OperatingSystem.IsWindows()) return;
        var dir = MakeTempDir();
        try
        {
            using var store = new SqliteSendQueueStore(dir);
            await Task.WhenAll(Enumerable.Range(0, 4).Select(writer => Task.Run(() =>
            {
                for (var i = 0; i < 50; i++) Assert.NotNull(store.Insert(Row(0, writer * 1000 + i, chat: $"key-{writer}")));
            })));
            var rows = store.Load();
            Assert.Equal(200, rows.Count);
            Assert.Equal(200, rows.Select(r => r.Id).Distinct().Count());
            Assert.Equal(1, rows[0].Id);
            Assert.Equal(200, rows[^1].Id);
        }
        finally
        {
            DeleteTempDir(dir);
        }
    }

    [Fact]
    public void DamagedDatabase_IsMovedAside_NotDeleted_AndAnEmptyOneRebuilt()
    {
        if (!OperatingSystem.IsWindows()) return;
        var dir = MakeTempDir();
        try
        {
            using (var store = new SqliteSendQueueStore(dir))
            {
                store.Insert(Row(0, 1));
            }
            // 库文件被截断 / 写坏（断电、磁盘错误、外部工具误改）
            var damaged = "this is not a sqlite database at all - 用户还没发出去的消息原来在这里"u8.ToArray();
            File.WriteAllBytes(DbPath(dir), damaged);

            using var store2 = new SqliteSendQueueStore(dir);
            Assert.Empty(store2.Load()); // 读不出：当作没有队列
            var id = store2.Insert(Row(0, 2));
            Assert.NotNull(id); // 已经重建空库，可以继续用

            // 原文件原样挪到旁边，一个字节都没删；下次损坏再挪一次也不会覆盖它
            var aside = Directory.GetFiles(dir, $"{SqliteSendQueueStore.FileName}.*.corrupt");
            var shelved = Assert.Single(aside);
            Assert.Equal(damaged, File.ReadAllBytes(shelved));
            using var reopened = new SqliteSendQueueStore(dir);
            Assert.Equal([Row(id!.Value, 2)], reopened.Load());
            Assert.Single(Directory.GetFiles(dir, $"{SqliteSendQueueStore.FileName}.*.corrupt"));
        }
        finally
        {
            DeleteTempDir(dir);
        }
    }

    [Fact]
    public void UnusableDirectory_ReportsFailures_WithoutThrowing()
    {
        if (!OperatingSystem.IsWindows()) return;
        var dir = MakeTempDir();
        try
        {
            // 路径被一个普通文件占着：建不了目录
            var blocked = Path.Combine(dir, "blocked");
            File.WriteAllText(blocked, "not a directory");
            using var store = new SqliteSendQueueStore(blocked);
            Assert.Null(store.Insert(Row(0, 1)));
            Assert.Empty(store.Load());
            Assert.False(store.Update(Row(1, 1, state: SendQueue.RowState.Sent)));
            Assert.False(store.Delete(1));
            store.DeleteOtherOrigins("https://a.example.test");
            Assert.Null(store.Insert(Row(0, 2))); // 停用之后一直报失败，不外抛
        }
        finally
        {
            DeleteTempDir(dir);
        }
    }
}
