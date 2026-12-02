using System.Text.RegularExpressions;

namespace Dsh.Core;

/// <summary>
/// live work 条目到工作短语（与 WorkPhrase.kt / WorkPhrase.swift 对齐）。
/// </summary>
public static partial class WorkPhrase
{
    private const int OwnMax = 160;
    private const int TargetMax = 80;

    private enum PhraseKind
    {
        Thinking, OnIt, SwitchFolder, FreshChat, WaitAnswer, AskBot, StopBot,
        CreateBot, UpdateBot, Team, ReadGroup, ReadOwn, Remember, Forget, Recall,
        Keys, CreateGroup, UpdateGroup, DeleteGroup, PostGroup, Computer,
        SearchWeb, ReadPage, Shell, OpenFile, FindFiles, Write, Image
    }

    private static string TextOf(PhraseKind kind, Lang lang) => (kind, lang) switch
    {
        (PhraseKind.Thinking, Lang.Zh) => "思考中",
        (PhraseKind.Thinking, Lang.En) => "Thinking about it",
        (PhraseKind.OnIt, Lang.Zh) => "处理中",
        (PhraseKind.OnIt, Lang.En) => "On it",
        (PhraseKind.SwitchFolder, Lang.Zh) => "切换工作文件夹",
        (PhraseKind.SwitchFolder, Lang.En) => "Switching working folder",
        (PhraseKind.FreshChat, Lang.Zh) => "转入新对话",
        (PhraseKind.FreshChat, Lang.En) => "Moving to a fresh conversation",
        (PhraseKind.WaitAnswer, Lang.Zh) => "等你回答",
        (PhraseKind.WaitAnswer, Lang.En) => "Waiting for your answer",
        (PhraseKind.AskBot, Lang.Zh) => "询问其他 Bot",
        (PhraseKind.AskBot, Lang.En) => "Asking another Bot",
        (PhraseKind.StopBot, Lang.Zh) => "停止其他 Bot",
        (PhraseKind.StopBot, Lang.En) => "Stopping another Bot",
        (PhraseKind.CreateBot, Lang.Zh) => "创建 Bot",
        (PhraseKind.CreateBot, Lang.En) => "Creating a Bot",
        (PhraseKind.UpdateBot, Lang.Zh) => "更新 Bot",
        (PhraseKind.UpdateBot, Lang.En) => "Updating a Bot",
        (PhraseKind.Team, Lang.Zh) => "查看团队",
        (PhraseKind.Team, Lang.En) => "Checking the team",
        (PhraseKind.ReadGroup, Lang.Zh) => "阅读群聊",
        (PhraseKind.ReadGroup, Lang.En) => "Reading a group chat",
        (PhraseKind.ReadOwn, Lang.Zh) => "回看聊天",
        (PhraseKind.ReadOwn, Lang.En) => "Looking back through the chat",
        (PhraseKind.Remember, Lang.Zh) => "写入记忆",
        (PhraseKind.Remember, Lang.En) => "Saving to memory",
        (PhraseKind.Forget, Lang.Zh) => "更新记忆",
        (PhraseKind.Forget, Lang.En) => "Updating memory",
        (PhraseKind.Recall, Lang.Zh) => "查看记忆",
        (PhraseKind.Recall, Lang.En) => "Checking memory",
        (PhraseKind.Keys, Lang.Zh) => "查看密钥",
        (PhraseKind.Keys, Lang.En) => "Checking the keys",
        (PhraseKind.CreateGroup, Lang.Zh) => "创建群聊",
        (PhraseKind.CreateGroup, Lang.En) => "Creating a group",
        (PhraseKind.UpdateGroup, Lang.Zh) => "更新群聊",
        (PhraseKind.UpdateGroup, Lang.En) => "Updating the group",
        (PhraseKind.DeleteGroup, Lang.Zh) => "删除群聊",
        (PhraseKind.DeleteGroup, Lang.En) => "Deleting the group",
        (PhraseKind.PostGroup, Lang.Zh) => "在群里发言",
        (PhraseKind.PostGroup, Lang.En) => "Posting in the group",
        (PhraseKind.Computer, Lang.Zh) => "使用电脑",
        (PhraseKind.Computer, Lang.En) => "Using the computer",
        (PhraseKind.SearchWeb, Lang.Zh) => "联网搜索",
        (PhraseKind.SearchWeb, Lang.En) => "Searching online",
        (PhraseKind.ReadPage, Lang.Zh) => "阅读网页",
        (PhraseKind.ReadPage, Lang.En) => "Reading a page",
        (PhraseKind.Shell, Lang.Zh) => "运行命令",
        (PhraseKind.Shell, Lang.En) => "Running shell commands",
        (PhraseKind.OpenFile, Lang.Zh) => "打开文件",
        (PhraseKind.OpenFile, Lang.En) => "Opening a file",
        (PhraseKind.FindFiles, Lang.Zh) => "查找文件",
        (PhraseKind.FindFiles, Lang.En) => "Looking through files",
        (PhraseKind.Write, Lang.Zh) => "写入修改",
        (PhraseKind.Write, Lang.En) => "Writing changes",
        (PhraseKind.Image, Lang.Zh) => "处理图片",
        (PhraseKind.Image, Lang.En) => "Working on an image",
        _ => ""
    };

