using System.Collections.Generic;
using System.Text.Json.Serialization;

namespace AgentStatusDock;

internal sealed class SnapshotDocument
{
    [JsonPropertyName("schemaVersion")]
    public int SchemaVersion { get; set; }

    [JsonPropertyName("provider")]
    public ProviderDto? Provider { get; set; }

    [JsonPropertyName("state")]
    public string State { get; set; } = "offline";

    [JsonPropertyName("liveness")]
    public LivenessDto? Liveness { get; set; }

    [JsonPropertyName("heartbeatAt")]
    public DateTimeOffset HeartbeatAt { get; set; }

    [JsonPropertyName("updatedAt")]
    public DateTimeOffset? UpdatedAt { get; set; }

    [JsonPropertyName("attention")]
    public AttentionDto? Attention { get; set; }

    [JsonPropertyName("summary")]
    public SummaryDto? Summary { get; set; }

    [JsonPropertyName("session")]
    public SessionDto? Session { get; set; }
}

internal sealed class ProviderDto
{
    [JsonPropertyName("id")]
    public string Id { get; set; } = string.Empty;

    [JsonPropertyName("name")]
    public string Name { get; set; } = string.Empty;
}

internal sealed class LivenessDto
{
    [JsonPropertyName("mode")]
    public string Mode { get; set; } = string.Empty;

    [JsonPropertyName("ttlMs")]
    public double? TtlMs { get; set; }
}

internal sealed class AttentionDto
{
    [JsonPropertyName("kind")]
    public string Kind { get; set; } = "other";

    [JsonPropertyName("message")]
    public string? Message { get; set; }

    [JsonPropertyName("since")]
    public DateTimeOffset? Since { get; set; }
}

internal sealed class SummaryDto
{
    [JsonPropertyName("sessionCount")]
    public int? SessionCount { get; set; }

    [JsonPropertyName("workingCount")]
    public int? WorkingCount { get; set; }

    [JsonPropertyName("waitingCount")]
    public int? WaitingCount { get; set; }
}

internal sealed class SessionDto
{
    [JsonPropertyName("id")]
    public string Id { get; set; } = string.Empty;

    [JsonPropertyName("title")]
    public string Title { get; set; } = string.Empty;

    [JsonPropertyName("state")]
    public string State { get; set; } = "idle";

    [JsonPropertyName("model")]
    public ModelDto? Model { get; set; }

    [JsonPropertyName("context")]
    public ContextDto? Context { get; set; }

    [JsonPropertyName("tokens")]
    public TokensDto? Tokens { get; set; }

    [JsonPropertyName("tasks")]
    public TasksDto? Tasks { get; set; }

    [JsonPropertyName("activity")]
    public string? Activity { get; set; }
}

internal sealed class ModelDto
{
    [JsonPropertyName("name")]
    public string Name { get; set; } = string.Empty;

    [JsonPropertyName("provider")]
    public string? Provider { get; set; }
}

internal sealed class ContextDto
{
    [JsonPropertyName("usedTokens")]
    public double? UsedTokens { get; set; }

    [JsonPropertyName("limitTokens")]
    public double? LimitTokens { get; set; }

    [JsonPropertyName("percent")]
    public double? Percent { get; set; }

    [JsonPropertyName("estimated")]
    public bool? Estimated { get; set; }
}

internal sealed class TokensDto
{
    [JsonPropertyName("totalTokens")]
    public double? TotalTokens { get; set; }

    [JsonPropertyName("uncachedInputTokens")]
    public double? UncachedInputTokens { get; set; }

    [JsonPropertyName("cacheReadTokens")]
    public double? CacheReadTokens { get; set; }

    [JsonPropertyName("cacheWriteTokens")]
    public double? CacheWriteTokens { get; set; }

    [JsonPropertyName("outputTokens")]
    public double? OutputTokens { get; set; }

    [JsonPropertyName("reasoningTokens")]
    public double? ReasoningTokens { get; set; }
}

internal sealed class TasksDto
{
    [JsonPropertyName("completed")]
    public int? Completed { get; set; }

    [JsonPropertyName("total")]
    public int? Total { get; set; }

    [JsonPropertyName("inProgress")]
    public int? InProgress { get; set; }

    [JsonPropertyName("current")]
    public string? Current { get; set; }

    [JsonPropertyName("items")]
    public List<TaskItemDto> Items { get; set; } = [];
}

internal sealed class TaskItemDto
{
    [JsonPropertyName("title")]
    public string Title { get; set; } = string.Empty;

    [JsonPropertyName("status")]
    public string Status { get; set; } = "pending";
}

internal sealed class SelectionDocument
{
    [JsonPropertyName("schemaVersion")]
    public int SchemaVersion { get; set; } = 1;

    [JsonPropertyName("selectedProviderId")]
    public string SelectedProviderId { get; set; } = "dsh";

    [JsonPropertyName("updatedAt")]
    public string UpdatedAt { get; set; } = string.Empty;
}

internal sealed class AgentProviderView
{
    public string Id { get; init; } = string.Empty;

    public string Name { get; init; } = string.Empty;

    public SnapshotDocument? Snapshot { get; init; }

    public string EffectiveState { get; init; } = "offline";

    public bool IsBuiltin { get; init; }
}
