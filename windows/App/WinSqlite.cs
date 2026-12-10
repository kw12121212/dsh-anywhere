using System.Runtime.InteropServices;
using System.Text;

namespace Dsh.App;

/// <summary>winsqlite3 调用失败（返回码不是 OK / ROW / DONE）。</summary>
internal sealed class WinSqliteException(int code, string message) : Exception($"SQLite {code}: {message}")
{
    public int Code { get; } = code;
}

/// <summary>
/// 系统自带 winsqlite3.dll 的最小封装（offline-viewing）：打开连接、执行 SQL、预编译语句与绑定/读取，
/// 只用到 SQLite C API 的一小部分。不含任何 WinRT/WinUI 依赖，随测试工程链接源文件编译。
/// SQL 一律用最老的写法（INSERT OR REPLACE、普通参数绑定），不依赖新版 SQLite 才有的语法。
/// </summary>
internal static class WinSqlite
{
    internal const int Row = 100;
    internal const int Done = 101;
    private const int Ok = 0;
    private const int OpenReadWrite = 0x00000002;
    private const int OpenCreate = 0x00000004;
    private const int OpenFullMutex = 0x00010000;

    /// <summary>SQLITE_TRANSIENT：让 SQLite 复制绑定的文本，而不是引用托管内存。</summary>
    internal static readonly IntPtr Transient = new(-1);

    [DllImport("winsqlite3.dll", CallingConvention = CallingConvention.Cdecl)]
    internal static extern int sqlite3_open_v2(byte[] filename, out IntPtr db, int flags, IntPtr vfs);

    [DllImport("winsqlite3.dll", CallingConvention = CallingConvention.Cdecl)]
    internal static extern int sqlite3_close_v2(IntPtr db);

    [DllImport("winsqlite3.dll", CallingConvention = CallingConvention.Cdecl)]
    internal static extern int sqlite3_exec(IntPtr db, byte[] sql, IntPtr callback, IntPtr argument, IntPtr errorMessage);

    [DllImport("winsqlite3.dll", CallingConvention = CallingConvention.Cdecl)]
    internal static extern int sqlite3_prepare_v2(IntPtr db, byte[] sql, int byteCount, out IntPtr statement, IntPtr tail);

    [DllImport("winsqlite3.dll", CallingConvention = CallingConvention.Cdecl)]
    internal static extern int sqlite3_step(IntPtr statement);

    [DllImport("winsqlite3.dll", CallingConvention = CallingConvention.Cdecl)]
    internal static extern int sqlite3_reset(IntPtr statement);

    [DllImport("winsqlite3.dll", CallingConvention = CallingConvention.Cdecl)]
    internal static extern int sqlite3_finalize(IntPtr statement);

    [DllImport("winsqlite3.dll", CallingConvention = CallingConvention.Cdecl)]
    internal static extern int sqlite3_bind_text(IntPtr statement, int index, byte[] value, int byteCount, IntPtr destructor);

    [DllImport("winsqlite3.dll", CallingConvention = CallingConvention.Cdecl)]
    internal static extern int sqlite3_bind_int64(IntPtr statement, int index, long value);

    [DllImport("winsqlite3.dll", CallingConvention = CallingConvention.Cdecl)]
    internal static extern int sqlite3_bind_null(IntPtr statement, int index);

    [DllImport("winsqlite3.dll", CallingConvention = CallingConvention.Cdecl)]
    internal static extern IntPtr sqlite3_column_text(IntPtr statement, int column);

    [DllImport("winsqlite3.dll", CallingConvention = CallingConvention.Cdecl)]
    internal static extern int sqlite3_column_bytes(IntPtr statement, int column);

    [DllImport("winsqlite3.dll", CallingConvention = CallingConvention.Cdecl)]
    internal static extern long sqlite3_column_int64(IntPtr statement, int column);

    [DllImport("winsqlite3.dll", CallingConvention = CallingConvention.Cdecl)]
    internal static extern int sqlite3_column_type(IntPtr statement, int column);

    [DllImport("winsqlite3.dll", CallingConvention = CallingConvention.Cdecl)]
    internal static extern void sqlite3_busy_timeout(IntPtr db, int milliseconds);

    [DllImport("winsqlite3.dll", CallingConvention = CallingConvention.Cdecl)]
    internal static extern IntPtr sqlite3_errmsg(IntPtr db);

    private static byte[] Z(string text) => Encoding.UTF8.GetBytes(text + "\0");

