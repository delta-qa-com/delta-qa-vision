using System.Diagnostics;
using System.Text.Json.Nodes;
using Microsoft.Playwright;
using OpenQA.Selenium.Chrome;
using Xunit;

namespace DeltaQa.Vision.Tests;

/// <summary>
/// What each adapter leaves in the page, in Google Chrome: the resize listener taken off, its wait bounded; on Playwright,
/// the session of Chromium's protocol detached and the frame tags released.
/// </summary>
public sealed class AdaptersBrowserTest
{
    private static readonly bool Plays = Directory.Exists("/Applications/Google Chrome.app");

    /// <summary>Counts the resize listeners taken off the page.</summary>
    private const string CountRemovals = "window.__removed = 0; const remove = window.removeEventListener.bind(window);"
                                         + " window.removeEventListener = (type, listener, options) => { if (type === 'resize') window.__removed++; return remove(type, listener, options); };";

    /// <summary>A page that never hears its resize: its listeners of resize are dropped.</summary>
    private const string DeafToResize = " const add = window.addEventListener.bind(window);"
                                        + " window.addEventListener = (type, listener, options) => { if (type !== 'resize') add(type, listener, options); };";

    private const string LeftInPage = "[window.__removed, typeof window.__deltaQaResized]";

    [Fact]
    public Task AResizeTakesItsListenerOffThePage()
    {
        Assert.SkipUnless(Plays, "needs Google Chrome");
        return OnSelenium(async (driver, chrome) =>
        {
            chrome.ExecuteScript(CountRemovals);
            await driver.ResizeAsync(new Size(800, 600));
            Assert.Equal(new Size(800, 600), await driver.ViewportAsync());
            Assert.Equal([1L, "undefined"], SeleniumPageDriver.ToJson(chrome.ExecuteScript("return " + LeftInPage))!.AsArray().Select(Plain));
        });
    }

    [Fact]
    public Task APageThatNeverHearsItsResizeFailsWithinTenSecondsNamingTheSizeItsListenerTakenOff()
    {
        Assert.SkipUnless(Plays, "needs Google Chrome");
        return OnSelenium(async (driver, chrome) =>
        {
            chrome.ExecuteScript(CountRemovals + DeafToResize);
            var clock = Stopwatch.StartNew();
            var failed = await Assert.ThrowsAsync<InvalidOperationException>(() => driver.ResizeAsync(new Size(900, 500)));
            Assert.True(clock.Elapsed < TimeSpan.FromSeconds(15), $"{clock.Elapsed}");
            Assert.Contains("900x500", failed.Message);
            Assert.Contains("10 s", failed.Message);
            Assert.Equal([1L, "undefined"], SeleniumPageDriver.ToJson(chrome.ExecuteScript("return " + LeftInPage))!.AsArray().Select(Plain));
        });
    }

    [Fact]
    public Task OnPlaywrightAResizeTakesItsListenerOffThePage()
    {
        Assert.SkipUnless(Plays, "needs Google Chrome");
        return OnPlaywright(async (driver, page) =>
        {
            await page.EvaluateAsync($"() => {{ {CountRemovals} }}");
            await driver.ResizeAsync(new Size(800, 600));
            Assert.Equal(new Size(800, 600), await driver.ViewportAsync());
            Assert.Equal(new Size(800, 600), await page.EvaluateAsync<Size>("() => ({ Width: window.innerWidth, Height: window.innerHeight })"));
            Assert.Equal([1L, "undefined"], (await LeftInPlaywright(page)).Select(Plain));
        });
    }

    [Fact]
    public Task OnPlaywrightAPageThatNeverHearsItsResizeFailsWithinTenSecondsNamingTheSizeItsListenerTakenOff()
    {
        Assert.SkipUnless(Plays, "needs Google Chrome");
        return OnPlaywright(async (driver, page) =>
        {
            await page.EvaluateAsync($"() => {{ {CountRemovals + DeafToResize} }}");
            var clock = Stopwatch.StartNew();
            var failed = await Assert.ThrowsAsync<InvalidOperationException>(() => driver.ResizeAsync(new Size(900, 500)));
            Assert.InRange(clock.Elapsed, TimeSpan.FromSeconds(9), TimeSpan.FromSeconds(15));
            Assert.Contains("900x500", failed.Message);
            Assert.Contains("10 s", failed.Message);
            Assert.IsType<TimeoutException>(failed.InnerException);
            Assert.Equal([1L, "undefined"], (await LeftInPlaywright(page)).Select(Plain));
        });
    }

    [Fact]
    public Task OnPlaywrightASessionOfChromiumsProtocolIsDetachedOnceDisposed()
    {
        Assert.SkipUnless(Plays, "needs Google Chrome");
        return OnPlaywright(async (driver, _) =>
        {
            var expression = new JsonObject { ["expression"] = "1 + 1", ["returnByValue"] = true };
            ICdpSession session = await driver.OpenCdpAsync();
            JsonNode answer = await session.SendAsync("Runtime.evaluate", expression);
            Assert.Equal(2, answer["result"]!["value"]!.GetValue<int>());
            Assert.DoesNotContain("$id", answer.ToJsonString());

            await session.DisposeAsync();

            await Assert.ThrowsAnyAsync<PlaywrightException>(() => session.SendAsync("Runtime.evaluate", expression));
        });
    }

