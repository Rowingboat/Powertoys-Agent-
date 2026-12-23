using System.Globalization;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace AgentStatusDock;

internal static partial class AgentStatusRules
{
    public static readonly string[] States = ["offline", "idle", "working", "needs_user", "error"];

    [GeneratedRegex("^[a-z0-9][a-z0-9-]{0,63}$", RegexOptions.CultureInvariant)]
    private static partial Regex ProviderIdPattern();

    public static bool IsValidProviderId(string? id) =>
        !string.IsNullOrEmpty(id) && ProviderIdPattern().IsMatch(id);

    public static bool IsKnownState(string? state) =>
        state is not null && Array.IndexOf(States, state) >= 0;

    /// <summary>
    /// Mirrors core/protocol.mjs#effectiveState: a heartbeat snapshot whose TTL
    /// (+ 2s grace) has elapsed is displayed as offline.
    /// </summary>
    public static string EffectiveState(SnapshotDocument? snapshot, DateTimeOffset now)
    {
        if (snapshot is null) return "offline";
        var state = snapshot.State;
        if (!IsKnownState(state)) return "offline";
        if (state == "offline") return "offline";
        if (string.Equals(snapshot.Liveness?.Mode, "heartbeat", StringComparison.Ordinal))
        {
            var ttl = snapshot.Liveness?.TtlMs ?? 0;
            if (!double.IsFinite(ttl) || ttl <= 0 || snapshot.HeartbeatAt == default) return "offline";
            try
            {
                if (now > snapshot.HeartbeatAt.AddMilliseconds(ttl + 2000)) return "offline";
            }
            catch (ArgumentOutOfRangeException)
            {
                return "offline";
            }
        }
        return state;
    }
}

/// <summary>
/// Reads the shared %LOCALAPPDATA%\AgentStatusDock snapshots. The UI never
/// talks to an agent directly; any provider that writes the JSON protocol
/// appears in the picker automatically.
/// </summary>
internal sealed class AgentStatusStore : IDisposable
{
    private static readonly (string Id, string Name)[] BuiltinProviders =
    [
        ("dsh", "DSH"),
        ("claude-code", "Claude Code"),
    ];

    private readonly string _root;
    private readonly string _providersDir;
    private readonly string _selectionPath;
    private readonly object _gate = new();
    private readonly Timer _timer;
    private Dictionary<string, SnapshotDocument> _snapshots = new(StringComparer.OrdinalIgnoreCase);
    private string _selectedId = "dsh";
    private string _signature = string.Empty;
    private bool _disposed;
    private int _polling;

    public event Action? Changed;

    public string RootPath => _root;

    public AgentStatusStore()
        : this(ResolveRoot())
    {
    }

    internal AgentStatusStore(string root)
    {
        _root = root;
        _providersDir = Path.Combine(_root, "providers");
        _selectionPath = Path.Combine(_root, "selection.json");
        PollOnce();
        _timer = new Timer(OnTimer, null, 700, 750);
    }