    private static readonly Dictionary<string, PhraseKind> Exact = new(StringComparer.Ordinal)
    {
        ["ask_user_question"] = PhraseKind.WaitAnswer,
        ["list_secrets"] = PhraseKind.Keys,
        ["message_bot"] = PhraseKind.AskBot,
        ["stop_bot"] = PhraseKind.StopBot,
        ["create_bot"] = PhraseKind.CreateBot,
        ["update_bot"] = PhraseKind.UpdateBot,
        ["list_bots"] = PhraseKind.Team,
        ["read_group_chat"] = PhraseKind.ReadGroup,
        ["read_own_chat"] = PhraseKind.ReadOwn,
        ["bot_remember"] = PhraseKind.Remember,
        ["remember"] = PhraseKind.Remember,
        ["bot_forget"] = PhraseKind.Forget,
        ["forget"] = PhraseKind.Forget,
        ["bot_recall"] = PhraseKind.Recall,
        ["recall"] = PhraseKind.Recall,
        ["create_group"] = PhraseKind.CreateGroup,
        ["update_group"] = PhraseKind.UpdateGroup,
        ["delete_group"] = PhraseKind.DeleteGroup,
        ["post_to_group"] = PhraseKind.PostGroup,
    };

    private static readonly HashSet<string> Generic = ["ask_user", "request_secret", "group_relay"];

    [GeneratedRegex(@"^cua(_driver_native__|$)|^computer_")]
    private static partial Regex ComputerRegex();

    [GeneratedRegex(@"web_?search|search_?web", RegexOptions.IgnoreCase)]
    private static partial Regex SearchWebRegex();

    [GeneratedRegex(@"fetch|browse|browser|web", RegexOptions.IgnoreCase)]
    private static partial Regex ReadPageRegex();

    [GeneratedRegex(@"shell|bash|pwsh|powershell|exec|command|terminal", RegexOptions.IgnoreCase)]
    private static partial Regex ShellRegex();

    [GeneratedRegex(@"^(read|view|cat)\b|read_", RegexOptions.IgnoreCase)]
    private static partial Regex OpenFileRegex();

    [GeneratedRegex(@"grep|glob|list_dir|^ls$|find|search", RegexOptions.IgnoreCase)]
    private static partial Regex FindFilesRegex();

    [GeneratedRegex(@"write|edit|patch|apply|replace", RegexOptions.IgnoreCase)]
    private static partial Regex WriteRegex();

    [GeneratedRegex(@"image|photo|draw", RegexOptions.IgnoreCase)]
    private static partial Regex ImageRegex();

    [GeneratedRegex(@"[\s.。…]+$")]
    private static partial Regex TrailingRegex();

    public static string? ToolLabel(string tool, Lang? lang = null)
    {
        var resolvedLang = lang ?? I18n.Current;
        if (Generic.Contains(tool)) return null;
        if (Exact.TryGetValue(tool, out var exact)) return TextOf(exact, resolvedLang);

        if (ComputerRegex().IsMatch(tool)) return TextOf(PhraseKind.Computer, resolvedLang);
        if (SearchWebRegex().IsMatch(tool)) return TextOf(PhraseKind.SearchWeb, resolvedLang);
        if (ReadPageRegex().IsMatch(tool)) return TextOf(PhraseKind.ReadPage, resolvedLang);
        if (ShellRegex().IsMatch(tool)) return TextOf(PhraseKind.Shell, resolvedLang);
        if (OpenFileRegex().IsMatch(tool)) return TextOf(PhraseKind.OpenFile, resolvedLang);
        if (FindFilesRegex().IsMatch(tool)) return TextOf(PhraseKind.FindFiles, resolvedLang);
        if (WriteRegex().IsMatch(tool)) return TextOf(PhraseKind.Write, resolvedLang);
        if (ImageRegex().IsMatch(tool)) return TextOf(PhraseKind.Image, resolvedLang);
        return null;
    }

    public static string Phrase(DshJsonObject? doing, Lang? lang = null)
    {
        var resolvedLang = lang ?? I18n.Current;
        if (doing is null) return TextOf(PhraseKind.Thinking, resolvedLang);
        if (doing.GetBool("switching") == true)
        {
            return TextOf(doing.GetBool("folder") == true ? PhraseKind.SwitchFolder : PhraseKind.FreshChat, resolvedLang);
        }
        var said = doing.GetNonBlankString("said") ?? doing.GetNonBlankString("note");
        if (said is not null)
        {
            var stripped = TrailingRegex().Replace(said, "").Trim();
            if (stripped.Length > 0) return I18n.Clip(stripped, OwnMax);
        }
        var tool = doing.GetNonBlankString("tool");
        if (tool is null) return TextOf(PhraseKind.Thinking, resolvedLang);

        var label = ToolLabel(tool, resolvedLang) ?? TextOf(PhraseKind.OnIt, resolvedLang);
        var target = doing.GetNonBlankString("target")?.Trim();
        return !string.IsNullOrEmpty(target)
            ? $"{label} · {I18n.Clip(target, TargetMax)}"
            : label;
    }
}
