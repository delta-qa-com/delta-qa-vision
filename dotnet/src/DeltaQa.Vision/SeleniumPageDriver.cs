using System.Collections;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using OpenQA.Selenium;
using OpenQA.Selenium.Chromium;

namespace DeltaQa.Vision;

/// <summary>
/// The page of a Selenium test as the relay takes it — the steps of the selenium-webdriver adapter of the JavaScript SDK,
/// the same in every Selenium SDK. WebDriver evaluates in one document at a time: the adapter switches to a frame by its
/// tag, a frame of another origin included, comes back to the top document after each call — where the test must be when
/// it checks — and takes off the mark ChromeDriver leaves on each frame tag it switched into. Chromium's protocol is
/// ChromeDriver's (ExecuteCdpCommand). WebDriver answers at once: each call of the port is a task already completed.
/// </summary>
internal sealed partial class SeleniumPageDriver(IWebDriver driver) : IPageDriver
{
    private const string FrameTags = """
        const tags = [];
        const walk = (root) => {
          for (const element of root.querySelectorAll("*")) {
            if (element.localName === "iframe" || element.localName === "frame") tags.push(element);
            if (element.shadowRoot) walk(element.shadowRoot);
          }
        };
        walk(document);
        return tags;
        """;

    private const string DriverMark = "cd_frame_id_";

    private static readonly string[] Changing = ["stale element", "no such frame", "execution context was destroyed"];

    [GeneratedRegex("^(chrome|chromium|msedge|microsoftedge|chrome-headless-shell)$", RegexOptions.IgnoreCase)]
    private static partial Regex Chromium();

    private readonly IJavaScriptExecutor _scripts = (IJavaScriptExecutor)driver;
    private Size? _natural;

    /// <summary>A frame tag held: its parent document's way, and its element there.</summary>
    private sealed record Host(int[] Parent, IWebElement Element);

    /// <summary>ChromeDriver's own session, lent: its Dispose does nothing, ChromeDriver keeps it.</summary>
    private sealed class Session(ChromiumDriver chromium) : ICdpSession
    {
        public Task<JsonNode> SendAsync(string method, JsonObject parameters) =>
            Task.FromResult(ToJson(chromium.ExecuteCdpCommand(method, (Dictionary<string, object?>)PlainJson.ToPlain(parameters)!)) ?? new JsonObject());
    }

    public Task<(bool Chromium, string Name)> BrowserAsync() => Task.FromResult(Browser());

    private (bool Chromium, string Name) Browser()
    {
        ICapabilities capabilities = ((IHasCapabilities)driver).Capabilities;
        string name = capabilities.GetCapability("browserName")?.ToString() ?? "";
        string version = capabilities.GetCapability("browserVersion")?.ToString() ?? "";
        return (Chromium().IsMatch(name), $"{name} {version}".Trim());
    }

    public Task<string> UrlAsync() => Task.FromResult(driver.Url);

    public Task<string> TitleAsync() => Task.FromResult(driver.Title);

    public Task<List<PageDocument>> DocumentsAsync() => Task.FromResult(Documents());

    private List<PageDocument> Documents()
    {
        RequireTop();
        var documents = new List<PageDocument> { new(_scripts.ExecuteScript("return document.URL")!.ToString()!, 0, Array.Empty<int>()) };
        Walk([], documents);
        return documents;
    }

    private void Walk(int[] path, List<PageDocument> documents)
    {
        var tags = ListOf(Within(path, () => _scripts.ExecuteScript(FrameTags)));
        for (int rank = 0; rank < tags.Count; rank++)
        {
            int[] child = [.. path, rank];
            string url;
            try
            {
                url = Within(child, () => _scripts.ExecuteScript("return document.URL"))!.ToString()!;
            }
            catch (Exception e) when (IsPageChanging(e))
            {
                continue; // a frame the page is changing is left
            }
            documents.Add(new PageDocument(url, child.Length, child));
            Walk(child, documents);
        }
    }

    public Task<JsonNode?> EvaluateAsync(PageDocument document, PageFunction function, JsonArray args) =>
        Task.FromResult(ToJson(Within((int[])document.Handle, () => _scripts.ExecuteScript(Script(function, 1), PlainJson.ToPlain(args)))));

    public Task<object> HostOfAsync(PageDocument document) => Task.FromResult(HostOf(document));

