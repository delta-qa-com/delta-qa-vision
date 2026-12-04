using System.Collections.Concurrent;
using System.Diagnostics;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Text.Json.Nodes;
using Microsoft.Playwright;
using OpenQA.Selenium;
using OpenQA.Selenium.Chrome;
using Xunit;

namespace DeltaQa.Vision.Tests;

/// <summary>A local HTTP server, one answer per path: enough for a page, its files and a local Delta-QA.</summary>
internal sealed class LocalServer : IDisposable
{
    private readonly TcpListener _listener = new(IPAddress.Loopback, 0);
    private readonly Func<string, string, byte[], (int Status, string Type, byte[] Body)> _answer;

    internal LocalServer(Func<string, string, byte[], (int, string, byte[])> answer)
    {
        _answer = answer;
        _listener.Start();
        _ = Task.Run(AcceptAll);
    }

    internal int Port => ((IPEndPoint)_listener.LocalEndpoint).Port;

    internal string Origin => $"http://127.0.0.1:{Port}";

    private async Task AcceptAll()
    {
        while (true)
        {
            TcpClient client;
            try
            {
                client = await _listener.AcceptTcpClientAsync();
            }
            catch (ObjectDisposedException)
            {
                return; // the server is stopped
            }
            catch (SocketException)
            {
                return; // the server is stopped
            }
            _ = Task.Run(() => Serve(client));
        }
    }

    private void Serve(TcpClient client)
    {
        using (client)
        {
            NetworkStream stream = client.GetStream();
            var head = new StringBuilder();
            while (!head.ToString().EndsWith("\r\n\r\n", StringComparison.Ordinal))
            {
                int read = stream.ReadByte();
                if (read < 0)
                {
                    return;
                }
                head.Append((char)read);
            }
            string[] lines = head.ToString().Split("\r\n");
            string[] request = lines[0].Split(' ');
            int length = lines.Skip(1).Where(line => line.StartsWith("content-length:", StringComparison.OrdinalIgnoreCase))
                              .Select(line => int.Parse(line.Split(':', 2)[1].Trim())).FirstOrDefault();
            byte[] body = new byte[length];
            stream.ReadExactly(body);
            (int status, string type, byte[] answer) = _answer(request[0], request[1], body);
            stream.Write(Encoding.ASCII.GetBytes($"HTTP/1.1 {status} OK\r\nContent-Type: {type}\r\nCache-Control: no-store\r\nContent-Length: {answer.Length}\r\n"
                                                 + "Connection: close\r\n\r\n"));
            stream.Write(answer);
        }
    }

    internal static LocalServer Files(IDictionary<string, (string Type, byte[] Body)> routes) =>
        new((_, path, _) => routes.TryGetValue(path.Split('?', 2)[0], out var file) ? (200, file.Type, file.Body) : (404, "text/plain", []));

    public void Dispose() => _listener.Stop();
}

/// <summary>The shop of the test, served once, and the Chrome that opens it.</summary>
public sealed class Shop : IDisposable
{
    private static readonly byte[] Png = Convert.FromBase64String("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==");
    private readonly LocalServer _cdn;
    private readonly LocalServer _shop;
    private ChromeDriver? _driver;

