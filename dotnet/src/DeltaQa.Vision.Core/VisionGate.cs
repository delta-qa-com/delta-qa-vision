using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;

namespace DeltaQa.Vision;

/// <summary>
/// The Vision gate of one Delta-QA server: one method per route of openapi/v1.yaml the SDK calls — the gate of every
/// Vision SDK. The key leaves only in the Authorization header, taken out of every text an error shows.
/// </summary>
internal sealed partial class VisionGate
{
    internal const string ApiPath = "/api/vision/v1";
    internal const string ApiKeyVariable = "DELTAQA_API_KEY";
    internal const string ServerUrlVariable = "DELTAQA_SERVER_URL";
    internal const string SaasServerUrl = "https://api.delta-qa.com";
    private const string KeyShownAs = "[API key]";
    private static readonly HttpClient Http = new() { Timeout = Timeout.InfiniteTimeSpan };

    [GeneratedRegex("^[\\x21-\\x7e]+$")]
    private static partial Regex HeaderSafe();

    private readonly string _apiKey;

    internal string ServerUrl { get; }

    internal VisionGate(string serverUrl, string apiKey)
    {
        ServerUrl = serverUrl;
        _apiKey = apiKey;
    }

    public override string ToString() => $"VisionGate({ServerUrl})";

    internal static VisionGate FromEnvironment(IReadOnlyDictionary<string, string> env) => new(ServerUrlOf(env), ApiKeyOf(env));

    internal static string ApiKeyOf(IReadOnlyDictionary<string, string> env)
    {
        const string variable = ApiKeyVariable;
        if (!env.TryGetValue(variable, out string? key))
        {
            throw new DeltaQaConfigurationException($"No Delta-QA API key: set {variable} to an API key of your workspace — Settings → Workspace → API keys in Delta-QA", variable);
        }
        if (key.Length == 0)
        {
            throw new DeltaQaConfigurationException($"{variable} is set but empty: give it an API key of your workspace", variable);
        }
        if (!HeaderSafe().IsMatch(key))
        {
            throw new DeltaQaConfigurationException($"{variable} holds a character an HTTP header cannot carry (a space, a line break…): give it the key alone",
                                                    variable);
        }
        return key;
    }

    internal static string ServerUrlOf(IReadOnlyDictionary<string, string> env)
    {
        if (!env.TryGetValue(ServerUrlVariable, out string? value))
        {
            return SaasServerUrl;
        }
        if (!Uri.TryCreate(value, UriKind.Absolute, out Uri? parsed) || (parsed.Scheme != "http" && parsed.Scheme != "https") || parsed.Host.Length == 0)
        {
            throw new DeltaQaConfigurationException($"{ServerUrlVariable} is not an http(s) address: \"{value}\" — give the root of the Delta-QA server, "
                                                    + $"e.g. {SaasServerUrl}", ServerUrlVariable);
        }
        return value.TrimEnd('/');
    }

    internal async Task<JsonNode> OpenLaunchAsync(JsonObject request) => Json(await CallAsync(HttpMethod.Post, "/launches", JsonContent(request), null, TimeSpan.FromMinutes(5)));

    internal async Task<List<string>> DeclareResourcesAsync(IEnumerable<string> sha256)
    {
        var body = new JsonObject { ["sha256"] = new JsonArray(sha256.Select(hash => (JsonNode?)JsonValue.Create(hash)).ToArray()) };
        JsonNode read = Json(await CallAsync(HttpMethod.Post, "/resources/missing", JsonContent(body), null, TimeSpan.FromMinutes(5)));
        return read["sha256"]!.AsArray().Select(hash => hash!.GetValue<string>()).ToList();
    }

    internal async Task SendResourceAsync(string sha256, string contentType, byte[] data, string url)
    {
        var content = new ByteArrayContent(data);
        content.Headers.ContentType = MediaTypeHeaderValue.Parse(contentType);
        await CallAsync(HttpMethod.Put, $"/resources/{Uri.EscapeDataString(sha256)}", content, $"the resource {url}", TimeSpan.FromMinutes(5));
    }

