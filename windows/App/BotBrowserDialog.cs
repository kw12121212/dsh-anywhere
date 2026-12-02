using System.Runtime.InteropServices.WindowsRuntime;
using Dsh.Core;
using Microsoft.UI.Dispatching;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using Microsoft.UI.Xaml.Media.Imaging;
using Windows.Storage.Streams;

namespace Dsh.App;

/// <summary>
/// Bot 浏览器快照与持有控制对话框（前台约 2 秒单飞轮询、快照仅存内存可缩放、Web 宿主降级）。
/// </summary>
public static class BotBrowserDialog
{
    public static async Task ShowAsync(XamlRoot xamlRoot, DispatcherQueue dispatcherQueue, WindowsSessionController controller, string botId, string botName)
    {
        var poll = new BotBrowser.PollController();
        var statusText = new TextBlock { Text = "正在获取浏览器画面...", TextWrapping = TextWrapping.Wrap };
        var hintText = new TextBlock { FontSize = 12, Opacity = 0.78, TextWrapping = TextWrapping.Wrap, Visibility = Visibility.Collapsed };
        var imageView = new Image { MaxHeight = 420, Stretch = Stretch.Uniform };
        var scroller = new ScrollViewer
        {
            MaxHeight = 440,
            ZoomMode = ZoomMode.Enabled,
            MinZoomFactor = 0.5f,
            MaxZoomFactor = 3.0f,
            HorizontalScrollBarVisibility = ScrollBarVisibility.Auto,
            VerticalScrollBarVisibility = ScrollBarVisibility.Auto,
            Content = imageView
        };

        var takeoverBtn = new Button { Content = "接管" };
        var giveBackBtn = new Button { Content = "交还" };
        var stopBtn = new Button { Content = "停止浏览器" };

        void RefreshControls()
        {
            var snap = controller.CurrentSnapshot;
            var host = BotBrowser.DecodeHost(snap.StateRaw);
            var hold = BotBrowser.DecodeHold(snap.StateRaw, botId);
            var ctrl = BotBrowser.DeriveControls(host, hold);
            takeoverBtn.IsEnabled = ctrl.CanTakeover;
            giveBackBtn.IsEnabled = ctrl.CanGiveBack;
            stopBtn.IsEnabled = ctrl.CanStop;
            if (ctrl.DesktopOnlyHint)
            {
                hintText.Text = "当前远端为 dsh Web 宿主：接管与交还请在桌面应用中操作，此处仅支持查看与停止。";
                hintText.Visibility = Visibility.Visible;
            }
            else
            {
                hintText.Visibility = Visibility.Collapsed;
            }
        }

        async Task PollOnceAsync()
        {
            RefreshControls();
            var token = poll.TryBeginFetch();
            if (token is null) return;
            var res = await controller.CallBotActionAsync("browser-frame", BotBrowser.FramePayload(botId));
            var isHostOff = res is DsbotApi.Result.BotError { Code: "bot/browser-off" };
            if (!poll.FinishFetch(token.Value, isHostOff)) return;

            if (res is DsbotApi.Result.BotError be)
            {
                statusText.Text = BotBrowser.ErrorHint(be.Code);
                return;
            }
            if (res is DsbotApi.Result.Ok ok && BotBrowser.DecodeFrame(ok.Value) is { } frame)
            {
                statusText.Text = string.IsNullOrWhiteSpace(frame.Title) ? "浏览器运行中" : frame.Title;
                using var ms = new InMemoryRandomAccessStream();
                await ms.WriteAsync(frame.Bytes.AsBuffer());
                ms.Seek(0);
                var bmp = new BitmapImage();
                await bmp.SetSourceAsync(ms);
                imageView.Source = bmp;
            }
        }

        takeoverBtn.Click += async (_, _) => { await controller.CallBotActionAsync("browser-takeover", BotBrowser.TakeoverPayload(botId)); await controller.RefreshStateAsync(); RefreshControls(); };
        giveBackBtn.Click += async (_, _) => { await controller.CallBotActionAsync("browser-give-back", BotBrowser.GiveBackPayload(botId)); await controller.RefreshStateAsync(); RefreshControls(); };
        stopBtn.Click += async (_, _) => { await controller.CallBotActionAsync("browser-stop", BotBrowser.StopPayload(botId)); await controller.RefreshStateAsync(); RefreshControls(); };

        var btnRow = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8 };
        btnRow.Children.Add(takeoverBtn);
        btnRow.Children.Add(giveBackBtn);
        btnRow.Children.Add(stopBtn);

        var root = new StackPanel { Spacing = 8, Width = 540 };
        root.Children.Add(statusText);
        root.Children.Add(hintText);
        root.Children.Add(btnRow);
        root.Children.Add(scroller);

        var timer = dispatcherQueue.CreateTimer();
        timer.Interval = TimeSpan.FromMilliseconds(BotBrowser.PollIntervalMs);
        timer.Tick += (_, _) => _ = PollOnceAsync();

        poll.SetVisible(true);
        poll.SetOnline(controller.CurrentSnapshot.Status == WindowsConnectionStatus.Online);
        RefreshControls();
        timer.Start();
        _ = PollOnceAsync();

        var dlg = new ContentDialog
        {
            Title = $"Bot 浏览器 · {botName}",
            Content = root,
            CloseButtonText = "关闭",
            XamlRoot = xamlRoot
        };
        try
        {
            await dlg.ShowWithDefaultsAsync();
        }
        finally
        {
            timer.Stop();
            poll.SetVisible(false);
            imageView.Source = null; // 关闭释放内存快照
        }
    }
}