    public Shop()
    {
        var cdnRoutes = new ConcurrentDictionary<string, (string, byte[])>();
        _cdn = LocalServer.Files(cdnRoutes);
        cdnRoutes["/theme.css"] = ("text/css", Encoding.UTF8.GetBytes("@import \"more.css\"; .t { background: url(t.png) }"));
        cdnRoutes["/more.css"] = ("text/css", Encoding.UTF8.GetBytes(".m { color: red }"));
        cdnRoutes["/t.png"] = ("image/png", PngOf("t"));
        cdnRoutes["/w.png"] = ("image/png", PngOf("w"));
        cdnRoutes["/widget"] = ("text/html", Encoding.UTF8.GetBytes("<!doctype html><html><body><img src=\"/w.png\"><b>widget</b></body></html>"));
        string cdn = _cdn.Origin;
        _shop = LocalServer.Files(new Dictionary<string, (string, byte[])>
        {
            ["/shop"] = ("text/html", Encoding.UTF8.GetBytes(
                "<!doctype html><html><head><title>Shop</title><link rel=\"stylesheet\" href=\"/main.css\"><link rel=\"stylesheet\" href=\""
                + $"{cdn}/theme.css\"></head>\n      <body><img id=\"logo\" src=\"/logo.png\"><input id=\"name\" value=\"\"><p id=\"price\">42 €</p>"
                + $"<time id=\"now\">12:00</time>\n      <iframe src=\"{cdn}/widget\" width=\"100\" height=\"40\"></iframe></body></html>")),
            ["/main.css"] = ("text/css", Encoding.UTF8.GetBytes(".a { background: url(/bg.png) }")),
            ["/logo.png"] = ("image/png", PngOf("logo")),
            ["/bg.png"] = ("image/png", PngOf("bg")),
        });
    }

    internal string Url => $"{_shop.Origin}/shop";

    internal ChromeDriver Driver => _driver ??= new ChromeDriver(Options());

    private static ChromeOptions Options()
    {
        var options = new ChromeOptions();
        options.AddArguments("--headless=new", "--window-size=1280,720", "--force-device-scale-factor=1");
        return options;
    }

    private static byte[] PngOf(string name) => [.. Png, .. Encoding.UTF8.GetBytes(name)];

    public void Dispose()
    {
        _driver?.Quit();
        _shop.Dispose();
        _cdn.Dispose();
    }
}

/// <summary>
/// The same page, in the same Google Chrome, taken by the .NET SDK — on Selenium, then on Playwright — and by the
/// JavaScript SDK on Playwright: the same HTML, the same resources with the same SHA-256, the same zone — the proof, across
/// languages and frameworks, that every SDK sends the same files. The JavaScript side is played by test/conformance/take-with-playwright.mjs of the JavaScript SDK, on its
/// build (dist/). It opens Chrome: it plays only where Chrome and that build are.
/// </summary>
public sealed class SameFilesAsJavaScriptBrowserTest(Shop shop) : IClassFixture<Shop>
{
    private static readonly string JsSdk = Path.Combine(ContractUnitTest.Repository, "js");
    private static readonly bool Plays = Directory.Exists("/Applications/Google Chrome.app") && File.Exists(Path.Combine(JsSdk, "dist/esm/core/launch.js"));
    private readonly ConcurrentQueue<(string Method, string Path, byte[] Body)> _received = new();

    [Fact]
    public void ACheckOnSeleniumSendsWhatTheJavaScriptSdkSendsOnPlaywright()
    {
        Assert.SkipUnless(Plays, "needs Google Chrome and the build of the JavaScript SDK (npm run build)");
        using LocalServer gate = new(AnswerAsDeltaQa);
        shop.Driver.Navigate().GoToUrl(shop.Url);
        shop.Driver.ExecuteScript("document.getElementById('name').value = 'Ada'");

        VisionTest vision = Vision.Open(shop.Driver, new VisionSettings("shop", "Shop", "c0ffee", "main"), Env(gate));
        vision.Check("Shop", new CheckSettings { Ignore = ["#now"] });
        VisionResults results = vision.Close();

        Assert.Equal(["NEW"], results.Launches.Select(launch => launch.Result));
        Assert.DoesNotContain("cd_frame_id_", SentTheSameAsJavaScript());
    }

