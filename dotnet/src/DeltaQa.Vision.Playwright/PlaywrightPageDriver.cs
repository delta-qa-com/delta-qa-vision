using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using Microsoft.Playwright;

namespace DeltaQa.Vision;

/// <summary>
/// The page of a Playwright test as the relay takes it — the steps of the Playwright adapter of the JavaScript SDK:
/// Playwright evaluates in each frame, a frame of another origin included, and opens a session of Chromium's protocol on
/// the page (NewCDPSessionAsync), detached once the relay is done with it.
/// </summary>
internal sealed partial class PlaywrightPageDriver(IPage page) : IPageDriver
{
    /// <summary>What Playwright says when the page changed under a call.</summary>
    private static readonly string[] Changing = ["Execution context was destroyed", "Frame was detached", "Object doesn't exist"];

    /// <summary>The Chromium family, as a user agent names it — for a persistent context, which has no browser object.</summary>
    [GeneratedRegex(@"\b(Chrome|Chromium|HeadlessChrome|Edg)/")]
    private static partial Regex ChromiumAgent();

    /// <summary>A session of its own, opened for the caller and detached when the caller disposes it.</summary>
    private sealed class Session(ICDPSession session) : ICdpSession
    {
        public async Task<JsonNode> SendAsync(string method, JsonObject parameters) =>
            PlainJson.FromElement(await session.SendAsync(method, (Dictionary<string, object>)PlainJson.ToPlain(parameters)!)) ?? new JsonObject();

        public async ValueTask DisposeAsync() => await session.DetachAsync();
    }

    public async Task<(bool Chromium, string Name)> BrowserAsync()
    {
        IBrowser? browser = page.Context.Browser;
        if (browser is null)
        {
            string userAgent = await page.EvaluateAsync<string>("() => navigator.userAgent");
            return (ChromiumAgent().IsMatch(userAgent) && !userAgent.Contains("Firefox/", StringComparison.Ordinal), userAgent);
        }
        string type = browser.BrowserType.Name;
        return (type == "chromium", $"{type} {browser.Version}");
    }

    public Task<string> UrlAsync() => Task.FromResult(page.Url);

    public Task<string> TitleAsync() => page.TitleAsync();

    public Task<List<PageDocument>> DocumentsAsync()
    {
        IFrame top = page.MainFrame;
        var documents = new List<PageDocument> { new(top.Url, 0, top) };
        foreach (IFrame frame in page.Frames)
        {
            if (frame == top || frame.Url.Length == 0)
            {
                // No document arrived in this frame: its reading would never answer, the page closed included.
                continue;
            }
            documents.Add(new PageDocument(frame.Url, DepthOf(frame), frame));
        }
        return Task.FromResult(documents);
    }

    public async Task<JsonNode?> EvaluateAsync(PageDocument document, PageFunction function, JsonArray args) =>
        Parsed(await FrameOf(document).EvaluateAsync<string?>(Source(function), PlainJson.ToPlain(args)));

    public async Task<object> HostOfAsync(PageDocument document) => await FrameOf(document).FrameElementAsync();

    public async Task<JsonNode?> EvaluateOnAsync(object element, PageFunction function, JsonArray args) =>
        Parsed(await ((IElementHandle)element).EvaluateAsync<string?>(Source(function), PlainJson.ToPlain(args)));

    public async Task ReleaseAsync(object element) => await ((IElementHandle)element).DisposeAsync();

    public async Task DocumentReceivedAsync(PageDocument document)
    {
        IFrame frame = FrameOf(document);
        try
        {
            await frame.WaitForLoadStateAsync(LoadState.DOMContentLoaded);
        }
        catch (TimeoutException e) // Playwright's own wait ran out
        {
            throw new DocumentStillReceivingException(frame.Url, e.Message, e);
        }
    }

    public async Task<ICdpSession> OpenCdpAsync() => new Session(await page.Context.NewCDPSessionAsync(page));

    public async Task<Size> ViewportAsync()
    {
        PageViewportSizeResult? size = page.ViewportSize;
        if (size is not null)
        {
            return new Size(size.Width, size.Height);
        }
        // A context without a viewport: the page is as large as its window.
        int[] inner = await page.EvaluateAsync<int[]>("() => [window.innerWidth, window.innerHeight]");
        return new Size(inner[0], inner[1]);
    }