    public static string ResolveRoot()
    {
        var explicitRoot = Environment.GetEnvironmentVariable("AGENT_STATUS_DOCK_HOME");
        if (!string.IsNullOrWhiteSpace(explicitRoot)) return Path.GetFullPath(explicitRoot);
        var local = Environment.GetEnvironmentVariable("LOCALAPPDATA");
        if (string.IsNullOrWhiteSpace(local))
        {
            local = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), "AppData", "Local");
        }
        return Path.Combine(local, "AgentStatusDock");
    }

    public string SelectedId
    {
        get { lock (_gate) return _selectedId; }
    }

    public IReadOnlyList<AgentProviderView> GetProviders()
    {
        lock (_gate)
        {
            return BuildViewsLocked(DateTimeOffset.UtcNow);
        }
    }

    internal void RefreshNow() => PollOnce();

    public AgentProviderView? GetDisplayedView()
    {
        lock (_gate)
        {
            var views = BuildViewsLocked(DateTimeOffset.UtcNow);
            return views.FirstOrDefault(view => string.Equals(view.Id, _selectedId, StringComparison.OrdinalIgnoreCase))
                ?? views.FirstOrDefault();
        }
    }

    /// <summary>Persist the Dock's selected provider. Only known providers can be selected.</summary>
    public bool SelectProvider(string id)
    {
        if (!AgentStatusRules.IsValidProviderId(id)) return false;
        var changed = false;
        lock (_gate)
        {
            if (_disposed) return false;
            var views = BuildViewsLocked(DateTimeOffset.UtcNow);
            if (!views.Any(view => string.Equals(view.Id, id, StringComparison.OrdinalIgnoreCase))) return false;
            var document = new SelectionDocument
            {
                SchemaVersion = 1,
                SelectedProviderId = id,
                UpdatedAt = DateTimeOffset.UtcNow.ToString("O", CultureInfo.InvariantCulture),
            };
            try
            {
                Directory.CreateDirectory(_root);
                var tmp = _selectionPath + "." + Guid.NewGuid().ToString("N") + ".tmp";
                File.WriteAllText(tmp, JsonSerializer.Serialize(document, AgentStatusJsonContext.Default.SelectionDocument), new UTF8Encoding(false));
                File.Move(tmp, _selectionPath, overwrite: true);
                _selectedId = id;
                _signature = BuildSignature(views, id);
                changed = true;
            }
            catch
            {
                return false;
            }
        }
        if (changed) RaiseChanged();
        return changed;
    }

    public void Dispose()
    {
        lock (_gate)
        {
            if (_disposed) return;
            _disposed = true;
        }
        _timer.Dispose();
    }

    private void ReadSelectionLocked()
    {
        try
        {
            if (!File.Exists(_selectionPath)) return;
            var document = JsonSerializer.Deserialize(
                File.ReadAllText(_selectionPath),
                AgentStatusJsonContext.Default.SelectionDocument);
            if (document is not null
                && document.SchemaVersion == 1
                && AgentStatusRules.IsValidProviderId(document.SelectedProviderId))
            {
                _selectedId = document.SelectedProviderId;
            }
        }
        catch
        {
            // Keep the previously selected provider if a partial write is seen.
        }
    }

    private void ReadSnapshotsLocked()
    {
        var previous = _snapshots;
        var next = new Dictionary<string, SnapshotDocument>(StringComparer.OrdinalIgnoreCase);
        try
        {
            if (Directory.Exists(_providersDir))
            {
                foreach (var file in Directory.EnumerateFiles(_providersDir, "*.json"))
                {
                    var fileId = Path.GetFileNameWithoutExtension(file);
                    if (!AgentStatusRules.IsValidProviderId(fileId)) continue;
                    try
                    {
                        var snapshot = JsonSerializer.Deserialize(
                            File.ReadAllText(file),
                            AgentStatusJsonContext.Default.SnapshotDocument);
                        if (snapshot is null
                            || snapshot.SchemaVersion != 1
                            || snapshot.Provider is null
                            || !string.Equals(snapshot.Provider.Id, fileId, StringComparison.Ordinal)
                            || string.IsNullOrWhiteSpace(snapshot.Provider.Name)
                            || !AgentStatusRules.IsKnownState(snapshot.State))
                        {
                            throw new InvalidDataException($"Invalid snapshot: {file}");
                        }
                        next[fileId] = snapshot;
                    }
                    catch
                    {
                        // Keep the last good value while the file is partially written
                        // or temporarily unreadable. A stale heartbeat still expires.
                        if (previous.TryGetValue(fileId, out var oldValue)) next[fileId] = oldValue;
                    }
                }
            }
        }
        catch
        {
            return;
        }
        _snapshots = next;
    }

    private List<AgentProviderView> BuildViewsLocked(DateTimeOffset now)
    {
        var views = new List<AgentProviderView>();
        var builtinIds = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var (id, fallbackName) in BuiltinProviders)
        {
            builtinIds.Add(id);
            _snapshots.TryGetValue(id, out var snapshot);
            var name = snapshot?.Provider?.Name;
            views.Add(new AgentProviderView
            {
                Id = id,
                Name = string.IsNullOrWhiteSpace(name) ? fallbackName : StatusText.Clean(name, 60),
                Snapshot = snapshot,
                EffectiveState = AgentStatusRules.EffectiveState(snapshot, now),
                IsBuiltin = true,
            });
        }

        foreach (var snapshot in _snapshots.Values
            .Where(snapshot => snapshot.Provider is not null && !builtinIds.Contains(snapshot.Provider.Id))
            .OrderBy(snapshot => snapshot.Provider!.Name, StringComparer.OrdinalIgnoreCase))
        {
            views.Add(new AgentProviderView
            {
                Id = snapshot.Provider!.Id,
                Name = StatusText.Clean(snapshot.Provider.Name, 60),
                Snapshot = snapshot,
                EffectiveState = AgentStatusRules.EffectiveState(snapshot, now),
                IsBuiltin = false,
            });
        }
        return views;
    }

    private void PollOnce()
    {
        var changed = false;
        lock (_gate)
        {
            if (_disposed) return;
            ReadSelectionLocked();
            ReadSnapshotsLocked();
            var views = BuildViewsLocked(DateTimeOffset.UtcNow);
            var displayed = views.FirstOrDefault(view => string.Equals(view.Id, _selectedId, StringComparison.OrdinalIgnoreCase))
                ?? views.FirstOrDefault();
            var signature = BuildSignature(views, displayed?.Id ?? _selectedId);
            if (!string.Equals(signature, _signature, StringComparison.Ordinal))
            {
                _signature = signature;
                changed = true;
            }
        }
        if (changed) RaiseChanged();
    }

    private void OnTimer(object? state)
    {
        if (Interlocked.Exchange(ref _polling, 1) == 1) return;
        try
        {
            PollOnce();
        }
        catch
        {
            // Polling errors must never take down the extension UI.
        }
        finally
        {
            Volatile.Write(ref _polling, 0);
        }
    }

    private void RaiseChanged()
    {
        var handler = Changed;
        if (handler is null) return;
        try
        {
            handler();
        }
        catch
        {
            // A misbehaving listener must not stop status polling.
        }
    }

    private static void AppendText(StringBuilder builder, string? value)
    {
        builder.Append(value?.Length ?? -1).Append(':').Append(value).Append('|');
    }

    /// <summary>Signature of visible content only; heartbeatAt alone does not cause UI churn.</summary>
    private static string BuildSignature(IEnumerable<AgentProviderView> views, string displayedId)
    {
        var builder = new StringBuilder();
        AppendText(builder, displayedId);
        foreach (var view in views)
        {
            AppendText(builder, view.Id);
            AppendText(builder, view.Name);
            AppendText(builder, view.EffectiveState);
            var snapshot = view.Snapshot;
            AppendText(builder, snapshot?.Attention?.Kind);
            AppendText(builder, snapshot?.Attention?.Message);
            var session = snapshot?.Session;
            if (session is not null)
            {
                AppendText(builder, session.Id);
                AppendText(builder, session.Title);
                AppendText(builder, session.State);
                AppendText(builder, session.Model?.Name);
                AppendText(builder, session.Model?.Provider);
                AppendText(builder, session.Context?.UsedTokens?.ToString(CultureInfo.InvariantCulture));
                AppendText(builder, session.Context?.LimitTokens?.ToString(CultureInfo.InvariantCulture));
                AppendText(builder, session.Context?.Percent?.ToString(CultureInfo.InvariantCulture));
                AppendText(builder, session.Context?.Estimated?.ToString());
                AppendText(builder, session.Tokens?.TotalTokens?.ToString(CultureInfo.InvariantCulture));
                AppendText(builder, session.Tokens?.UncachedInputTokens?.ToString(CultureInfo.InvariantCulture));
                AppendText(builder, session.Tokens?.CacheReadTokens?.ToString(CultureInfo.InvariantCulture));
                AppendText(builder, session.Tokens?.CacheWriteTokens?.ToString(CultureInfo.InvariantCulture));
                AppendText(builder, session.Tokens?.OutputTokens?.ToString(CultureInfo.InvariantCulture));
                AppendText(builder, session.Tokens?.ReasoningTokens?.ToString(CultureInfo.InvariantCulture));
                AppendText(builder, session.Activity);
                AppendText(builder, session.Tasks?.Completed?.ToString(CultureInfo.InvariantCulture));
                AppendText(builder, session.Tasks?.Total?.ToString(CultureInfo.InvariantCulture));
                AppendText(builder, session.Tasks?.InProgress?.ToString(CultureInfo.InvariantCulture));
                AppendText(builder, session.Tasks?.Current);
                if (session.Tasks?.Items is { } items)
                {
                    builder.Append(items.Count).Append('|');
                    foreach (var item in items)
                    {
                        AppendText(builder, item.Title);
                        AppendText(builder, item.Status);
                    }
                }
            }
        }
        return builder.ToString();
    }
}
