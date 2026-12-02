using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.Web.WebView2.Core;

namespace Dsh.App;

/// <summary>
/// 断网隔离的沙箱 HTML 卡（WebView2）：
/// - 独立临时 UserDataFolder
/// - 关闭宿主对象、WebMessage、脚本弹窗、开发者工具与上下文菜单
/// - WebResourceRequested 拦截阻断全部网络与本地文件请求（返回空 403）
/// - NavigationStarting 阻止一切外部导航（仅放行初始 NavigateToString）
/// - WebView2 运行时缺失或初始化失败时安全降级为只读文本摘要
/// </summary>
public static class SandboxHtmlCard
{
    public static UIElement Build(string html, string? summary = null, double height = 260)
    {
        var host = new Grid { MinHeight = Math.Clamp(height, 120, 560) };
        var fallback = new TextBlock
        {
            Text = string.IsNullOrWhiteSpace(summary) ? "[沙箱 HTML 卡片（已降级为只读文本）]" : summary,
            TextWrapping = TextWrapping.Wrap,
            IsTextSelectionEnabled = true,
            Opacity = 0.8
        };

        try
        {
            var wv = new WebView2 { Height = Math.Clamp(height, 120, 560) };
            host.Children.Add(wv);
            _ = InitializeSandboxedAsync(wv, html, host, fallback);
        }
        catch
        {
            host.Children.Add(fallback);
        }

        return host;
    }

    private static async Task InitializeSandboxedAsync(WebView2 wv, string html, Grid host, UIElement fallback)
    {
        var tempUserData = Path.Combine(Path.GetTempPath(), "dsh-anywhere-wv2-sandbox", Guid.NewGuid().ToString("N"));
        try
        {
            Directory.CreateDirectory(tempUserData);
            var env = await CoreWebView2Environment.CreateWithOptionsAsync(null, tempUserData, null);
            await wv.EnsureCoreWebView2Async(env);
            var core = wv.CoreWebView2;

            core.Settings.AreHostObjectsAllowed = false;
            core.Settings.IsWebMessageEnabled = false;
            core.Settings.AreDefaultScriptDialogsEnabled = false;
            core.Settings.AreDevToolsEnabled = false;
            core.Settings.AreDefaultContextMenusEnabled = false;
            core.Settings.IsStatusBarEnabled = false;

            // 拦截并阻断全部网络与本地文件子资源请求
            core.AddWebResourceRequestedFilter("*", CoreWebView2WebResourceContext.All);
            core.WebResourceRequested += (_, args) =>
            {
                args.Response = core.Environment.CreateWebResourceResponse(null, 403, "Blocked", "");
            };

            // 仅允许初始 about:blank / data 内存页，禁止任何链接跳转或外链导航
            var initialLoaded = false;
            core.NavigationStarting += (_, args) =>
            {
                if (!initialLoaded && (args.Uri == "about:blank" || args.Uri.StartsWith("data:", StringComparison.OrdinalIgnoreCase)))
                {
                    initialLoaded = true;
                    return;
                }
                args.Cancel = true;
            };
            core.NewWindowRequested += (_, args) => args.Handled = true;

            wv.NavigateToString(html);
        }
        catch
        {
            host.Children.Clear();
            host.Children.Add(fallback);
        }
    }
}
