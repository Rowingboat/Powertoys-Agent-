using System.Text.Json.Serialization;

namespace AgentStatusDock;

[JsonSourceGenerationOptions(
    PropertyNameCaseInsensitive = true,
    AllowTrailingCommas = true,
    ReadCommentHandling = System.Text.Json.JsonCommentHandling.Skip)]
[JsonSerializable(typeof(SnapshotDocument))]
[JsonSerializable(typeof(SelectionDocument))]
internal sealed partial class AgentStatusJsonContext : JsonSerializerContext
{
}
