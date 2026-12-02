namespace Dsh.Core;

/// <summary>
/// 0.3.10+ 聊天状态条与群协作纯逻辑（与 android/core ChatBars.kt / macOS ChatBars.swift 对齐）：
/// 后台任务条、电脑操作请求、模型失败修复卡、群目标阶段进度、@ 成员补全与控制端点请求体。
/// 所有派生函数对缺失或畸形字段一律安全降级为空/null，绝不抛异常。
/// </summary>
public static class ChatBars
{
    public const int TitleMax = 80;
    public const int ListMax = 20;
    public const int StagesMax = 20;
    public const string TopUpUrl = "https://platform.deepseek.com/top_up";

    public sealed record BgTask(string Id, string BotId, string Title, string Status, bool Running);

    public sealed record ComputerAsk(string Id, string BotId, string? SessionId, string? RoomId, string AppName);

    public sealed record RepairCard(string Code, string Title, string Guidance, bool TopUp, bool FixInProviders);

    public sealed record GoalStage(string Title, string Status);

    public sealed record RoomGoal(string Title, string Status, IReadOnlyList<GoalStage> Stages, int CompletedCount);

    public static IReadOnlyList<BgTask> TasksOf(DshJsonObject? state, string? botId, string? roomId)
    {
        if (state is null) return [];
        var targetBots = new HashSet<string>(StringComparer.Ordinal);
        if (botId is not null) targetBots.Add(botId);
        if (roomId is not null && state.GetArray("rooms") is { } rooms)
        {
            var r = rooms.Select(v => v.AsObject).FirstOrDefault(o => o?.GetNonEmptyString("id") == roomId);
            if (r is not null)
            {
                foreach (var m in r.GetStringList("members")) targetBots.Add(m);
            }
        }
        if (targetBots.Count == 0) return [];

        var output = new List<BgTask>();
        if (state.GetArray("bots") is { } bots)
        {
            foreach (var b in bots)
            {
                if (b.AsObject is not { } bo) continue;
                var id = bo.GetNonEmptyString("id");
                if (id is null || !targetBots.Contains(id)) continue;
                if (bo.GetArray("tasks") is not { } tasks) continue;
                foreach (var t in tasks)
                {
                    if (output.Count >= ListMax) break;
                    if (t.AsObject is not { } to) continue;
                    var tid = to.GetNonEmptyString("id");
                    if (tid is null) continue;
                    var status = to.GetNonEmptyString("status") ?? "running";
                    var running = to.GetBool("running") ?? (status is "running" or "working" or "queued");
                    if (!running) continue;
                    var title = I18n.Clip(to.GetNonEmptyString("title") ?? to.GetNonEmptyString("summary") ?? tid, TitleMax);
                    output.Add(new BgTask(tid, id, title, status, running));
                }
            }
        }
        return output;
    }

    public static IReadOnlyList<ComputerAsk> ComputerAsksOf(DshJsonObject? state, string? botId, string? roomId)
    {
        var asksObj = state?.GetObject("computerLive")?.GetObject("asks");
        if (asksObj is null) return [];
        var output = new List<ComputerAsk>();
        foreach (var (id, val) in asksObj.Entries)
        {
            if (output.Count >= ListMax) break;
            if (val.AsObject is not { } o) continue;
            var askBot = o.GetNonEmptyString("botId");
            var askRoom = o.GetNonEmptyString("roomId");
            var match = roomId is not null
                ? askRoom == roomId
                : botId is not null && askBot == botId && askRoom is null;
            if (!match || askBot is null) continue;
            var appName = o.GetNonEmptyString("app") ?? o.GetNonEmptyString("appName") ?? I18n.Tr("应用", "App");
            output.Add(new ComputerAsk(o.GetNonEmptyString("id") ?? id, askBot, o.GetNonEmptyString("sessionId"), askRoom, appName));
        }
        return output;
    }

