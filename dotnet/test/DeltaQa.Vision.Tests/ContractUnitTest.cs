using System.Text.Json.Nodes;
using Xunit;
using YamlDotNet.RepresentationModel;

namespace DeltaQa.Vision.Tests;

/// <summary>
/// What the .NET SDK shares with every SDK and with the server, read where it is written once: the vectors of the
/// SHA-256 (contract/sha256-vectors.json), the contract of the gate (contract/openapi/v1.yaml), the capture script (capture/).
/// </summary>
public sealed class ContractUnitTest
{
    internal static readonly string Repository = Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, "../../../../../.."));
    private static readonly string Vectors = Path.Combine(Repository, "contract/sha256-vectors.json");
    private static readonly string Contract = Path.Combine(Repository, "contract/openapi/v1.yaml");
    private static readonly string CaptureFile = Path.Combine(Repository, "capture/delta-qa-capture.js");

    private static YamlMappingNode Yaml()
    {
        var stream = new YamlStream();
        stream.Load(new StringReader(File.ReadAllText(Contract)));
        return (YamlMappingNode)stream.Documents[0].RootNode;
    }

    private static YamlMappingNode At(YamlMappingNode node, params string[] keys) =>
        keys.Aggregate(node, (at, key) => (YamlMappingNode)at.Children[new YamlScalarNode(key)]);

    [Fact]
    public void TheSha256IsTheServers()
    {
        JsonArray vectors = JsonNode.Parse(File.ReadAllText(Vectors))!["vectors"]!.AsArray();
        Assert.NotEmpty(vectors);
        foreach (JsonNode? vector in vectors)
        {
            Assert.Equal(vector!["sha256"]!.GetValue<string>(), Relay.Sha256Hex(Convert.FromBase64String(vector["base64"]!.GetValue<string>())));
        }
    }

    [Theory]
    [InlineData("post", "/launches")]
    [InlineData("get", "/launches/{launchId}")]
    [InlineData("post", "/launches/{launchId}/checks")]
    [InlineData("post", "/launches/{launchId}/close")]
    [InlineData("post", "/resources/missing")]
    [InlineData("put", "/resources/{sha256}")]
    public void TheRoutesAreTheContracts(string method, string route) =>
        Assert.True(At(Yaml(), "paths", route).Children.ContainsKey(new YamlScalarNode(method)), $"{method} {route}");

    [Theory]
    [InlineData("OpenLaunchRequest", "appName testKey testName commit tag branch baseBranch saveNewTests environment")]
    [InlineData("Environment", "browser width height language timezone colorScheme")]
    [InlineData("CheckRequest", "name url title html engineStyles resources zones")]
    [InlineData("CitedResource", "url method requestBodyHash status contentType sha256")]
    [InlineData("DeclareResourcesRequest", "sha256")]
    public void TheFieldsAreTheSchemas(string schema, string fields)
    {
        YamlMappingNode read = At(Yaml(), "components", "schemas", schema);
        string[] sent = fields.Split(' ');
        Assert.Equal(sent.Order(), At(read, "properties").Children.Keys.Select(key => ((YamlScalarNode)key).Value!).Order());
        if (read.Children.TryGetValue(new YamlScalarNode("required"), out YamlNode? required))
        {
            Assert.All(((YamlSequenceNode)required).Children, name => Assert.Contains(((YamlScalarNode)name).Value, sent));
        }
    }

    [Fact]
    public void TheAssemblyCarriesTheCaptureScript()
    {
        Assert.True(File.Exists(CaptureFile), "the capture script of the repository");
        Assert.Equal(File.ReadAllText(CaptureFile), Relay.CaptureScript);
    }

    [Fact]
    public void TheRefererIsTheBrowsersDefaultPolicy()
    {
        Assert.Equal("https://shop.example/cart?id=1", Relay.RefererOf("https://shop.example/cart?id=1#top", "https://shop.example/a.png"));
        Assert.Equal("https://shop.example/", Relay.RefererOf("https://shop.example/cart", "https://cdn.example/a.png"));
        Assert.Null(Relay.RefererOf("https://shop.example/cart", "http://cdn.example/a.png"));
        Assert.Null(Relay.RefererOf("about:blank", "https://cdn.example/a.png"));
    }

    private sealed class Cookies : ICdpSession
    {
        public Task<JsonNode> SendAsync(string method, JsonObject parameters)
        {
            Assert.Equal("Network.getCookies", method);
            Assert.Equal("""{"urls":["https://shop.example/a/b.png"]}""", parameters.ToJsonString());
            return Task.FromResult(JsonNode.Parse("""
                {"cookies":[{"name":"z","value":"1","path":"/"},{"name":"b","value":"2","path":"/a"},
                            {"name":"a","value":"3","path":"/"},{"name":"","value":"bare","path":"/"}]}
                """)!);
        }
    }

    [Fact]
    public async Task TheCookiesAreSentTheLongestPathFirstThenByName() =>
        Assert.Equal("b=2; bare; a=3; z=1", await Relay.CookieHeaderAsync(new Cookies(), "https://shop.example/a/b.png"));

    [Fact]
    public void TheGateNamesAMissingKeyAndNeverShowsOne()
    {
        var missing = Assert.Throws<DeltaQaConfigurationException>(() => VisionGate.FromEnvironment(new Dictionary<string, string>()));
        Assert.Contains("DELTAQA_API_KEY", missing.Message);
        var gate = VisionGate.FromEnvironment(new Dictionary<string, string> { ["DELTAQA_API_KEY"] = "dqa_secret", ["DELTAQA_SERVER_URL"] = "http://127.0.0.1:9" });
        Assert.DoesNotContain("dqa_secret", gate.ToString());
        DeltaQaApiException refusal = gate.Refusal("POST", "/api/vision/v1/launches", 401, """{"code":"UNAUTHORIZED","message":"bad key dqa_secret"}""", null);
        Assert.Equal("UNAUTHORIZED", refusal.Code);
        Assert.DoesNotContain("dqa_secret", refusal.Message);
        Assert.Contains("[API key]", refusal.Message);
    }
}
