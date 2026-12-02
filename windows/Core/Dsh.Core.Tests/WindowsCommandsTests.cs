using Dsh.Core;
using Xunit;

namespace Dsh.Core.Tests;

public sealed class WindowsCommandsTests
{
    [Fact]
    public void AllCommands_HaveUniqueNonReservedShortcutsAndCleanEnglishLabels()
    {
        var seenIds = new HashSet<string>(StringComparer.Ordinal);
        var seenShortcuts = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

        foreach (var cmd in WindowsCommands.All)
        {
            Assert.True(seenIds.Add(cmd.Id), $"Duplicate command id: {cmd.Id}");
            Assert.True(seenShortcuts.Add(cmd.Shortcut), $"Duplicate shortcut: {cmd.Shortcut}");
            Assert.DoesNotContain(cmd.Shortcut, WindowsCommands.ReservedSystemShortcuts);
            Assert.False(string.IsNullOrWhiteSpace(cmd.LabelZh));
            Assert.False(string.IsNullOrWhiteSpace(cmd.LabelEn));
            Assert.False(WindowsCommands.ContainsCjk(cmd.LabelEn), $"English label contains CJK: {cmd.LabelEn}");
            Assert.False(WindowsCommands.ContainsCjk(cmd.CategoryEn), $"English category contains CJK: {cmd.CategoryEn}");
        }

        using (I18n.WithLang(Lang.En))
        {
            var helpEn = WindowsCommands.FormatHelpText();
            Assert.False(WindowsCommands.ContainsCjk(helpEn), $"English shortcut help contains CJK:\n{helpEn}");
            Assert.Contains("Ctrl+K", helpEn);
            Assert.Contains("Ctrl+B", helpEn);
            Assert.Contains("Ctrl+I", helpEn);
            Assert.Contains("Ctrl+Up", helpEn);
            Assert.Contains("Ctrl+Down", helpEn);
        }

        using (I18n.WithLang(Lang.Zh))
        {
            var helpZh = WindowsCommands.FormatHelpText();
            Assert.Contains("搜索", helpZh);
        }
    }

    [Fact]
    public void ConnectionCopy_InEnglishMode_ContainsNoCjkCharacters()
    {
        using (I18n.WithLang(Lang.En))
        {
            foreach (var status in Enum.GetValues<WindowsConnectionStatus>())
            {
                Assert.False(WindowsCommands.ContainsCjk(ConnectionCopy.StatusText(status)));
            }
            foreach (var err in Enum.GetValues<HarnessUrl.ErrorCategory>())
            {
                Assert.False(WindowsCommands.ContainsCjk(ConnectionCopy.UrlErrorText(err)));
            }
            foreach (var reason in Enum.GetValues<ProbeFailureReason>())
            {
                Assert.False(WindowsCommands.ContainsCjk(ConnectionCopy.ErrorTitle(reason)));
            }
            Assert.False(WindowsCommands.ContainsCjk(ConnectionCopy.ErrorHint("https://box.example.ts.net/")));
            Assert.False(WindowsCommands.ContainsCjk(ConnectionCopy.VersionBannerText("0.4.3", "0.2.2")));
            Assert.False(WindowsCommands.ContainsCjk(ConnectionCopy.ForbiddenHostHint("https://box.example.com/")));
        }
    }
}
