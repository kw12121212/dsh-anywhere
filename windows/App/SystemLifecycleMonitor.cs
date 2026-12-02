using System.Runtime.InteropServices;

namespace Dsh.App;

/// <summary>
/// 监听 Windows 系统睡眠/唤醒（WM_POWERBROADCAST）与会话锁定/解锁（WM_WTSSESSION_CHANGE）；
/// 窗口最小化不触发挂起，确保后台最小化时 feed 持续在线。
/// </summary>
public sealed class SystemLifecycleMonitor : IDisposable
{
    private const uint WmPowerBroadcast = 0x0218;
    private const uint WmWtsSessionChange = 0x02B1;
    private const int PbtApmSuspend = 0x0004;
    private const int PbtApmResumeSuspend = 0x0007;
    private const int PbtApmResumeAutomatic = 0x0012;
    private const int WtsSessionLock = 0x7;
    private const int WtsSessionUnlock = 0x8;
    private const uint NotifyForThisSession = 0;
    private const int GwlWndProc = -4;

    private delegate nint WndProcDelegate(nint hwnd, uint msg, nint wParam, nint lParam);

    private readonly nint _hwnd;
    private readonly Action<bool> _onSuspendedChanged;
    private readonly WndProcDelegate _wndProc;
    private nint _previousWndProc;
    private bool _wtsRegistered;
    private bool _disposed;
    private bool _isPowerSuspended;
    private bool _isSessionLocked;
    private bool _lastEffectiveSuspended;

    public SystemLifecycleMonitor(nint hwnd, Action<bool> onSuspendedChanged)
    {
        _hwnd = hwnd;
        _onSuspendedChanged = onSuspendedChanged;
        _wndProc = HandleWindowMessage;

        if (_hwnd != 0)
        {
            _wtsRegistered = WtsRegisterSessionNotification(_hwnd, NotifyForThisSession);
            var procPtr = Marshal.GetFunctionPointerForDelegate(_wndProc);
            _previousWndProc = SetWindowLongPtr(_hwnd, GwlWndProc, procPtr);
        }
    }

    private nint HandleWindowMessage(nint hwnd, uint msg, nint wParam, nint lParam)
    {
        if (msg == WmPowerBroadcast)
        {
            var code = (int)wParam;
            if (code == PbtApmSuspend) UpdateSuspendedState(powerSuspended: true);
            else if (code is PbtApmResumeAutomatic or PbtApmResumeSuspend) UpdateSuspendedState(powerSuspended: false);
        }
        else if (msg == WmWtsSessionChange)
        {
            var code = (int)wParam;
            if (code == WtsSessionLock) UpdateSuspendedState(sessionLocked: true);
            else if (code == WtsSessionUnlock) UpdateSuspendedState(sessionLocked: false);
        }

        return _previousWndProc != 0
            ? CallWindowProc(_previousWndProc, hwnd, msg, wParam, lParam)
            : DefWindowProc(hwnd, msg, wParam, lParam);
    }

    private void UpdateSuspendedState(bool? powerSuspended = null, bool? sessionLocked = null)
    {
        if (powerSuspended.HasValue) _isPowerSuspended = powerSuspended.Value;
        if (sessionLocked.HasValue) _isSessionLocked = sessionLocked.Value;
        var effective = _isPowerSuspended || _isSessionLocked;
        if (effective != _lastEffectiveSuspended)
        {
            _lastEffectiveSuspended = effective;
            _onSuspendedChanged(effective);
        }
    }

    public void Dispose()
    {
        if (_disposed) return;
        _disposed = true;
        if (_hwnd != 0)
        {
            if (_previousWndProc != 0)
            {
                SetWindowLongPtr(_hwnd, GwlWndProc, _previousWndProc);
                _previousWndProc = 0;
            }
            if (_wtsRegistered)
            {
                WtsUnRegisterSessionNotification(_hwnd);
                _wtsRegistered = false;
            }
        }
    }

    [DllImport("wtsapi32.dll", EntryPoint = "WTSRegisterSessionNotification")]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool WtsRegisterSessionNotification(nint hWnd, uint dwFlags);

    [DllImport("wtsapi32.dll", EntryPoint = "WTSUnRegisterSessionNotification")]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool WtsUnRegisterSessionNotification(nint hWnd);

    [DllImport("user32.dll", EntryPoint = "SetWindowLongPtrW")]
    private static extern nint SetWindowLongPtr(nint hWnd, int nIndex, nint dwNewLong);

    [DllImport("user32.dll", EntryPoint = "CallWindowProcW")]
    private static extern nint CallWindowProc(nint lpPrevWndFunc, nint hWnd, uint msg, nint wParam, nint lParam);

    [DllImport("user32.dll", EntryPoint = "DefWindowProcW")]
    private static extern nint DefWindowProc(nint hWnd, uint msg, nint wParam, nint lParam);
}
