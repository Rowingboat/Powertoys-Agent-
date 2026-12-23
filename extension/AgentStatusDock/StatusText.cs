using System.Globalization;
using System.Text;

namespace AgentStatusDock;

internal readonly record struct DockPresentation(string Title, string Subtitle, string Glyph);

internal static class StatusText
{
    public static string StateLabel(string? state) => state switch
    {
        "idle" => "空闲",
        "working" => "工作中",
        "needs_user" => "需要操作",
        "error" => "出错",
        _ => "未启动",
    };

    /// <summary>Segoe Fluent Icons glyphs. Text labels always carry the state too.</summary>
    public static string Glyph(string? state) => state switch
    {
        "idle" => "\uE73E",       // CheckMark
        "working" => "\uE895",    // Sync
        "needs_user" => "\uE7BA", // Warning
        "error" => "\uE783",      // Error
        _ => "\uE823",            // Clock / not started
    };

    public static string Clean(string? value, int maxLength = 200)
    {
        if (string.IsNullOrEmpty(value)) return string.Empty;
        var builder = new StringBuilder(Math.Min(value.Length, maxLength + 1));
        var pendingSpace = false;
        foreach (var ch in value)
        {
            if (char.IsControl(ch) || char.IsWhiteSpace(ch))
            {
                pendingSpace = builder.Length > 0;
                continue;
            }
            if (pendingSpace)
            {
                if (builder.Length >= maxLength) break;
                builder.Append(' ');
                pendingSpace = false;
            }
            if (builder.Length >= maxLength) break;
            builder.Append(ch);
        }
        if (builder.Length == 0) return string.Empty;
        if (builder.Length < value.Length && builder.Length >= maxLength)
        {
            if (maxLength > 1) builder.Length = maxLength - 1;
            builder.Append('…');
        }
        return builder.ToString();
    }

    private static string Number(double? value) =>
        value is { } v && double.IsFinite(v) ? Math.Max(0, v).ToString("N0", CultureInfo.InvariantCulture) : "—";

    public static string Compact(double? value)
    {
        if (value is not { } v || !double.IsFinite(v)) return "—";
        v = Math.Max(0, v);
        if (v >= 1_000_000_000) return (v / 1_000_000_000d).ToString("0.##", CultureInfo.InvariantCulture) + "B";
        if (v >= 1_000_000) return (v / 1_000_000d).ToString("0.##", CultureInfo.InvariantCulture) + "M";
        if (v >= 1_000) return (v / 1_000d).ToString("0.##", CultureInfo.InvariantCulture) + "K";
        return v.ToString("N0", CultureInfo.InvariantCulture);
    }

    public static double? Percent(ContextDto? context)
    {
        if (context is null) return null;
        if (context.Percent is { } p && double.IsFinite(p)) return p;
        if (context.UsedTokens is { } used
            && context.LimitTokens is { } limit
            && limit > 0
            && double.IsFinite(used)
            && double.IsFinite(limit))
        {
            return used / limit * 100d;
        }
        return null;
    }

    public static string PercentText(ContextDto? context)
    {
        var percent = Percent(context);
        if (percent is null) return "—";
        return percent.Value.ToString(percent.Value >= 100 ? "0" : "0.0", CultureInfo.InvariantCulture) + "%";
    }

    public static string ContextValue(ContextDto? context)
    {
        if (context is null || (context.UsedTokens is null && context.LimitTokens is null)) return "暂无数据";
        var used = Compact(context.UsedTokens);
        var limit = Compact(context.LimitTokens);
        var prefix = context.Estimated == true ? "约 " : string.Empty;
        return context.LimitTokens is > 0
            ? $"{prefix}{PercentText(context)} · {used} / {limit} tokens"
            : $"{prefix}{used} tokens";
    }

    public static string ContextDetail(ContextDto? context)
    {
        if (context is null) return "适配器尚未提供上下文数据";
        return context.Estimated == true
            ? "占用为适配器估算值，仅供参考"
            : "由适配器上报的上下文占用";
    }

    public static string TokensValue(TokensDto? tokens)
    {
        if (tokens is null) return "暂无数据";
        var total = tokens.TotalTokens;
        if (total is null)
        {
            var known = new double?[]
            {
                tokens.UncachedInputTokens, tokens.CacheReadTokens, tokens.CacheWriteTokens, tokens.OutputTokens,
            };
            if (known.All(value => value is null)) return "暂无数据";
            total = known.Sum(value => value ?? 0);
        }
        return $"{Compact(total)} tokens";
    }