    private object HostOf(PageDocument document)
    {
        var path = (int[])document.Handle;
        int[] parent = path[..^1];
        var tags = ListOf(Within(parent, () => _scripts.ExecuteScript(FrameTags)));
        if (path[^1] >= tags.Count)
        {
            throw new NoSuchFrameException($"Frame was detached: the frame {document.Url} has no tag in its parent any more");
        }
        return new Host(parent, (IWebElement)tags[path[^1]]);
    }

    public Task<JsonNode?> EvaluateOnAsync(object element, PageFunction function, JsonArray args)
    {
        var host = (Host)element;
        return Task.FromResult(ToJson(Within(host.Parent, () => _scripts.ExecuteScript(Script(function, 2), host.Element, PlainJson.ToPlain(args)))));
    }

    /// <summary>A WebDriver element is a reference the page keeps, not a handle the adapter holds: there is nothing to let go.</summary>
    public Task ReleaseAsync(object element) => Task.CompletedTask;

    public async Task DocumentReceivedAsync(PageDocument document)
    {
        TimeSpan timeout = driver.Manage().Timeouts().PageLoad;
        DateTime deadline = DateTime.UtcNow + timeout;
        while (true)
        {
            object? state = Within((int[])document.Handle, () => _scripts.ExecuteScript("return document.readyState"));
            if (!"loading".Equals(state))
            {
                return;
            }
            if (DateTime.UtcNow > deadline)
            {
                throw new DocumentStillReceivingException(document.Url, $"still loading after the page load timeout of {(long)timeout.TotalMilliseconds} ms");
            }
            await Task.Delay(50);
        }
    }

    public Task<ICdpSession> OpenCdpAsync() => Task.FromResult(OpenCdp());

    private ICdpSession OpenCdp() => driver is ChromiumDriver chromium
        ? new Session(chromium)
        : throw new InvalidOperationException("This WebDriver gives no access to Chromium's protocol (ChromiumDriver.ExecuteCdpCommand): Delta-QA Vision takes "
                                              + "the page through it — drive Chrome, Chromium or Edge with new ChromeDriver() or new EdgeDriver()");

    public Task<Size> ViewportAsync() => Task.FromResult(Viewport());

    private Size Viewport()
    {
        var size = ListOf(_scripts.ExecuteScript("return [window.innerWidth, window.innerHeight]"));
        return new Size(Convert.ToInt32(size[0]), Convert.ToInt32(size[1]));
    }

    public async Task ResizeAsync(Size size)
    {
        Size current = Viewport();
        if (current == size)
        {
            return;
        }
        _natural ??= current;
        _scripts.ExecuteScript(ResizeWait.Listen);
        try
        {
            ICdpSession session = OpenCdp();
            await using (session)
            {
                if (_natural == size)
                {
                    // Back to the size the page had: the emulation is taken off, the window shows the page again.
                    await session.SendAsync("Emulation.clearDeviceMetricsOverride", []);
                    _natural = null;
                }
                else
                {
                    // The size of the page itself, not of the window: what Playwright and Puppeteer set too.
                    await session.SendAsync("Emulation.setDeviceMetricsOverride",
                                            new JsonObject { ["width"] = size.Width, ["height"] = size.Height, ["deviceScaleFactor"] = 1, ["mobile"] = false });
                }
            }
            await WaitForResizeAsync(size);
        }
        finally
        {
            _scripts.ExecuteScript(ResizeWait.Unlisten);
        }
    }

    /// <summary>Reads, every 20 ms, whether the page's resize event came, until the wait of ResizeWait.Timeout runs out.</summary>
    private async Task WaitForResizeAsync(Size size)
    {
        DateTime deadline = DateTime.UtcNow + ResizeWait.Timeout;
        while (!true.Equals(_scripts.ExecuteScript("return " + ResizeWait.Fired)))
        {
            if (DateTime.UtcNow > deadline)
            {
                throw ResizeWait.TimedOut(size);
            }
            await Task.Delay(20);
        }
    }

    public Task<(string Described, JsonArray Sets)> ZoneSelectorSetsAsync(object zone, string kind, PageFunction function) =>
        Task.FromResult(ZoneSelectorSets(zone, kind, function));