    [Fact]
    public Task OnPlaywrightAPageTakenReleasesEveryFrameTagItHeld()
    {
        Assert.SkipUnless(Plays, "needs Google Chrome");
        return OnPlaywright(async (driver, page) =>
        {
            await page.SetContentAsync("<p>top</p><iframe srcdoc=\"<p>one</p>\"></iframe><iframe srcdoc=\"<p>two</p>\"></iframe>");
            var holding = new HoldingDriver(driver);

            Relay.PageSnapshot taken = await Relay.TakeSnapshotAsync(holding);

            Assert.Contains("one", taken.Html);
            Assert.Contains("two", taken.Html);
            Assert.Equal(2, holding.Hosts.Count);
            foreach (IElementHandle host in holding.Hosts)
            {
                // A handle released answers nothing more, while a handle of the same tag taken now still does.
                await Assert.ThrowsAnyAsync<PlaywrightException>(() => host.EvaluateAsync<string>("element => element.localName"));
            }
            IElementHandle live = (await page.QuerySelectorAsync("iframe"))!;
            Assert.Equal("iframe", await live.EvaluateAsync<string>("element => element.localName"));
            await live.DisposeAsync();
            // The temporary mark of each frame tag, read where the capture script writes it.
            Assert.Equal(0, await page.EvaluateAsync<int>("() => document.querySelectorAll('[data-deltaqa-inline-tmp]').length"));
        });
    }

    private static object? Plain(JsonNode? node) =>
        node!.GetValueKind() == System.Text.Json.JsonValueKind.Number ? node.GetValue<long>() : node.GetValue<string>();

    private static async Task<JsonArray> LeftInPlaywright(IPage page) =>
        JsonNode.Parse(await page.EvaluateAsync<string>($"() => JSON.stringify({LeftInPage})"))!.AsArray();

    private static async Task OnSelenium(Func<SeleniumPageDriver, ChromeDriver, Task> test)
    {
        var options = new ChromeOptions();
        options.AddArguments("--headless=new", "--window-size=1280,720", "--force-device-scale-factor=1");
        var chrome = new ChromeDriver(options);
        try
        {
            chrome.Navigate().GoToUrl("data:text/html,<p>page</p>");
            await test(new SeleniumPageDriver(chrome), chrome);
        }
        finally
        {
            chrome.Quit();
        }
    }

    /// <summary>Plays test on a page of Google Chrome, driven by Playwright, at 1280×720.</summary>
    internal static async Task OnPlaywright(Func<PlaywrightPageDriver, IPage, Task> test)
    {
        using IPlaywright playwright = await Microsoft.Playwright.Playwright.CreateAsync();
        await using IBrowser browser = await playwright.Chromium.LaunchAsync(new BrowserTypeLaunchOptions { Channel = "chrome" });
        IBrowserContext context = await browser.NewContextAsync(new BrowserNewContextOptions { ViewportSize = new ViewportSize { Width = 1280, Height = 720 } });
        IPage page = await context.NewPageAsync();
        await page.SetContentAsync("<p>page</p>");
        await test(new PlaywrightPageDriver(page), page);
    }

    /// <summary>The Playwright adapter, the frame tags it handed out kept to be looked at after.</summary>
    private sealed class HoldingDriver(PlaywrightPageDriver driver) : IPageDriver
    {
        internal List<IElementHandle> Hosts { get; } = [];

        public Task<(bool Chromium, string Name)> BrowserAsync() => driver.BrowserAsync();

        public Task<string> UrlAsync() => driver.UrlAsync();

        public Task<string> TitleAsync() => driver.TitleAsync();

        public Task<List<PageDocument>> DocumentsAsync() => driver.DocumentsAsync();

        public Task<JsonNode?> EvaluateAsync(PageDocument document, PageFunction function, JsonArray args) => driver.EvaluateAsync(document, function, args);

        public async Task<object> HostOfAsync(PageDocument document)
        {
            object host = await driver.HostOfAsync(document);
            Hosts.Add((IElementHandle)host);
            return host;
        }

        public Task<JsonNode?> EvaluateOnAsync(object element, PageFunction function, JsonArray args) => driver.EvaluateOnAsync(element, function, args);

        public Task ReleaseAsync(object element) => driver.ReleaseAsync(element);

        public Task DocumentReceivedAsync(PageDocument document) => driver.DocumentReceivedAsync(document);

        public Task<ICdpSession> OpenCdpAsync() => driver.OpenCdpAsync();

        public Task<Size> ViewportAsync() => driver.ViewportAsync();

        public Task ResizeAsync(Size size) => driver.ResizeAsync(size);

        public Task<(string Described, JsonArray Sets)> ZoneSelectorSetsAsync(object zone, string kind, PageFunction function) =>
            driver.ZoneSelectorSetsAsync(zone, kind, function);

        public bool IsPageChanging(Exception error) => driver.IsPageChanging(error);
    }
}