    public static string TokensDetail(TokensDto? tokens)
    {
        if (tokens is null) return "适配器尚未提供 Token 数据";
        var parts = new List<string>();
        if (tokens.UncachedInputTokens is not null) parts.Add($"未缓存输入 {Compact(tokens.UncachedInputTokens)}");
        if (tokens.CacheReadTokens is not null) parts.Add($"缓存读 {Compact(tokens.CacheReadTokens)}");
        if (tokens.CacheWriteTokens is not null) parts.Add($"缓存写 {Compact(tokens.CacheWriteTokens)}");
        if (tokens.OutputTokens is not null) parts.Add($"输出 {Compact(tokens.OutputTokens)}");
        if (tokens.ReasoningTokens is > 0) parts.Add($"推理 {Compact(tokens.ReasoningTokens)}（含于输出）");
        return parts.Count > 0 ? string.Join(" · ", parts) : "暂无分项数据";
    }

    public static string TaskCurrent(TasksDto? tasks)
    {
        if (tasks is null) return "暂无任务清单";
        if (!string.IsNullOrWhiteSpace(tasks.Current)) return Clean(tasks.Current, 180);
        if (tasks.Items.Count > 0 && tasks.Completed >= tasks.Items.Count) return "全部任务已完成";
        return "暂无进行中的任务";
    }

    public static string TaskCounts(TasksDto? tasks)
    {
        if (tasks is null) return "暂无任务清单";
        var total = tasks.Total ?? tasks.Items.Count;
        if (total <= 0) return "暂无任务清单";
        var completed = tasks.Completed ?? tasks.Items.Count(item => item.Status == "completed");
        var inProgress = tasks.InProgress ?? tasks.Items.Count(item => item.Status == "in_progress");
        var percent = total > 0 ? (double)completed / total * 100d : 0;
        return $"{completed}/{total} 已完成 ({percent:0}%) · {inProgress} 项进行中";
    }

    public static string TaskStatusLabel(string? status) => status switch
    {
        "completed" => "已完成",
        "in_progress" => "进行中",
        _ => "待办",
    };

    public static string TaskGlyph(string? status) => status switch
    {
        "completed" => "\uE73E",
        "in_progress" => "\uE895",
        _ => "\uE739",
    };

    /// <summary>Text shown in the single Dock band. Subtitle is optional in compact mode.</summary>
    public static DockPresentation ForDock(AgentProviderView view)
    {
        var name = Clean(view.Name, 40);
        // The Dock gives this band a compact width. Keep the status word intact
        // for the longest built-in name; the detail page still says "Claude Code".
        if (string.Equals(name, "Claude Code", StringComparison.OrdinalIgnoreCase)) name = "Claude";
        else if (name.Length > 14) name = Clean(name, 13);
        var state = view.EffectiveState;
        var label = StateLabel(state);
        var title = $"{name} · {label}";
        var glyph = Glyph(state);
        var snapshot = view.Snapshot;
        if (state == "offline" || snapshot is null)
        {
            return new DockPresentation(title, "点击查看详情", glyph);
        }

        var session = snapshot.Session;
        var subtitle = state switch
        {
            "needs_user" => Clean(snapshot.Attention?.Message, 110) is { Length: > 0 } message
                ? message
                : "需要你确认后继续",
            "error" => Clean(snapshot.Attention?.Message ?? session?.Activity, 110) is { Length: > 0 } message
                ? message
                : "执行失败，点击查看详情",
            "idle" => Clean(session?.Title, 70) is { Length: > 0 } titleText
                ? titleText
                : "已启动，暂无任务",
            _ => BuildWorkingSubtitle(session),
        };
        return new DockPresentation(title, subtitle, glyph);
    }

    private static string BuildWorkingSubtitle(SessionDto? session)
    {
        if (session is null) return "正在处理";
        var parts = new List<string>();
        var title = Clean(session.Title, 48);
        if (title.Length > 0) parts.Add(title);
        if (session.Tasks is { } tasks)
        {
            var total = tasks.Total ?? tasks.Items.Count;
            if (total > 0)
            {
                var completed = tasks.Completed ?? tasks.Items.Count(item => item.Status == "completed");
                parts.Add($"任务 {completed}/{total}");
            }
        }
        if (parts.Count == 0 && Clean(session.Activity, 70) is { Length: > 0 } activity) parts.Add(activity);
        return parts.Count > 0 ? string.Join(" · ", parts) : "正在处理";
    }
}
