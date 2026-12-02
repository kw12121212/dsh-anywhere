using System.Reflection;
using Dsh.Core;
using Microsoft.UI.Xaml;

namespace Dsh.App;

public partial class App : Application
{
    private MainWindow? _mainWindow;
    private readonly WindowsDiagnosticsSender _diagSender;

    public DiagnosticsEndpointStore DiagnosticsEndpointStore { get; }
    public DiagnosticsQueue DiagnosticsQueue { get; }
    public DiagnosticsRuntime DiagnosticsRuntime { get; }
    public WindowStateStore WindowStateStore { get; }

    public App()
    {
        InitializeComponent();

        var dataDir = WindowsPaths.NativeDataDirectory();
        DiagnosticsEndpointStore = new DiagnosticsEndpointStore(dataDir);
        DiagnosticsQueue = new DiagnosticsQueue(Path.Combine(dataDir, "diagnostics-queue"));
        WindowStateStore = new WindowStateStore(dataDir);
        _diagSender = new WindowsDiagnosticsSender();

        var versionText = typeof(App).Assembly
            .GetCustomAttribute<AssemblyInformationalVersionAttribute>()?
            .InformationalVersion;
        if (string.IsNullOrWhiteSpace(versionText))
        {
            throw new InvalidOperationException("缺少程序集版本元数据（AssemblyInformationalVersionAttribute）");
        }
        var versionCode = VersionSpec.Parse(versionText).VersionCode;

        DiagnosticsRuntime = new DiagnosticsRuntime(new DiagnosticsRuntimeDeps(
            Queue: DiagnosticsQueue,
            LoadEndpoint: () =>
            {
                var loaded = DiagnosticsEndpointStore.Load();
                return loaded.Status == DiagnosticsEndpointStatus.Ok ? loaded.Endpoint : null;
            },
            SendAsync: (target, body, ct) => _diagSender.SendAsync(target, body, ct),
            AppVersionName: versionText,
            AppVersionCode: versionCode,
            Device: Environment.MachineName,
            OsVersion: Environment.OSVersion.VersionString));

        AppDomain.CurrentDomain.UnhandledException += OnAppDomainUnhandledException;
        TaskScheduler.UnobservedTaskException += OnUnobservedTaskException;
        UnhandledException += OnWinUiUnhandledException;
    }

    protected override void OnLaunched(LaunchActivatedEventArgs args)
    {
        if (_mainWindow is not null)
        {
            _mainWindow.BringToFront();
            return;
        }
        _mainWindow = new MainWindow(DiagnosticsEndpointStore, DiagnosticsQueue, DiagnosticsRuntime, WindowStateStore);
        _mainWindow.Closed += (_, _) => _diagSender.Dispose();
        _mainWindow.Activate();
    }

    public void ActivateExistingMainWindow()
    {
        var window = _mainWindow;
        if (window is null) return;
        window.DispatcherQueue.TryEnqueue(() => window.BringToFront());
    }

    private void OnAppDomainUnhandledException(object sender, System.UnhandledExceptionEventArgs e)
    {
        var ex = e.ExceptionObject as Exception;
        var msg = ex?.Message ?? e.ExceptionObject?.ToString() ?? "Unhandled AppDomain exception";
        var stack = ex?.ToString() ?? "";
        DiagnosticsRuntime.ReportCrashSync("AppDomain", msg, stack);
    }

    private void OnUnobservedTaskException(object? sender, UnobservedTaskExceptionEventArgs e)
    {
        DiagnosticsRuntime.ReportCrashSync("TaskScheduler", e.Exception.Message, e.Exception.ToString());
    }

    private void OnWinUiUnhandledException(object sender, Microsoft.UI.Xaml.UnhandledExceptionEventArgs e)
    {
        var msg = e.Exception?.Message ?? e.Message ?? "Unhandled WinUI exception";
        var stack = e.Exception?.ToString() ?? "";
        DiagnosticsRuntime.ReportCrashSync("WinUI", msg, stack);
    }
}