    [Fact]
    public async Task ACheckOnPlaywrightSendsWhatTheJavaScriptSdkSendsOnPlaywright()
    {
        Assert.SkipUnless(Plays, "needs Google Chrome and the build of the JavaScript SDK (npm run build)");
        using LocalServer gate = new(AnswerAsDeltaQa);
        using IPlaywright playwright = await Microsoft.Playwright.Playwright.CreateAsync();
        await using IBrowser browser = await playwright.Chromium.LaunchAsync(new BrowserTypeLaunchOptions { Channel = "chrome" });
        IBrowserContext context = await browser.NewContextAsync(new BrowserNewContextOptions { ViewportSize = new ViewportSize { Width = 1280, Height = 720 } });
        IPage page = await context.NewPageAsync();
        await page.GotoAsync(shop.Url, new PageGotoOptions { WaitUntil = WaitUntilState.Load });
        await page.EvaluateAsync("value => { document.getElementById('name').value = value; }", "Ada");

        PlaywrightVisionTest vision = await PlaywrightVision.OpenAsync(page, new VisionSettings("shop", "Shop", "c0ffee", "main"), Env(gate));
        await vision.CheckAsync("Shop", new CheckSettings { Ignore = ["#now"] });
        VisionResults results = await vision.CloseAsync();

        Assert.Equal(["NEW"], results.Launches.Select(launch => launch.Result));
        Assert.Equal(new Size(1280, 720), results.Launches[0].Size);
        SentTheSameAsJavaScript();
    }

    [Fact]
    public async Task AZoneOnPlaywrightIsASelectorALocatorOrAnElementHandleEachDesignatingTheSameElement()
    {
        Assert.SkipUnless(Plays, "needs Google Chrome and the build of the JavaScript SDK (npm run build)");
        using IPlaywright playwright = await Microsoft.Playwright.Playwright.CreateAsync();
        await using IBrowser browser = await playwright.Chromium.LaunchAsync(new BrowserTypeLaunchOptions { Channel = "chrome" });
        IPage page = await browser.NewPageAsync(new BrowserNewPageOptions { ViewportSize = new ViewportSize { Width = 1280, Height = 720 } });
        await page.GotoAsync(shop.Url, new PageGotoOptions { WaitUntil = WaitUntilState.Load });
        var driver = new PlaywrightPageDriver(page);
        PageFunction sets = Relay.Capture("selectorSets");
        IElementHandle now = (await page.QuerySelectorAsync("#now"))!;

        JsonArray bySelector = (await driver.ZoneSelectorSetsAsync("#now", "ignore", sets)).Sets;
        JsonArray byLocator = (await driver.ZoneSelectorSetsAsync(page.Locator("#now"), "ignore", sets)).Sets;
        JsonArray byHandle = (await driver.ZoneSelectorSetsAsync(now, "ignore", sets)).Sets;

        Assert.Single(bySelector);
        Assert.True(JsonNode.DeepEquals(bySelector, byLocator), $"{bySelector.ToJsonString()} ≠ {byLocator.ToJsonString()}");
        Assert.True(JsonNode.DeepEquals(bySelector, byHandle), $"{bySelector.ToJsonString()} ≠ {byHandle.ToJsonString()}");
        Assert.Empty((await driver.ZoneSelectorSetsAsync("#absent", "ignore", sets)).Sets);
        IPage other = await browser.NewPageAsync();
        var refused = await Assert.ThrowsAsync<ArgumentException>(() => driver.ZoneSelectorSetsAsync(other.Locator("#now"), "ignore", sets));
        Assert.Contains("another page", refused.Message);
        await Assert.ThrowsAsync<ArgumentException>(() => driver.ZoneSelectorSetsAsync(42, "ignore", sets));
        await now.DisposeAsync();
    }

    /// <summary>Asserts that the check sent is the JavaScript SDK's, at the size of the launch, and gives its HTML.</summary>
    private string SentTheSameAsJavaScript()
    {
        JsonNode opened = Only("POST", "/api/vision/v1/launches")["environment"]!;
        JsonNode check = Only("POST", "/api/vision/v1/launches/l1/checks");
        JsonNode reference = TakenByJavaScript(opened["width"]!.GetValue<int>(), opened["height"]!.GetValue<int>());
        string html = check["html"]!.GetValue<string>();
        Assert.Equal(reference["html"]!.GetValue<string>(), html);
        Assert.Equal(Identified(reference["resources"]!), Identified(check["resources"]!));
        // The same zone, compared as JSON: the order of an object's keys says nothing.
        Assert.True(JsonNode.DeepEquals(reference["zones"], check["zones"]), $"{reference["zones"]?.ToJsonString()} ≠ {check["zones"]?.ToJsonString()}");
        Assert.Contains("Ada", html);
        Assert.Contains("widget", html);
        Assert.Equal(7, check["resources"]!.AsArray().Count);
        return html;
    }

