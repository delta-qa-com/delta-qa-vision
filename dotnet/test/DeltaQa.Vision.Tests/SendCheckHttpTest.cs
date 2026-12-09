using System.Collections.Concurrent;
using System.Text;
using System.Text.Json.Nodes;
using Xunit;

namespace DeltaQa.Vision.Tests;

/// <summary>
/// What a Vision test asks of Delta-QA, played on a fake page against a local Delta-QA: opening asks nothing, and each check
/// is sent alone (POST /checks) with every field of the test, of its environment and of its page.
/// </summary>
public sealed class SendCheckHttpTest
{
    private readonly ConcurrentQueue<(string Method, string Path, byte[] Body)> _received = new();

    private static readonly VisionSettings Settings = new("cart", "Cart", "c0ffee", "feature/cart")
    {
        App = "shop",
        Tag = "v1.2.0",
        BaseBranch = "main",
    };

    [Fact]
    public async Task OpeningATestSendsNothing()
    {
        using LocalServer gate = new(AnswerAsDeltaQa);

        await VisionRun.OpenAsync(new LeaksUnitTest.FakePage(), Settings, Env(gate));

        Assert.Empty(_received);
    }

    [Fact]
    public async Task ACheckIsSentAloneWithEveryFieldOfItsTestItsEnvironmentAndItsPage()
    {
        using LocalServer gate = new(AnswerAsDeltaQa);
        VisionRun run = await VisionRun.OpenAsync(new LeaksUnitTest.FakePage(), Settings, Env(gate));

        VisionCheck check = await run.CheckAsync("Cart", null);

        (string method, string path, byte[] body) = Assert.Single(_received);
        Assert.Equal(("POST", "/api/vision/v1/checks"), (method, path));
        JsonNode sent = JsonNode.Parse(body)!;
        Assert.Equal(
            ["appName", "baseBranch", "branch", "commit", "engineStyles", "environment", "html", "name", "resources", "tag", "testKey", "testName", "title", "url"],
            sent.AsObject().Select(field => field.Key).Order(StringComparer.Ordinal));
        Assert.Equal("""{"appName":"shop","testKey":"cart","testName":"Cart","commit":"c0ffee","branch":"feature/cart","tag":"v1.2.0","baseBranch":"main"}""",
                     new JsonObject(new[] { "appName", "testKey", "testName", "commit", "branch", "tag", "baseBranch" }
                                        .Select(key => KeyValuePair.Create(key, (JsonNode?)sent[key]!.DeepClone()))).ToJsonString());
        Assert.Equal("""{"browser":"CHROMIUM","width":1280,"height":720,"language":"en-US","timezone":"Europe/Paris","colorScheme":"LIGHT"}""",
                     sent["environment"]!.ToJsonString());
        Assert.Equal("Cart", sent["name"]!.GetValue<string>());
        Assert.Equal("https://shop.example/", sent["url"]!.GetValue<string>());
        Assert.Equal("<html>top</html>", sent["html"]!.GetValue<string>());
        SentCheck one = Assert.Single(check.Sizes);
        Assert.Equal((new Size(1280, 720), "k1", true, "https://app.delta-qa.example/comparisons/k1"), (one.Size, one.CheckId, one.IsNew, one.ComparisonUrl));
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    public async Task ACheckWithoutANameIsRefusedBeforeAnythingIsSent(string? name)
    {
        using LocalServer gate = new(AnswerAsDeltaQa);
        VisionRun run = await VisionRun.OpenAsync(new LeaksUnitTest.FakePage(), Settings, Env(gate));

        var refused = await Assert.ThrowsAsync<ArgumentException>(() => run.CheckAsync(name!, null));

        Assert.Contains("needs its name", refused.Message);
        Assert.Empty(_received);
    }

    [Fact]
    public async Task ANameSentAgainInTheTestIsSentASecondTimeWithoutAnError()
    {
        using LocalServer gate = new(AnswerAsDeltaQa);
        VisionRun run = await VisionRun.OpenAsync(new LeaksUnitTest.FakePage(), Settings, Env(gate));

        await run.CheckAsync("Cart", null);
        VisionCheck again = await run.CheckAsync("Cart", null);

        Assert.Equal("Cart", again.Name);
        Assert.Equal(["Cart", "Cart"], _received.Where(r => r.Path == "/api/vision/v1/checks").Select(r => JsonNode.Parse(r.Body)!["name"]!.GetValue<string>()));
    }

    [Fact]
    public async Task ARefusalOfTheCheckIsThrownWithItsCodeAndTicket()
    {
        using LocalServer gate = new((method, path, body) =>
            (402, "application/json", Encoding.UTF8.GetBytes("""{"code":"PLAN_LIMIT_REACHED","message":"limit","params":{"max":5},"ticket":"t-1"}""")));
        VisionRun run = await VisionRun.OpenAsync(new LeaksUnitTest.FakePage(), Settings, Env(gate));

        var refused = await Assert.ThrowsAsync<DeltaQaApiException>(() => run.CheckAsync("Cart", null));

        Assert.Equal((402, "PLAN_LIMIT_REACHED", "t-1"), (refused.Status, refused.Code, refused.Ticket));
    }

    private static Dictionary<string, string> Env(LocalServer gate) => new() { ["DELTAQA_API_KEY"] = "dqa_test", ["DELTAQA_SERVER_URL"] = gate.Origin };

    /// <summary>A local Delta-QA: it receives the check and answers it new.</summary>
    private (int, string, byte[]) AnswerAsDeltaQa(string method, string path, byte[] body)
    {
        _received.Enqueue((method, path, body));
        return (201, "application/json", Encoding.UTF8.GetBytes("""{"checkId":"k1","isNew":true,"comparisonUrl":"https://app.delta-qa.example/comparisons/k1"}"""));
    }
}
