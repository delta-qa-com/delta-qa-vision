using System.Text.Json;
using System.Text.Json.Nodes;

namespace DeltaQa.Vision;

/// <summary>JSON as the frameworks take and give it: plain dictionaries, lists, texts, numbers and booleans.</summary>
internal static class PlainJson
{
    /// <summary>JSON, as a framework sends it as an argument: dictionaries, lists, texts, numbers, booleans.</summary>
    internal static object? ToPlain(JsonNode? node) => node switch
    {
        null => null,
        JsonObject map => map.ToDictionary(entry => entry.Key, entry => ToPlain(entry.Value)),
        JsonArray list => list.Select(ToPlain).ToList(),
        JsonValue value when value.TryGetValue(out bool flag) => flag,
        JsonValue value when value.TryGetValue(out string? text) => text,
        // A number built in .NET keeps its own type (int for a size): read as a whole number.
        JsonValue value when value.TryGetValue(out int whole) => (long)whole,
        JsonValue value when value.TryGetValue(out long whole) => whole,
        JsonValue value when value.TryGetValue(out double number) => number,
        _ => throw new InvalidOperationException($"No argument of the page for {node.ToJsonString()}"),
    };

    /// <summary>A value a framework gave as a JsonElement, as JSON: null for JavaScript's null and undefined.</summary>
    internal static JsonNode? FromElement(JsonElement? element) =>
        element is null || element.Value.ValueKind is JsonValueKind.Undefined or JsonValueKind.Null ? null : JsonNode.Parse(element.Value.GetRawText());
}
