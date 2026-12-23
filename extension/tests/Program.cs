using System.Text.Json;
using AgentStatusDock;

var failures = 0;
var passed = 0;
void Check(bool condition, string name)
{
    if (condition) { passed++; return; }
    failures++;
    Console.Error.WriteLine($"FAIL: {name}");
}

var root = Path.Combine(Path.GetTempPath(), "agent-status-dock-csharp-" + Guid.NewGuid().ToString("N"));
Directory.CreateDirectory(Path.Combine(root, "providers"));
try
{
    using var store = new AgentStatusStore(root);
    var initial = store.GetProviders();
    Check(initial.Count == 2, "two built-in providers before any snapshot exists");
    Check(initial[0].Id == "dsh" && initial[0].EffectiveState == "offline", "DSH placeholder is offline");
    Check(initial[1].Id == "claude-code" && initial[1].EffectiveState == "offline", "Claude placeholder is offline");
    Check(store.GetDisplayedView()?.Id == "dsh", "default display is DSH");

    var now = DateTimeOffset.UtcNow;
    var snapshot = new SnapshotDocument
    {
        SchemaVersion = 1,
        Provider = new ProviderDto { Id = "dsh", Name = "DSH" },
        State = "working",
        Liveness = new LivenessDto { Mode = "heartbeat", TtlMs = 8000 },
        HeartbeatAt = now,
        Attention = null,
        Summary = new SummaryDto { SessionCount = 2, WorkingCount = 1, WaitingCount = 0 },
        Session = new SessionDto
        {
            Id = "session-1",
            Title = "Fix the login flow",
            State = "working",
            Model = new ModelDto { Name = "deepseek-test", Provider = "deepseek" },
            Context = new ContextDto { UsedTokens = 64000, LimitTokens = 200000, Percent = 32, Estimated = true },
            Tokens = new TokensDto
            {
                TotalTokens = 1000,
                UncachedInputTokens = 500,
                CacheReadTokens = 100,
                CacheWriteTokens = 50,
                OutputTokens = 350,
            },
            Tasks = new TasksDto
            {
                Completed = 1,
                Total = 3,
                InProgress = 1,
                Current = "Write tests",
                Items =
                [
                    new TaskItemDto { Title = "Investigate", Status = "completed" },
                    new TaskItemDto { Title = "Write tests", Status = "in_progress" },
                    new TaskItemDto { Title = "Ship", Status = "pending" },
                ],
            },
            Activity = "run_code",
        },
    };
    var dshPath = Path.Combine(root, "providers", "dsh.json");
    void WriteDsh()
    {
        File.WriteAllText(dshPath, JsonSerializer.Serialize(snapshot, AgentStatusJsonContext.Default.SnapshotDocument));
        store.RefreshNow();
    }

    WriteDsh();
    var view = store.GetDisplayedView()!;
    Check(view.EffectiveState == "working", "working snapshot is picked up");
    Check(view.Name == "DSH", "display name from snapshot");
    Check(view.Snapshot?.Session?.Title == "Fix the login flow", "conversation title parsed");
    var dock = StatusText.ForDock(view);
    Check(dock.Title == "DSH · 工作中", "Dock title working");
    Check(dock.Subtitle == "Fix the login flow · 任务 1/3", $"Dock subtitle working, got: {dock.Subtitle}");
    Check(dock.Glyph == "\uE895", "working glyph");

    Check(StatusText.ContextValue(view.Snapshot!.Session!.Context) == "约 32.0% · 64K / 200K tokens", "context value formatting");
    Check(StatusText.TokensValue(view.Snapshot.Session.Tokens) == "1K tokens", "token total formatting");
    Check(StatusText.TokensDetail(view.Snapshot.Session.Tokens).Contains("未缓存输入 500"), "token detail formatting");
    Check(StatusText.TaskCurrent(view.Snapshot.Session.Tasks) == "Write tests", "current task");
    Check(StatusText.TaskCounts(view.Snapshot.Session.Tasks) == "1/3 已完成 (33%) · 1 项进行中", "task count formatting");

    snapshot.State = "needs_user";
    snapshot.Attention = new AttentionDto { Kind = "approval", Message = "等待批准：run_code" };
    snapshot.Session.State = "needs_user";
    WriteDsh();
    dock = StatusText.ForDock(store.GetDisplayedView()!);
    Check(dock.Title == "DSH · 需要操作", "Dock title needs_user");
    Check(dock.Subtitle == "等待批准：run_code", "attention message shown in Dock subtitle");
    Check(StatusText.Glyph("needs_user") == "\uE7BA", "warning glyph");

    snapshot.State = "working";
    snapshot.Attention = null;
    snapshot.Session.State = "working";
    snapshot.HeartbeatAt = DateTimeOffset.UtcNow.AddSeconds(-12);
    WriteDsh();
    Check(store.GetDisplayedView()!.EffectiveState == "offline", "stale heartbeat is offline");
    Check(StatusText.ForDock(store.GetDisplayedView()!).Title == "DSH · 未启动", "Dock shows 未启动 after expiry");
    snapshot.HeartbeatAt = DateTimeOffset.UtcNow;
    WriteDsh();
    Check(store.GetDisplayedView()!.EffectiveState == "working", "fresh heartbeat recovers");

    var changeCount = 0;
    store.Changed += () => changeCount++;
    snapshot.HeartbeatAt = DateTimeOffset.UtcNow.AddMilliseconds(100);
    WriteDsh();
    Check(changeCount == 0, "heartbeat-only change does not raise UI refresh");
    snapshot.Session.Title = "Renamed conversation";
    snapshot.HeartbeatAt = DateTimeOffset.UtcNow.AddMilliseconds(200);
    WriteDsh();
    Check(changeCount == 1, "content change raises one UI refresh");

    Check(!store.SelectProvider("not a valid id"), "invalid provider id rejected");
    Check(!store.SelectProvider("unknown-tool"), "unknown provider rejected");
    Check(store.SelectProvider("claude-code"), "built-in provider selectable");
    Check(store.SelectedId == "claude-code", "selection in memory");
    var selectionJson = File.ReadAllText(Path.Combine(root, "selection.json"));
    Check(selectionJson.Contains("claude-code"), "selection persisted");
    Check(store.GetDisplayedView()?.Id == "claude-code", "display follows selection");
    Check(StatusText.ForDock(store.GetDisplayedView()!).Title == "Claude · 未启动", "selected missing provider shows 未启动 with a Dock-fitting name");

    var custom = JsonSerializer.Deserialize(JsonSerializer.Serialize(snapshot, AgentStatusJsonContext.Default.SnapshotDocument), AgentStatusJsonContext.Default.SnapshotDocument)!;
    custom.Provider = new ProviderDto { Id = "future-tool", Name = "Future Tool" };
    custom.State = "idle";
    custom.Liveness = new LivenessDto { Mode = "session" };
    custom.Attention = null;
    custom.Session!.State = "idle";
    custom.Session.Tasks = null;
    File.WriteAllText(Path.Combine(root, "providers", "future-tool.json"), JsonSerializer.Serialize(custom, AgentStatusJsonContext.Default.SnapshotDocument));
    store.RefreshNow();
    Check(store.GetProviders().Count == 3, "new provider appears without rebuilding extension");
    Check(store.GetProviders().Any(v => v.Id == "future-tool" && v.Name == "Future Tool" && v.EffectiveState == "idle"), "new provider is listed with its snapshot state");
    Check(store.SelectProvider("future-tool") && store.GetDisplayedView()?.Id == "future-tool", "new provider can be selected");
    Check(StatusText.ForDock(store.GetDisplayedView()!).Title == "Future Tool · 空闲", "new provider Dock title");

    // Session liveness mode does not expire regardless of how old the timestamp is.
    custom.HeartbeatAt = DateTimeOffset.UtcNow.AddDays(-2);
    File.WriteAllText(Path.Combine(root, "providers", "future-tool.json"), JsonSerializer.Serialize(custom, AgentStatusJsonContext.Default.SnapshotDocument));
    store.RefreshNow();
    Check(store.GetDisplayedView()!.EffectiveState == "idle", "session-mode snapshot does not expire");
}
finally
{
    try { Directory.Delete(root, recursive: true); } catch { }
}

Console.WriteLine($"{passed} checks passed, {failures} failed");
return failures == 0 ? 0 : 1;
