using System.Runtime.InteropServices.WindowsRuntime;
using Dsh.Core;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Windows.ApplicationModel.DataTransfer;
using Windows.Graphics.Imaging;
using Windows.Storage;
using Windows.Storage.Pickers;
using Windows.Storage.Streams;
using WinRT.Interop;

namespace Dsh.App;

/// <summary>
/// 头像库与服务器工作文件夹管理对话框（方形裁剪压缩导入 + 面包屑服务器浏览）。
/// </summary>
public static class AvatarFolderDialogs
{
    public static async Task ShowAvatarLibraryAsync(XamlRoot xamlRoot, nint hwnd, WindowsSessionController controller, string? botId)
    {
        var listPanel = new StackPanel { Spacing = 8 };
        var statusText = new TextBlock { Text = "正在加载头像库...", Opacity = 0.75 };

        async Task ReloadAsync()
        {
            var res = await controller.CallBotActionAsync("avatar-library", AvatarLibrary.LibraryPayload());
            listPanel.Children.Clear();
            var page = res is DsbotApi.Result.Ok ok ? AvatarLibrary.DecodePage(ok.Value) : new AvatarLibrary.Page([], 0, 0);
            statusText.Text = page.Items.Count == 0 ? "头像库为空，点击下方导入或直接拖入图片。" : $"共 {page.Total} 个头像（点击可设给当前 Bot）";

            foreach (var item in page.Items)
            {
                var row = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8 };
                row.Children.Add(new TextBlock { Text = item.Name, VerticalAlignment = VerticalAlignment.Center });
                var itemCopy = item;
                if (!string.IsNullOrEmpty(botId))
                {
                    var useBtn = new Button { Content = "设给当前 Bot", FontSize = 11 };
                    useBtn.Click += async (_, _) =>
                    {
                        await controller.CallBotActionAsync("update-bot", AvatarLibrary.SetBotAvatarPayload(botId, itemCopy.Id));
                        await controller.RefreshStateAsync();
                        statusText.Text = $"已应用头像：{itemCopy.Name}";
                    };
                    row.Children.Add(useBtn);
                }
                var delBtn = new Button { Content = "删除", FontSize = 11 };
                delBtn.Click += async (_, _) =>
                {
                    await controller.CallBotActionAsync("avatar-delete", AvatarLibrary.DeletePayload(itemCopy.Id));
                    await ReloadAsync();
                };
                row.Children.Add(delBtn);
                listPanel.Children.Add(row);
            }
        }

        async Task ImportStorageFileAsync(StorageFile file)
        {
            try
            {
                using var stream = await file.OpenReadAsync();
                var decoder = await BitmapDecoder.CreateAsync(stream);
                var sq = AvatarLibrary.CenterSquare((int)decoder.PixelWidth, (int)decoder.PixelHeight);
                using var outStream = new InMemoryRandomAccessStream();
                var encoder = await BitmapEncoder.CreateAsync(BitmapEncoder.JpegEncoderId, outStream);
                var transform = new BitmapTransform
                {
                    Bounds = new BitmapBounds { X = (uint)sq.Left, Y = (uint)sq.Top, Width = (uint)sq.Size, Height = (uint)sq.Size },
                    ScaledWidth = AvatarLibrary.Edge,
                    ScaledHeight = AvatarLibrary.Edge
                };
                var pixels = await decoder.GetPixelDataAsync(BitmapPixelFormat.Bgra8, BitmapAlphaMode.Premultiplied, transform, ExifOrientationMode.RespectExifOrientation, ColorManagementMode.DoNotColorManage);
                encoder.SetPixelData(BitmapPixelFormat.Bgra8, BitmapAlphaMode.Premultiplied, AvatarLibrary.Edge, AvatarLibrary.Edge, 96, 96, pixels.DetachPixelData());
                await encoder.FlushAsync();
                var buf = new byte[outStream.Size];
                outStream.Seek(0);
                await outStream.ReadAsync(buf.AsBuffer(), (uint)buf.Length, InputStreamOptions.None);

                var encoded = AvatarLibrary.EncodeDataUrl(buf);
                if (!encoded.Ok || encoded.DataUrl is null)
                {
                    statusText.Text = "导入失败：图片格式无效或体积超出上限。";
                    return;
                }
                var res = await controller.CallBotActionAsync("avatar-import", AvatarLibrary.ImportPayload(file.Name, encoded.DataUrl));
                statusText.Text = res is DsbotApi.Result.Ok ? $"已导入：{file.Name}" : "导入失败";
                await ReloadAsync();
            }
            catch
            {
                statusText.Text = $"无法读取图片：{file.Name}";
            }
        }

        var importBtn = new Button { Content = "选择图片导入（自动方形裁剪）", Style = (Style)Application.Current.Resources["AccentButtonStyle"] };
        importBtn.Click += async (_, _) =>
        {
            if (hwnd == 0) return;
            var picker = new FileOpenPicker();
            InitializeWithWindow.Initialize(picker, hwnd);
            picker.FileTypeFilter.Add(".png");
            picker.FileTypeFilter.Add(".jpg");
            picker.FileTypeFilter.Add(".jpeg");
            picker.FileTypeFilter.Add(".webp");
            var file = await picker.PickSingleFileAsync();
            if (file is not null) await ImportStorageFileAsync(file);
        };