    public async Task ResizeAsync(Size size)
    {
        if (await ViewportAsync() == size)
        {
            return;
        }
        await page.EvaluateAsync("() => { " + ResizeWait.Listen + " }");
        try
        {
            await page.SetViewportSizeAsync(size.Width, size.Height);
            IJSHandle fired;
            try
            {
                fired = await page.WaitForFunctionAsync("() => " + ResizeWait.Fired, null,
                                                        new PageWaitForFunctionOptions { Timeout = (float)ResizeWait.Timeout.TotalMilliseconds });
            }
            catch (TimeoutException e) // Playwright's own wait ran out
            {
                throw ResizeWait.TimedOut(size, e);
            }
            // The wait gives a handle of its value: released at once, nothing of it is read.
            await fired.DisposeAsync();
        }
        finally
        {
            await page.EvaluateAsync("() => { " + ResizeWait.Unlisten + " }");
        }
    }

    public async Task<(string Described, JsonArray Sets)> ZoneSelectorSetsAsync(object zone, string kind, PageFunction function)
    {
        switch (zone)
        {
            case string selector:
                return await OfLocatorAsync(page.Locator(selector), $"selector \"{selector}\"", function);
            case ILocator locator:
                if (locator.Page != page)
                {
                    throw new ArgumentException($"The zone to {kind} {locator} is a locator of another page: designate the zones on the page of the test");
                }
                return await OfLocatorAsync(locator, locator.ToString()!, function);
            case IElementHandle element:
                string described = $"element {element}";
                IFrame? frame = await element.OwnerFrameAsync();
                if (frame is null)
                {
                    return (described, []);
                }
                if (frame.Page != page)
                {
                    throw new ArgumentException($"The zone to {kind} {described} is an element of another page: designate the zones on the page of the test");
                }
                List<object> elements = [new List<object> { element }];
                JsonNode? connected = Parsed(await frame.EvaluateAsync<string?>(Source(Relay.Capture("connected")), elements));
                if (connected?[0]?.GetValue<bool>() != true)
                {
                    return (described, []);
                }
                return (described, Parsed(await frame.EvaluateAsync<string?>(Source(function), elements))!.AsArray());
            default:
                throw new ArgumentException($"A zone of a Playwright test is a selector, an ILocator or an IElementHandle, got {zone}");
        }
    }

    /// <summary>The selector sets of the elements a locator finds — none when it finds none.</summary>
    private static async Task<(string Described, JsonArray Sets)> OfLocatorAsync(ILocator locator, string described, PageFunction function)
    {
        // EvaluateAllAsync calls the function with the elements first: they become the one argument of function.
        string onElements = $"function (elements) {{ return ({Source(function)})([elements]); }}";
        return (described, Parsed(await locator.EvaluateAllAsync<string?>(onElements))!.AsArray());
    }

    public bool IsPageChanging(Exception error) =>
        error is PlaywrightException && Changing.Any(marker => error.Message.Contains(marker, StringComparison.Ordinal));

    /// <summary>
    /// A function of the page as Playwright sends it: its source, which carries the capture script. Its value — once settled,
    /// when it is a promise — comes back as JSON text, parsed as the page wrote it: Playwright's .NET client would otherwise
    /// give an object of its own, which writes its references in.
    /// </summary>
    private static string Source(PageFunction function)
    {
        string parameters = string.Join(", ", function.Params);
        return $"function ({parameters}) {{\n"
               + $"return Promise.resolve((function ({parameters}) {{\n{function.Body}\n}}).apply(this, arguments))"
               + ".then((value) => value === undefined ? null : JSON.stringify(value));\n}";
    }

    private static JsonNode? Parsed(string? json) => json is null ? null : JsonNode.Parse(json);

    private static IFrame FrameOf(PageDocument document) => (IFrame)document.Handle;

    private static int DepthOf(IFrame frame)
    {
        int hops = 0;
        for (IFrame? parent = frame.ParentFrame; parent is not null; parent = parent.ParentFrame)
        {
            hops++;
        }
        return hops;
    }
}