    internal static WinSqliteConnection Open(string path)
    {
        var code = sqlite3_open_v2(Z(path), out var db, OpenReadWrite | OpenCreate | OpenFullMutex, IntPtr.Zero);
        if (code != Ok)
        {
            if (db != IntPtr.Zero) sqlite3_close_v2(db);
            throw new WinSqliteException(code, "open failed");
        }
        // 打开与关闭之间不抛异常，调用方拿到的一定是可用（或已关闭）的连接
        sqlite3_busy_timeout(db, 2000);
        return new WinSqliteConnection(db);
    }
}

/// <summary>一个数据库连接；调用方负责串行使用（存储里由锁保证）。</summary>
internal sealed class WinSqliteConnection : IDisposable
{
    private IntPtr _db;

    internal WinSqliteConnection(IntPtr db) => _db = db;

    /// <summary>执行一段可以含多条语句的 SQL（建表、事务、不带参数的删除等）。</summary>
    public void Exec(string sql)
    {
        var code = WinSqlite.sqlite3_exec(_db, Encoding.UTF8.GetBytes(sql + "\0"), IntPtr.Zero, IntPtr.Zero, IntPtr.Zero);
        if (code != 0) throw new WinSqliteException(code, Message());
    }

    public WinSqliteStatement Prepare(string sql)
    {
        var bytes = Encoding.UTF8.GetBytes(sql + "\0");
        var code = WinSqlite.sqlite3_prepare_v2(_db, bytes, bytes.Length, out var statement, IntPtr.Zero);
        if (code != 0)
        {
            if (statement != IntPtr.Zero) WinSqlite.sqlite3_finalize(statement);
            throw new WinSqliteException(code, Message());
        }
        return new WinSqliteStatement(statement);
    }

    private string Message() => Marshal.PtrToStringUTF8(WinSqlite.sqlite3_errmsg(_db)) ?? string.Empty;

    public void Dispose()
    {
        if (_db == IntPtr.Zero) return;
        WinSqlite.sqlite3_close_v2(_db);
        _db = IntPtr.Zero;
    }
}

/// <summary>一条预编译语句：绑定参数、逐步执行、读取当前行。</summary>
internal sealed class WinSqliteStatement : IDisposable
{
    private IntPtr _statement;

    internal WinSqliteStatement(IntPtr statement) => _statement = statement;

    public void BindText(int index, string value)
    {
        var bytes = Encoding.UTF8.GetBytes(value);
        var code = WinSqlite.sqlite3_bind_text(_statement, index, bytes, bytes.Length, WinSqlite.Transient);
        if (code != 0) throw new WinSqliteException(code, "bind failed");
    }

    public void BindLong(int index, long value)
    {
        var code = WinSqlite.sqlite3_bind_int64(_statement, index, value);
        if (code != 0) throw new WinSqliteException(code, "bind failed");
    }

    public void BindNull(int index)
    {
        var code = WinSqlite.sqlite3_bind_null(_statement, index);
        if (code != 0) throw new WinSqliteException(code, "bind failed");
    }

    /// <summary>推进一步：还有数据行返回 true，执行完毕返回 false。</summary>
    public bool Step()
    {
        var code = WinSqlite.sqlite3_step(_statement);
        if (code == WinSqlite.Row) return true;
        if (code == WinSqlite.Done) return false;
        throw new WinSqliteException(code, "step failed");
    }

    /// <summary>当前行某一列的 UTF-8 文本；SQL NULL 返回 null。</summary>
    public string? Text(int column)
    {
        var pointer = WinSqlite.sqlite3_column_text(_statement, column);
        if (pointer == IntPtr.Zero) return null;
        var length = WinSqlite.sqlite3_column_bytes(_statement, column);
        var buffer = new byte[length];
        if (length > 0) Marshal.Copy(pointer, buffer, 0, length);
        return Encoding.UTF8.GetString(buffer);
    }

    /// <summary>执行完后复位（绑定值保留），供同一条语句换参数重复执行。</summary>
    public void Reset()
    {
        var code = WinSqlite.sqlite3_reset(_statement);
        if (code != 0) throw new WinSqliteException(code, "reset failed");
    }

    public long Long(int column) => WinSqlite.sqlite3_column_int64(_statement, column);

    /// <summary>当前行某一列是否为 SQL NULL（SQLITE_NULL = 5）。</summary>
    public bool IsNull(int column) => WinSqlite.sqlite3_column_type(_statement, column) == 5;

    public void Dispose()
    {
        if (_statement == IntPtr.Zero) return;
        WinSqlite.sqlite3_finalize(_statement);
        _statement = IntPtr.Zero;
    }
}