    [Fact]
    public void ACheckFromAFrameIsRefusedNamingHowToComeBack()
    {
        Assert.SkipUnless(Plays, "needs Google Chrome and the build of the JavaScript SDK (npm run build)");
        using LocalServer gate = new(AnswerAsDeltaQa);
        shop.Driver.Navigate().GoToUrl(shop.Url);
        shop.Driver.SwitchTo().Frame(0);
        try
        {
            var refused = Assert.Throws<InvalidOperationException>(() => Vision.Open(shop.Driver, new VisionSettings("frame", "Frame", "c0ffee", "main"), Env(gate)));
            Assert.Contains("check from the top document", refused.Message);
        }
        finally
        {
            shop.Driver.SwitchTo().DefaultContent();
        }
    }

    private static Dictionary<string, string> Env(LocalServer gate) => new() { ["DELTAQA_API_KEY"] = "dqa_test", ["DELTAQA_SERVER_URL"] = gate.Origin };

    /// <summary>What the JavaScript SDK sends of the page, at this size.</summary>
    private JsonNode TakenByJavaScript(int width, int height)
    {
        var start = new ProcessStartInfo("node") { RedirectStandardOutput = true };
        foreach (string argument in new[] { Path.Combine(JsSdk, "test/conformance/take-with-playwright.mjs"), shop.Url, $"{width}", $"{height}", "Ada", "#now" })
        {
            start.ArgumentList.Add(argument);
        }
        using Process node = Process.Start(start)!;
        string output = node.StandardOutput.ReadToEnd();
        Assert.True(node.WaitForExit(TimeSpan.FromMinutes(2)));
        Assert.Equal(0, node.ExitCode);
        return JsonNode.Parse(output)!;
    }

    /// <summary>Each resource by what identifies the file sent: its address, its status, its type, its hash.</summary>
    private static List<string> Identified(JsonNode resources) =>
        resources.AsArray().Select(r => $"{r!["url"]} {r["status"]} {r["contentType"]} {r["sha256"]}").Order(StringComparer.Ordinal).ToList();

    private JsonNode Only(string method, string path)
    {
        var matching = _received.Where(r => r.Method == method && r.Path == path).ToList();
        Assert.Single(matching);
        return JsonNode.Parse(matching[0].Body)!;
    }

    /// <summary>A local Delta-QA: it opens launch l1, lacks every resource, takes the check, and decides NEW.</summary>
    private (int, string, byte[]) AnswerAsDeltaQa(string method, string path, byte[] body)
    {
        _received.Enqueue((method, path, body));
        string answer;
        int status = 200;
        if (method == "POST" && path.EndsWith("/launches", StringComparison.Ordinal))
        {
            (status, answer) = (201, """{"launchId":"l1","isNew":true}""");
        }
        else if (path.EndsWith("/resources/missing", StringComparison.Ordinal))
        {
            answer = new JsonObject { ["sha256"] = JsonNode.Parse(body)!["sha256"]!.DeepClone() }.ToJsonString();
        }
        else if (method == "PUT")
        {
            (status, answer) = (201, "");
        }
        else if (path.EndsWith("/checks", StringComparison.Ordinal))
        {
            (status, answer) = (201, """{"step":1}""");
        }
        else if (path.EndsWith("/close", StringComparison.Ordinal))
        {
            answer = "";
        }
        else
        {
            answer = """{"launchId":"l1","result":"NEW","isNew":true,"comparisonUrl":"https://app.delta-qa.example/comparisons/l1"}""";
        }
        return (status, "application/json", Encoding.UTF8.GetBytes(answer));
    }
}