        var root = new StackPanel { Spacing = 10, Width = 460, AllowDrop = true };
        root.DragOver += (_, e) => { if (e.DataView.Contains(StandardDataFormats.StorageItems)) e.AcceptedOperation = DataPackageOperation.Copy; };
        root.Drop += async (_, e) =>
        {
            if (!e.DataView.Contains(StandardDataFormats.StorageItems)) return;
            foreach (var item in await e.DataView.GetStorageItemsAsync())
            {
                if (item is StorageFile f) await ImportStorageFileAsync(f);
            }
        };
        root.Children.Add(importBtn);
        root.Children.Add(statusText);
        root.Children.Add(listPanel);

        _ = ReloadAsync();
        var dlg = new ContentDialog { Title = "头像库", Content = new ScrollViewer { MaxHeight = 460, Content = root }, CloseButtonText = "关闭", XamlRoot = xamlRoot };
        await dlg.ShowWithDefaultsAsync();
    }

    public static async Task ShowWorkFolderPickerAsync(XamlRoot xamlRoot, WindowsSessionController controller, string? botId, string? roomId)
    {
        var pathBox = new TextBox { Header = "服务器工作文件夹路径（留空则清除/各 Bot 用自己的文件夹）", PlaceholderText = "/home/user/project" };
        var crumbsPanel = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 4 };
        var entriesPanel = new StackPanel { Spacing = 4 };
        var statusText = new TextBlock { Text = "正在加载服务器目录...", Opacity = 0.75, TextWrapping = TextWrapping.Wrap };
        long listGen = 0;

        async Task BrowseAsync(string? path)
        {
            var myGen = Interlocked.Increment(ref listGen);
            var res = await controller.CallBotActionAsync("folder-list", WorkFolders.FolderListPayload(path));
            if (myGen != listGen) return; // 丢弃过期列表
            if (res is DsbotApi.Result.BotError err)
            {
                statusText.Text = $"无法读取目录：{err.Message}";
                return;
            }
            var listing = res is DsbotApi.Result.Ok ok ? WorkFolders.DecodeListing(ok.Value) : null;
            if (listing is null)
            {
                statusText.Text = "当前宿主不支持逐级浏览，可直接手输服务器路径。";
                return;
            }
            pathBox.Text = listing.Path;
            statusText.Text = $"当前目录：{listing.Path}";
            crumbsPanel.Children.Clear();
            foreach (var c in listing.Crumbs)
            {
                var btn = new Button { Content = c.Name, FontSize = 11, Padding = new Thickness(6, 2, 6, 2) };
                var cp = c.Path;
                btn.Click += async (_, _) => await BrowseAsync(cp);
                crumbsPanel.Children.Add(btn);
            }
            entriesPanel.Children.Clear();
            foreach (var e in WorkFolders.VisibleEntries(listing))
            {
                var btn = new Button { Content = $"📁 {e.Name}", HorizontalAlignment = HorizontalAlignment.Stretch, HorizontalContentAlignment = HorizontalAlignment.Left };
                var ep = e.Path;
                btn.Click += async (_, _) => await BrowseAsync(ep);
                entriesPanel.Children.Add(btn);
            }
        }

        async Task InitAsync()
        {
            var res = await controller.CallBotActionAsync("folders", "{}");
            var ov = res is DsbotApi.Result.Ok ok ? WorkFolders.DecodeOverview(ok.Value) : new WorkFolders.Overview(null, null, []);
            if (botId is null && roomId is null && !string.IsNullOrEmpty(ov.Team)) pathBox.Text = ov.Team;
            if (ov.CanBrowse) await BrowseAsync(null);
            else statusText.Text = ov.Folders.Count > 0 ? $"最近目录：{string.Join(" · ", ov.Folders.Select(f => f.Path))}" : "请直接输入服务器工作目录路径。";
        }

        var stack = new StackPanel { Spacing = 8, Width = 480 };
        stack.Children.Add(pathBox);
        stack.Children.Add(statusText);
        stack.Children.Add(new ScrollViewer { HorizontalScrollBarVisibility = ScrollBarVisibility.Auto, Content = crumbsPanel });
        stack.Children.Add(new ScrollViewer { MaxHeight = 220, Content = entriesPanel });

        var title = botId is not null ? "设置 Bot 工作文件夹" : roomId is not null ? "设置群工作文件夹" : "设置团队工作区";
        var dlg = new ContentDialog
        {
            Title = title,
            Content = stack,
            PrimaryButtonText = "保存",
            CloseButtonText = "取消",
            XamlRoot = xamlRoot
        };

        dlg.PrimaryButtonClick += async (_, args) =>
        {
            var deferral = args.GetDeferral();
            try
            {
                var p = string.IsNullOrWhiteSpace(pathBox.Text) ? null : pathBox.Text.Trim();
                DsbotApi.Result res;
                if (botId is not null) res = await controller.CallBotActionAsync("update-bot", WorkFolders.SetBotWorkDirPayload(botId, p));
                else if (roomId is not null) res = await controller.CallBotActionAsync("update-room", WorkFolders.SetRoomWorkDirPayload(roomId, p));
                else res = await controller.CallBotActionAsync("folders", WorkFolders.SetTeamWorkspacePayload(p));

                if (res is DsbotApi.Result.Ok)
                {
                    await controller.RefreshStateAsync();
                }
                else
                {
                    statusText.Text = res is DsbotApi.Result.BotError be ? $"保存被拒绝：{be.Message}" : "保存失败，请检查路径权限。";
                    args.Cancel = true;
                }
            }
            finally
            {
                deferral.Complete();
            }
        };

        _ = InitAsync();
        await dlg.ShowWithDefaultsAsync();
    }
}
