using Microsoft.UI.Dispatching;
using Microsoft.UI.Xaml;
using Microsoft.Windows.AppLifecycle;

namespace Dsh.App;

public static class Program
{
    private const string SingleInstanceKey = "work.keepwriting.dsh-anywhere.main";

    [STAThread]
    public static int Main(string[] args)
    {
        WinRT.ComWrappersSupport.InitializeComWrappers();

        var isRedirect = DecideRedirection();
        if (isRedirect)
        {
            return 0;
        }

        Application.Start(p =>
        {
            var context = new DispatcherQueueSynchronizationContext(DispatcherQueue.GetForCurrentThread());
            SynchronizationContext.SetSynchronizationContext(context);
            new App();
        });
        return 0;
    }

    private static bool DecideRedirection()
    {
        try
        {
            var activationArgs = AppInstance.GetCurrent().GetActivatedEventArgs();
            var keyInstance = AppInstance.FindOrRegisterForKey(SingleInstanceKey);
            if (!keyInstance.IsCurrent)
            {
                // 在后台线程执行异步重定向等待，避免阻塞 STA 消息泵
                Task.Run(() => keyInstance.RedirectActivationToAsync(activationArgs).AsTask())
                    .GetAwaiter()
                    .GetResult();
                return true;
            }
            keyInstance.Activated += OnAppInstanceActivated;
            return false;
        }
        catch
        {
            // 若某些受限沙箱环境不支持 AppInstance 注册，降级正常启动不崩溃
            return false;
        }
    }

    private static void OnAppInstanceActivated(object? sender, AppActivationArguments args)
    {
        if (Application.Current is App app)
        {
            app.ActivateExistingMainWindow();
        }
    }
}
