using System.Text;

namespace Dsh.Core;

/// <summary>
/// Windows 原生桌面端键盘命令与快捷键清单（windows-commands-a11y）：
/// 与 macOS 命令集对齐（⌘ 换 Ctrl，避开 Ctrl+C/V/X/A/Z/Y/W/Q 等系统与编辑保留键），
/// 为菜单、工具提示与快捷键一览对话框提供单一来源。
/// </summary>
public static class WindowsCommands
{
    public sealed record CommandEntry(
        string Id,
        string Shortcut,
        string LabelZh,
        string LabelEn,
        string CategoryZh,
        string CategoryEn)
    {
        public string Label => I18n.Tr(LabelZh, LabelEn);
        public string Category => I18n.Tr(CategoryZh, CategoryEn);
    }

    public static readonly IReadOnlySet<string> ReservedSystemShortcuts = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
    {
        "Ctrl+C", "Ctrl+V", "Ctrl+X", "Ctrl+A", "Ctrl+Z", "Ctrl+Y", "Ctrl+W", "Ctrl+Q", "Alt+F4", "Tab"
    };

    public static readonly IReadOnlyList<CommandEntry> All =
    [
        new("search", "Ctrl+K", "搜索 Bot / 群聊", "Search Bots / Groups", "导航", "Navigation"),
        new("prev-chat", "Ctrl+Up", "上一个聊天", "Previous chat", "导航", "Navigation"),
        new("next-chat", "Ctrl+Down", "下一个聊天", "Next chat", "导航", "Navigation"),
        new("needs-you", "Ctrl+1", "打开「需要你」汇总", "Open Needs You inbox", "导航", "Navigation"),
        new("toggle-sidebar", "Ctrl+B", "展开 / 收起侧栏", "Toggle sidebar", "窗口", "Window"),
        new("toggle-inspector", "Ctrl+I", "显示 / 隐藏详情面板", "Toggle inspector panel", "窗口", "Window"),
        new("settings", "Ctrl+,", "打开设置", "Open settings", "窗口", "Window"),
        new("reload", "Ctrl+R", "重新加载（亦支持 F5）", "Reload (also F5)", "窗口", "Window"),
        new("new-part", "Ctrl+N", "新建聊天分段", "New chat part", "聊天", "Chat"),
        new("focus-composer", "Ctrl+L", "聚焦输入框", "Focus composer", "聊天", "Chat"),
        new("side-chat", "Ctrl+Shift+S", "打开旁路提问（Side chat）", "Open Side chat", "聊天", "Chat"),
        new("shortcuts", "Ctrl+/", "显示快捷键一览", "Show keyboard shortcuts", "帮助", "Help"),
        new("dismiss", "Esc", "关闭详情面板或退出设置", "Close inspector or exit settings", "窗口", "Window")
    ];

    public static string? ShortcutOf(string id) =>
        All.FirstOrDefault(c => string.Equals(c.Id, id, StringComparison.Ordinal))?.Shortcut;

    public static string FormatHelpText()
    {
        var sb = new StringBuilder();
        foreach (var group in All.GroupBy(c => c.Category))
        {
            if (sb.Length > 0) sb.AppendLine();
            sb.AppendLine(group.Key);
            foreach (var cmd in group)
            {
                sb.AppendLine($"  {cmd.Shortcut,-16} {cmd.Label}");
            }
        }
        return sb.ToString().TrimEnd();
    }

    public static bool ContainsCjk(string? text)
    {
        if (string.IsNullOrEmpty(text)) return false;
        foreach (var ch in text)
        {
            if ((ch >= '\u4E00' && ch <= '\u9FFF') || (ch >= '\u3400' && ch <= '\u4DBF'))
            {
                return true;
            }
        }
        return false;
    }
}
