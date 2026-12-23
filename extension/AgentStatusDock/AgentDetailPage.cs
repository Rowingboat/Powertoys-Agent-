using System.Globalization;
using Microsoft.CommandPalette.Extensions;
using Microsoft.CommandPalette.Extensions.Toolkit;

namespace AgentStatusDock;

/// <summary>
/// Opened by clicking the Dock band. Shows the selected provider's details and
/// lets the user switch which provider the Dock displays.
/// </summary>
internal sealed class AgentDetailPage : ListPage
{
    private readonly AgentStatusStore _store;

    public AgentDetailPage(AgentStatusStore store)
    {
        _store = store;
        Id = "com.agentstatusdock.details";
        Name = "查看详情";
        Title = "Agent 状态";
        PlaceholderText = "Agent 状态详情";
        Icon = new IconInfo(StatusText.Glyph("idle"));
        _store.Changed += Refresh;
    }

    private void Refresh()
    {
        try
        {
            RaiseItemsChanged();
        }
        catch
        {
            // The page may already be torn down during extension reload.
        }
    }

    public override IListItem[] GetItems()
    {
        var views = _store.GetProviders();
        AgentProviderView? current = null;
        foreach (var view in views)
        {
            if (string.Equals(view.Id, _store.SelectedId, StringComparison.OrdinalIgnoreCase))
            {
                current = view;
                break;
            }
        }
        current ??= views[0];
        if (current is null) return [];

        var items = new List<IListItem>();
        var state = current.EffectiveState;
        var snapshot = current.Snapshot;
        var session = snapshot?.Session;

        items.Add(new ListItem
        {
            Title = $"{current.Name} · {StatusText.StateLabel(state)}",
            Subtitle = state == "offline"
                ? "当前在 Dock 中显示"
                : (StatusText.Clean(snapshot?.Attention?.Message, 110) is { Length: > 0 } why
                    ? why
                    : StatusText.Clean(session?.Title, 110)),
            Icon = new IconInfo(StatusText.Glyph(state)),
        });

        if (state == "offline" || snapshot is null)
        {
            items.Add(new Separator("状态"));
            items.Add(new ListItem
            {
                Title = "未启动",
                Subtitle = snapshot is null
                    ? "尚未检测到状态快照。启动该工具后会自动出现。"
                    : "适配器报告工具未运行，或心跳已超时。",
                Icon = new IconInfo(StatusText.Glyph("offline")),
            });
        }
        else
        {
            items.Add(new Separator("详情"));
            if (!string.IsNullOrWhiteSpace(snapshot.Attention?.Message))
            {
                items.Add(DetailRow("需要你处理", StatusText.Clean(snapshot.Attention.Message, 240), "\uE7BA"));
            }
            if (session is not null)
            {
                items.Add(DetailRow(
                    "对话",
                    string.IsNullOrWhiteSpace(session.Title) ? "（未命名对话）" : StatusText.Clean(session.Title, 240),
                    "\uE8BD",
                    string.IsNullOrWhiteSpace(session.Id) ? null : $"会话 ID：{StatusText.Clean(session.Id, 90)}"));

                var modelName = StatusText.Clean(session.Model?.Name, 160);
                var modelProvider = StatusText.Clean(session.Model?.Provider, 80);
                items.Add(DetailRow(
                    "模型",
                    modelName.Length > 0 ? modelName : "暂无数据",
                    "\uE99A",
                    modelName.Length > 0 && modelProvider.Length > 0 ? $"提供方：{modelProvider}" : null));

                items.Add(DetailRow(
                    "上下文用量",
                    StatusText.ContextValue(session.Context),
                    "\uE9D2",
                    StatusText.ContextDetail(session.Context)));

                items.Add(DetailRow(
                    "Token 消耗",
                    StatusText.TokensValue(session.Tokens),
                    "\uE8C7",
                    StatusText.TokensDetail(session.Tokens)));

                items.Add(DetailRow(
                    "当前任务",
                    StatusText.TaskCurrent(session.Tasks),
                    "\uE9D5",
                    StatusText.TaskCounts(session.Tasks)));

                var activity = StatusText.Clean(session.Activity, 200);
                if (activity.Length > 0 && !string.Equals(activity, StatusText.Clean(snapshot.Attention?.Message, 200), StringComparison.Ordinal))
                {
                    items.Add(DetailRow("当前活动", activity, "\uE895"));
                }
            }
            else
            {
                items.Add(new ListItem
                {
                    Title = "已启动，当前没有活动会话",
                    Subtitle = "有新任务时会自动更新。",
                    Icon = new IconInfo(StatusText.Glyph("idle")),
                });
            }

            if (session?.Tasks?.Items is { Count: > 0 } taskItems)
            {
                items.Add(new Separator("任务清单"));
                var shown = 0;
                foreach (var task in taskItems)
                {
                    if (shown >= 25) break;
                    var title = StatusText.Clean(task.Title, 200);
                    if (title.Length == 0) continue;
                    items.Add(new ListItem
                    {
                        Title = title,
                        Subtitle = StatusText.TaskStatusLabel(task.Status),
                        Icon = new IconInfo(StatusText.TaskGlyph(task.Status)),
                    });
                    shown += 1;
                }
                if (taskItems.Count > shown)
                {
                    items.Add(new ListItem
                    {
                        Title = $"还有 {taskItems.Count - shown} 项任务",
                        Subtitle = "任务清单过长，仅显示前 25 项",
                        Icon = new IconInfo("\uE712"),
                    });
                }
            }
        }

        var summary = snapshot?.Summary;
        if (state != "offline" && summary is { SessionCount: > 1 })
        {
            items.Add(new Separator("其他会话"));
            items.Add(new ListItem
            {
                Title = $"共 {summary.SessionCount} 个活跃会话",
                Subtitle = $"{summary.WorkingCount ?? 0} 个工作中 · {summary.WaitingCount ?? 0} 个等待用户",
                Icon = new IconInfo("\uE716"),
            });
        }

        items.Add(new Separator("切换 Agent 工具"));
        foreach (var view in views)
        {
            var provider = view;
            var isSelected = string.Equals(provider.Id, current.Id, StringComparison.OrdinalIgnoreCase);
            var command = new AnonymousCommand(() => _store.SelectProvider(provider.Id))
            {
                Result = CommandResult.KeepOpen(),
            };
            items.Add(new ListItem(command)
            {
                Title = $"{provider.Name} · {StatusText.StateLabel(provider.EffectiveState)}",
                Subtitle = isSelected ? "当前显示在 Dock 中" : "点击切换到该工具",
                Icon = new IconInfo(isSelected ? "\uE73E" : StatusText.Glyph(provider.EffectiveState)),
            });
        }

        items.Add(new Separator("数据位置"));
        items.Add(new ListItem
        {
            Title = "状态快照目录",
            Subtitle = _store.RootPath,
            Icon = new IconInfo("\uE8B7"),
        });

        return [.. items];
    }

    private static ListItem DetailRow(string title, string value, string glyph, string? secondary = null)
    {
        var subtitle = string.IsNullOrWhiteSpace(secondary) ? value : $"{value} · {secondary}";
        return new ListItem
        {
            Title = title,
            Subtitle = StatusText.Clean(subtitle, 260),
            Icon = new IconInfo(glyph),
        };
    }
}