    public static RepairCard? RepairOf(DshJsonObject? state, string? sessionId)
    {
        if (state is null || string.IsNullOrEmpty(sessionId)) return null;
        var err = state.GetObject("work")?.GetObject("turnErrors")?.GetObject(sessionId)
            ?? state.GetObject("turnErrors")?.GetObject(sessionId);
        if (err is null) return null;
        var code = err.GetNonEmptyString("code") ?? "UNKNOWN";
        return code switch
        {
            "MISSING_CREDENTIAL" or "INVALID_CREDENTIAL" or "AUTH" => new RepairCard(
                code, I18n.Tr("模型 API Key 无效或缺失", "Missing or invalid API key"),
                I18n.Tr("请在「设置 → 模型与能力」检查或更新对应服务商的 API Key。", "Check or update the provider API key in Settings → Models."),
                TopUp: false, FixInProviders: true),
            "QUOTA" or "ACCOUNT_QUOTA" => new RepairCard(
                code, I18n.Tr("模型账户额度已用尽", "Account quota exhausted"),
                I18n.Tr("请前往模型服务商控制台充值，或在设置中切换到其他可用模型。", "Top up your balance or switch to another model in Settings."),
                TopUp: true, FixInProviders: true),
            "RATE_LIMIT" => new RepairCard(
                code, I18n.Tr("模型请求过于频繁", "Rate limit reached"),
                I18n.Tr("请稍后重试，或切换至其他模型继续对话。", "Retry shortly or switch to another model."),
                TopUp: false, FixInProviders: false),
            _ => new RepairCard(
                code, err.GetNonEmptyString("title") ?? I18n.Tr("模型调用失败", "Model request failed"),
                err.GetNonEmptyString("message") ?? I18n.Tr("请尝试恢复对话或切换模型。", "Try resuming or switching models."),
                TopUp: false, FixInProviders: false)
        };
    }

    public static RoomGoal? GoalOf(DshJsonObject? state, string? roomId)
    {
        if (state is null || string.IsNullOrEmpty(roomId)) return null;
        var room = (state.GetArray("rooms") ?? []).Select(v => v.AsObject).FirstOrDefault(o => o?.GetNonEmptyString("id") == roomId);
        var goal = room?.GetObject("goal");
        if (goal is null) return null;
        var status = goal.GetNonEmptyString("status") ?? "";
        if (status is "done" or "completed" or "cancelled" or "") return null;
        var title = goal.GetNonEmptyString("title") ?? goal.GetNonEmptyString("text");
        if (title is null) return null;

        var stages = new List<GoalStage>();
        var completed = 0;
        foreach (var s in goal.GetArray("stages") ?? [])
        {
            if (stages.Count >= StagesMax) break;
            if (s.AsObject is not { } so) continue;
            var stTitle = so.GetNonEmptyString("title") ?? so.GetNonEmptyString("name");
            if (stTitle is null) continue;
            var stStatus = so.GetNonEmptyString("status") ?? "pending";
            if (stStatus is "done" or "passed" or "completed") completed++;
            stages.Add(new GoalStage(stTitle, stStatus));
        }
        return new RoomGoal(I18n.Clip(title, TitleMax), status, stages, completed);
    }

    /// <summary>检测输入末尾是否正在输入 @ 成员前缀，返回待匹配片段（无则返回 null）。</summary>
    public static string? ExtractMentionQuery(string input)
    {
        if (string.IsNullOrEmpty(input)) return null;
        var atIdx = input.LastIndexOf('@');
        if (atIdx < 0) return null;
        if (atIdx > 0 && !char.IsWhiteSpace(input[atIdx - 1])) return null;
        var query = input[(atIdx + 1)..];
        if (query.Any(char.IsWhiteSpace)) return null;
        return query;
    }

    public static IReadOnlyList<RoomChat.Speaker> FilterMentionCandidates(string query, IReadOnlyList<RoomChat.Speaker> members)
    {
        if (string.IsNullOrEmpty(query)) return members;
        return members.Where(m =>
            (m.Name?.Contains(query, StringComparison.OrdinalIgnoreCase) == true) ||
            (m.BotId?.Contains(query, StringComparison.OrdinalIgnoreCase) == true)).ToList();
    }

    public static string InsertMention(string input, string memberName)
    {
        var atIdx = input.LastIndexOf('@');
        if (atIdx < 0) return input + $"@{memberName} ";
        return input[..atIdx] + $"@{memberName} ";
    }

    public static string FormatQuotedChat(string sourceName, string excerpt) =>
        $"【引用 {sourceName}】\n> {I18n.Clip(excerpt.Replace("\r\n", " ").Replace("\n", " ").Trim(), 200)}\n\n";

    // ---- 端点请求体 ----

    public static string BotStopTaskPayload(string botId, string taskId) =>
        $"{{\"botId\":{JsonString.Of(botId)},\"taskId\":{JsonString.Of(taskId)}}}";

    public static string ComputerAppAnswerPayload(string askId, string decision) =>
        $"{{\"id\":{JsonString.Of(askId)},\"decision\":{JsonString.Of(decision)}}}";

    public static string ComputerStopPayload(string botId) =>
        $"{{\"botId\":{JsonString.Of(botId)}}}";
}