    private (string Described, JsonArray Sets) ZoneSelectorSets(object zone, string kind, PageFunction function)
    {
        RequireTop();
        string described;
        IReadOnlyCollection<IWebElement> elements;
        switch (zone)
        {
            case string selector:
                described = $"css selector \"{selector}\"";
                elements = driver.FindElements(By.CssSelector(selector));
                break;
            case By by:
                described = by.ToString();
                elements = driver.FindElements(by);
                break;
            case IWebElement element:
                described = $"element {element}";
                try
                {
                    var connected = ListOf(_scripts.ExecuteScript(Script(Relay.Capture("connected"), 1), new List<object> { new List<object> { element } }));
                    elements = true.Equals(connected[0]) ? [element] : [];
                }
                catch (StaleElementReferenceException)
                {
                    return (described, []);
                }
                break;
            default:
                throw new ArgumentException($"A zone of a Selenium test is a CSS selector, a By or an IWebElement, got {zone}");
        }
        if (elements.Count == 0)
        {
            return (described, []);
        }
        return (described, ToJson(_scripts.ExecuteScript(Script(function, 1), new List<object> { elements.Cast<object>().ToList() }))!.AsArray());
    }

    public bool IsPageChanging(Exception error)
    {
        if (error is StaleElementReferenceException or NoSuchFrameException)
        {
            return true;
        }
        string message = error.Message.ToLowerInvariant();
        return Changing.Any(message.Contains);
    }

    /// <summary>Runs call in the document at path, then comes back to the top document, taking ChromeDriver's marks off.</summary>
    private T Within<T>(int[] path, Func<T> call)
    {
        int reached = 0;
        try
        {
            reached = SwitchTo(path);
            return call();
        }
        finally
        {
            if (path.Length > 0)
            {
                driver.SwitchTo().DefaultContent();
                // The deepest mark first: reaching a parent marks again the tags above it, taken off after.
                for (int level = reached - 1; level >= 0; level--)
                {
                    SwitchTo(path[..level]);
                    _scripts.ExecuteScript(FrameTags.Replace("return tags;", "", StringComparison.Ordinal) + $"\ntags[arguments[0]]?.removeAttribute('{DriverMark}');",
                                           path[level]);
                    driver.SwitchTo().DefaultContent();
                }
            }
        }
    }

    private int SwitchTo(int[] path)
    {
        int reached = 0;
        foreach (int rank in path)
        {
            var tags = ListOf(_scripts.ExecuteScript(FrameTags));
            if (rank >= tags.Count)
            {
                throw new NoSuchFrameException("no such frame: the frame tag left the page");
            }
            driver.SwitchTo().Frame((IWebElement)tags[rank]);
            reached++;
        }
        return reached;
    }

    /// <summary>The test checks from the top document: the adapter could not give a frame back, which WebDriver does not name.</summary>
    private void RequireTop()
    {
        if (!true.Equals(_scripts.ExecuteScript("return window === window.top")))
        {
            throw new InvalidOperationException("The test is in a frame (driver.SwitchTo().Frame): check from the top document — "
                                                + "driver.SwitchTo().DefaultContent() — Delta-QA takes the whole page, its frames written in");
        }
    }

    /// <summary>A function of the page called by WebDriver: its source, then the arguments of ExecuteScript.</summary>
    private static string Script(PageFunction function, int arity) =>
        $"return (function ({string.Join(", ", function.Params)}) {{\n{function.Body}\n}}).call(null, {string.Join(", ", Enumerable.Range(0, arity).Select(i => $"arguments[{i}]"))});";

    /// <summary>A list WebDriver gave, whatever the type of its items.</summary>
    private static List<object> ListOf(object? value) => ((IEnumerable)value!).Cast<object>().ToList();

    /// <summary>A value WebDriver gave, as JSON: maps, lists, texts, numbers, booleans — never an element.</summary>
    internal static JsonNode? ToJson(object? value) => JsonNode.Parse(JsonSerializer.Serialize(Plain(value)));

    private static object? Plain(object? value) => value switch
    {
        null or string or bool => value,
        IDictionary<string, object> map => map.ToDictionary(entry => entry.Key, entry => Plain(entry.Value)),
        IEnumerable list => list.Cast<object?>().Select(Plain).ToList(),
        _ when value.GetType().IsPrimitive || value is decimal => value,
        _ => throw new InvalidOperationException($"The page gave a {value.GetType().Name} where the capture script gives JSON: {value}"),
    };
}