    internal async Task<JsonNode> AddCheckAsync(string launchId, JsonObject request) =>
        Json(await CallAsync(HttpMethod.Post, $"/launches/{Uri.EscapeDataString(launchId)}/checks", JsonContent(request), null, TimeSpan.FromMinutes(5)));

    internal async Task CloseLaunchAsync(string launchId) =>
        await CallAsync(HttpMethod.Post, $"/launches/{Uri.EscapeDataString(launchId)}/close", null, null, TimeSpan.FromMinutes(5));

    internal async Task<JsonNode> ReadLaunchAsync(string launchId, TimeSpan timeout) =>
        Json(await CallAsync(HttpMethod.Get, $"/launches/{Uri.EscapeDataString(launchId)}", null, null, timeout));

    private static StringContent JsonContent(JsonNode body) => new(body.ToJsonString(), Encoding.UTF8, "application/json");

    private async Task<(string Method, string Path, int Status, string Text)> CallAsync(HttpMethod method, string path, HttpContent? content, string? subject, TimeSpan timeout)
    {
        var uri = new Uri($"{ServerUrl}{ApiPath}{path}");
        using var request = new HttpRequestMessage(method, uri) { Content = content };
        request.Headers.Accept.Add(new MediaTypeWithQualityHeaderValue("application/json"));
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", _apiKey);
        int status;
        string text;
        try
        {
            using var cancel = new CancellationTokenSource(timeout);
            using HttpResponseMessage response = await Http.SendAsync(request, cancel.Token);
            status = (int)response.StatusCode;
            using var reader = new StreamReader(await response.Content.ReadAsStreamAsync(cancel.Token), Encoding.UTF8);
            text = await reader.ReadToEndAsync(cancel.Token);
        }
        catch (Exception e) when (e is HttpRequestException or TaskCanceledException or IOException)
        {
            throw new DeltaQaUnreachableException(Shown($"Delta-QA unreachable: {method} {uri} — {e.Message}"), e);
        }
        if (status < 200 || status >= 300)
        {
            throw Refusal(method.Method, uri.AbsolutePath, status, text, subject);
        }
        return (method.Method, uri.AbsolutePath, status, text);
    }

    private JsonNode Json((string Method, string Path, int Status, string Text) call)
    {
        try
        {
            return JsonNode.Parse(call.Text) ?? throw new JsonException("null");
        }
        catch (JsonException)
        {
            // The parsing error quotes the body, which may echo the key: the message shows the body, the key taken out — never its cause.
            throw new DeltaQaApiException(Shown($"Delta-QA answered {call.Method} {call.Path} with HTTP {call.Status} and a body that is not JSON — {call.Text}"),
                                          call.Status);
        }
    }

    internal DeltaQaApiException Refusal(string method, string path, int status, string text, string? subject)
    {
        string about = subject is null ? "" : $" ({subject})";
        string prefix = $"Delta-QA refused {method} {path}{about}: HTTP {status}";
        JsonObject? body;
        try
        {
            body = JsonNode.Parse(text) as JsonObject;
        }
        catch (JsonException)
        {
            body = null;
        }
        if (body?["code"] is not JsonValue codeValue || !codeValue.TryGetValue(out string? code))
        {
            return new DeltaQaApiException(Shown($"{prefix} — {text}"), status);
        }
        string details = body["params"] is JsonObject parameters && parameters.Count > 0 ? $" {parameters.ToJsonString()}" : "";
        string meaning = body["message"] is JsonValue message ? $" — {message.GetValue<string>()}" : "";
        string? ticket = body["ticket"] is JsonValue ticketValue ? ticketValue.GetValue<string>() : null;
        return new DeltaQaApiException(Shown($"{prefix} {code}{meaning}{details}" + (ticket is null ? "" : $" (ticket {ticket})")), status, code, ticket);
    }

    private string Shown(string text) => text.Replace(_apiKey, KeyShownAs, StringComparison.Ordinal);
}
