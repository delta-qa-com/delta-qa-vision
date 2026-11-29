using System.Net;
using System.Net.Sockets;
using System.Runtime.CompilerServices;
using System.Security.Authentication;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json.Nodes;

namespace DeltaQa.Vision;

/// <summary>
/// The relay: the steps every Vision SDK plays, in the same order — those of src/core/ of the JavaScript SDK. The page is
/// taken by the capture script of Delta-QA, which the assembly embeds as its build compiled it; the relay
/// evaluates its functions, sends the commands of Chromium's protocol they need, reads outside the page what the page
/// cannot read, and talks to the gate. It writes no rule of a page.
/// </summary>
internal static class Relay
{
    private const string Api = "DeltaQaCapture";
    private static readonly Lazy<string> Script = new(ReadScript);

    internal static string CaptureScript => Script.Value;

    private static string ReadScript()
    {
        using Stream stream = typeof(Relay).Assembly.GetManifestResourceStream("delta-qa-capture.js")
                              ?? throw new InvalidOperationException("The capture script is not in the assembly: the package is broken, restore it again");
        string read = new StreamReader(stream, Encoding.UTF8).ReadToEnd();
        if (!read.Contains(Api, StringComparison.Ordinal))
        {
            throw new InvalidOperationException("delta-qa-capture.js is not the capture script: it declares no DeltaQaCapture");
        }
        return read;
    }

    internal static PageFunction Capture(string name) => new(["args"], $"{CaptureScript}\nreturn {Api}.{name}.apply(null, args);");

    internal static PageFunction CaptureOn(string name) => new(["element", "args"], $"{CaptureScript}\nreturn {Api}.{name}.apply(null, [element].concat(args));");

    private static string LostDrawingsDeclaration() => $"function (...contexts) {{\n{CaptureScript}\nreturn {Api}.lostDrawings(contexts);\n}}";

    private static JsonArray Args(params JsonNode?[] values) => new(values);

    // --- The page --------------------------------------------------------------------------------------------------

    internal sealed record PageSnapshot(string Url, string Title, string Html, string EngineStyles, List<string> UnreadableCanvases);

    internal static PageDocument TopOf(List<PageDocument> documents) =>
        documents.Count > 0 && documents[0].Depth == 0 ? documents[0] : throw new InvalidOperationException("The adapter listed no top document first: the page has none to take");

    private const string HeldContextsGroup = "delta-qa-vision-held-contexts";

    /// <summary>
    /// Takes the page. Postcondition, on every path: the live page is the one the test left — notes erased, frame marks
    /// taken off, frame tags released, WebGL contexts released, the session disposed.
    /// </summary>
    internal static async Task<PageSnapshot> TakeSnapshotAsync(IPageDriver driver)
    {
        ICdpSession session = await driver.OpenCdpAsync();
        await using (session)
        {
            return await ThenAlwaysAsync(async () => await TakeAsync(driver, session, await HeldContextsAsync(session)), () => ReleaseHeldContextsAsync(session));
        }
    }

    /// <summary>
    /// Runs body, then cleanup whatever happens: when both fail, the two failures are thrown together
    /// (AggregateException, the body's first); a failure of the cleanup alone is thrown as it is.
    /// </summary>
    internal static async Task<T> ThenAlwaysAsync<T>(Func<Task<T>> body, Func<Task> cleanup)
    {
        T value;
        try
        {
            value = await body();
        }
        catch (Exception failure)
        {
            try
            {
                await cleanup();
            }
            catch (Exception cleanupFailure)
            {
                throw new AggregateException(failure, cleanupFailure);
            }
            throw;
        }
        await cleanup();
        return value;
    }

    // The contexts listed stay held by the page's protocol until their group is released.
    private static Task ReleaseHeldContextsAsync(ICdpSession session) =>
        session.SendAsync("Runtime.releaseObjectGroup", new JsonObject { ["objectGroup"] = HeldContextsGroup });

    // Notes every document, then takes the page: the notes already written are erased even when a note fails halfway.
    private static Task<PageSnapshot> TakeAsync(IPageDriver driver, ICdpSession session, List<string> contexts) =>
        ThenAlwaysAsync(() => NotedAsync(driver, session, contexts), () => InEveryDocumentAsync(driver, "eraseNotes"));

    private static async Task<PageSnapshot> NotedAsync(IPageDriver driver, ICdpSession session, List<string> contexts)
    {
        var unreadable = new List<string>();
        foreach (JsonNode? result in await InEveryDocumentAsync(driver, "note"))
        {
            unreadable.AddRange(Strings(result));
        }
        List<PageDocument> documents = await driver.DocumentsAsync();
        PageDocument top = TopOf(documents);
        unreadable.AddRange(await LostDrawingsAsync(session, contexts));
        var read = new JsonArray();
        var marked = new List<object>();
        (string url, string title, string html) = await ThenAlwaysAsync(async () =>
        {
            await ReadFramesAsync(driver, documents, read, marked);
            string address = await driver.UrlAsync();
            string named = await driver.TitleAsync();
            return (address, named, (await driver.EvaluateAsync(top, Capture("serialize"), Args(read)))!.GetValue<string>());
        }, () => UnmarkAsync(driver, marked));
        string engineStyles = (await driver.EvaluateAsync(top, Capture("engineStyles"), Args()))!.GetValue<string>();
        return new PageSnapshot(url, title, html, engineStyles, unreadable);
    }

    // Takes the mark off every frame marked and lets go of its tag, even when one refuses: one failure is thrown as it is, several together.
    private static async Task UnmarkAsync(IPageDriver driver, List<object> marked)
    {
        var failures = new List<Exception>();
        foreach (object element in marked)
        {
            try
            {
                await driver.EvaluateOnAsync(element, CaptureOn("unmarkFrame"), Args());
            }
            catch (Exception e)
            {
                failures.Add(e);
            }
            try
            {
                await driver.ReleaseAsync(element);
            }
            catch (Exception e)
            {
                failures.Add(e);
            }
        }
        if (failures.Count == 1)
        {
            System.Runtime.ExceptionServices.ExceptionDispatchInfo.Throw(failures[0]);
        }
        if (failures.Count > 1)
        {
            throw new AggregateException(failures);
        }
    }

    private static async Task<List<string>> HeldContextsAsync(ICdpSession session)
    {
        JsonNode canvas = (await session.SendAsync("Runtime.evaluate", new JsonObject { ["expression"] = "document.querySelector('canvas') !== null", ["returnByValue"] = true }))["result"]!;
        if (canvas["value"]?.GetValue<bool>() != true)
        {
            return [];
        }
        var lists = new List<string>();
        foreach (string kind in new[] { "WebGLRenderingContext", "WebGL2RenderingContext" })
        {
            string? prototype = (await session.SendAsync("Runtime.evaluate", new JsonObject { ["expression"] = $"globalThis.{kind}?.prototype", ["objectGroup"] = HeldContextsGroup }))["result"]!["objectId"]?.GetValue<string>();
            if (prototype is not null)
            {
                lists.Add((await session.SendAsync("Runtime.queryObjects", new JsonObject { ["prototypeObjectId"] = prototype, ["objectGroup"] = HeldContextsGroup }))["objects"]!["objectId"]!.GetValue<string>());
            }
        }
        return lists;
    }

    private static async Task<List<string>> LostDrawingsAsync(ICdpSession session, List<string> lists)
    {
        if (lists.Count == 0)
        {
            return [];
        }
        JsonNode named = await session.SendAsync("Runtime.callFunctionOn", new JsonObject
        {
            ["objectId"] = lists[0],
            ["functionDeclaration"] = LostDrawingsDeclaration(),
            ["arguments"] = new JsonArray(lists.Select(one => (JsonNode?)new JsonObject { ["objectId"] = one }).ToArray()),
            ["returnByValue"] = true,
        });
        if (named["exceptionDetails"] is not null)
        {
            throw new InvalidOperationException($"The page refused to name its lost WebGL drawings: {named["exceptionDetails"]!.ToJsonString()}");
        }
        return Strings(named["result"]!["value"]);
    }

    private static async Task<List<JsonNode?>> InEveryDocumentAsync(IPageDriver driver, string name)
    {
        List<PageDocument> documents = await driver.DocumentsAsync();
        var results = new List<JsonNode?> { await driver.EvaluateAsync(TopOf(documents), Capture(name), name == "note" ? Args(true) : Args()) };
        foreach (PageDocument document in documents.Skip(1))
        {
            try
            {
                results.Add(await driver.EvaluateAsync(document, Capture(name), Args()));
            }
            catch (Exception e) when (driver.IsPageChanging(e))
            {
                // A frame the page is changing is left as it is.
            }
        }
        return results;
    }

    private static async Task ReadFramesAsync(IPageDriver driver, List<PageDocument> documents, JsonArray read, List<object> marked)
    {
        foreach (PageDocument frame in documents.Where(d => d.Depth > 0).OrderByDescending(d => d.Depth))
        {
            try
            {
                await ReadFrameAsync(driver, frame, read, marked);
            }
            catch (Exception e) when (driver.IsPageChanging(e))
            {
                // A frame the page is changing is left as it is.
            }
        }
    }

    /// <summary>Reads one frame and marks its tag. The tag is released on every path but one: once marked, it is marked's, released by UnmarkAsync.</summary>
    private static async Task ReadFrameAsync(IPageDriver driver, PageDocument frame, JsonArray read, List<object> marked)
    {
        object element = await driver.HostOfAsync(frame);
        bool handedOver = false;
        await ThenAlwaysAsync(async () =>
        {
            string html = (await driver.EvaluateAsync(frame, Capture("serialize"), Args(new JsonArray())))!.GetValue<string>();
            if (html.Length == 0)
            {
                return false;
            }
            string mark = Guid.NewGuid().ToString();
            // An ATTRIBUTE navigates nothing — a srcdoc on the live frame would destroy its widget.
            await driver.EvaluateOnAsync(element, CaptureOn("markFrame"), Args(mark));
            marked.Add(element);
            handedOver = true;
            read.Add(new JsonObject { ["mark"] = mark, ["html"] = html, ["url"] = frame.Url });
            return true;
        }, async () =>
        {
            if (!handedOver)
            {
                await driver.ReleaseAsync(element);
            }
        });
    }

    // --- The environment ---------------------------------------------------------------------------------------------

    private static async Task<JsonNode> EnvironmentOfAsync(IPageDriver driver) =>
        (await driver.EvaluateAsync(TopOf(await driver.DocumentsAsync()), Capture("environment"), Args()))!;

    private static async Task RequireChromiumAsync(IPageDriver driver)
    {
        (bool chromium, string name) = await driver.BrowserAsync();
        if (!chromium)
        {
            throw new UnsupportedBrowserException(name);
        }
    }

    internal static async Task<JsonObject> ReadEnvironmentAsync(IPageDriver driver)
    {
        await RequireChromiumAsync(driver);
        JsonNode read = await EnvironmentOfAsync(driver);
        double density = read["devicePixelRatio"]!.GetValue<double>();
        if (density != 1)
        {
            throw new UnsupportedDensityException(density);
        }
        double width = read["width"]!.GetValue<double>();
        double height = read["height"]!.GetValue<double>();
        string? language = read["language"]?.GetValue<string>();
        string? timezone = read["timezone"]?.GetValue<string>();
        if (!(width > 0 && height > 0 && !string.IsNullOrEmpty(language) && !string.IsNullOrEmpty(timezone)))
        {
            throw new InvalidOperationException($"The browser of the test gives no environment to open a launch in: {read.ToJsonString()}");
        }
        return new JsonObject
        {
            ["browser"] = "CHROMIUM",
            ["width"] = (int)width,
            ["height"] = (int)height,
            ["language"] = language,
            ["timezone"] = timezone,
            ["colorScheme"] = read["dark"]!.GetValue<bool>() ? "DARK" : "LIGHT",
        };
    }

    private static async Task RequirePageAsync(IPageDriver driver)
    {
        await RequireChromiumAsync(driver);
        double density = (await EnvironmentOfAsync(driver))["devicePixelRatio"]!.GetValue<double>();
        if (density != 1)
        {
            throw new UnsupportedDensityException(density);
        }
    }

    // --- The zones ---------------------------------------------------------------------------------------------------

    private const int MaxZones = 100;

    private static async Task<JsonObject?> DesignateZonesAsync(IPageDriver driver, IReadOnlyList<object> ignore, IReadOnlyList<object> check, Size? size)
    {
        var zones = new JsonObject();
        foreach ((string kind, IReadOnlyList<object> designated) in new[] { ("ignore", ignore), ("check", check) })
        {
            JsonArray found = await DesignateAsync(driver, kind, designated, size);
            if (found.Count > 0)
            {
                zones[kind] = found;
            }
        }
        return zones.Count == 0 ? null : zones;
    }

    private static async Task<JsonArray> DesignateAsync(IPageDriver driver, string kind, IReadOnlyList<object> designated, Size? size)
    {
        var zones = new JsonArray();
        foreach (object zone in designated)
        {
            (string described, JsonArray sets) = await driver.ZoneSelectorSetsAsync(zone, kind, Capture("selectorSets"));
            if (sets.Count == 0)
            {
                throw new ZoneNotFoundException(kind, described, size?.ToString());
            }
            foreach (JsonNode? set in sets)
            {
                if (set is null)
                {
                    throw new ArgumentException($"The zone to {kind} {described} designates an element of a frame: a zone is an element of the page itself");
                }
                zones.Add(new JsonObject { ["selectorSet"] = set.DeepClone() });
            }
        }
        if (zones.Count > MaxZones)
        {
            throw new ArgumentException($"The zones to {kind} designate {zones.Count} elements, more than the {MaxZones} Delta-QA admits in a check");
        }
        return zones;
    }

    // --- The resources -----------------------------------------------------------------------------------------------

    private const string UntypedBytes = "application/octet-stream";
    private const string AnimatedImageMessageType = "image/svg+xml";
    internal const int MaxResourceBytes = 31_457_280;
    private const int MaxResources = 10_000;
    private const int MaxRedirections = 20;
    private static readonly string[] Copied = ["Image", "Font"];
    private static readonly string[] NoCopy = ["Content unavailable", "No resource with given URL found"];
    private static readonly int[] Redirections = [301, 302, 303, 307, 308];
    private static readonly TimeSpan OutsideTimeout = TimeSpan.FromSeconds(30);
    private static readonly HttpClient Outside = new(new SocketsHttpHandler { AllowAutoRedirect = false, UseCookies = false })
    {
        Timeout = OutsideTimeout,
    };

    /// <summary>The types the browser used, by page, as read at its checks: a later check finds the type of a copy the browser no longer lists.</summary>
    private static readonly ConditionalWeakTable<IPageDriver, Dictionary<string, string>> TypesSeen = [];

    internal sealed record ReadResource(string Url, int Status, string? ContentType, byte[] Data, string Sha256);

    private sealed record Answered(string Url, string FinalUrl, int Status, string ContentTypeHeader, byte[] Data);

    /// <summary>The SHA-256 of bytes, lowercase hexadecimal — the form the gate compares.</summary>
    internal static string Sha256Hex(byte[] data) => Convert.ToHexString(SHA256.HashData(data)).ToLowerInvariant();

    /// <summary>The browser's own copies of the page's images and fonts, read by Chromium's protocol.</summary>
    private sealed class BrowserView
    {
        private readonly IPageDriver _driver;
        private readonly Dictionary<string, JsonObject> _held = [];
        private bool _received;
        private bool _enabled;

        internal ICdpSession Session { get; }

        internal Dictionary<string, string> Types { get; }

        private BrowserView(IPageDriver driver, ICdpSession session)
        {
            _driver = driver;
            Session = session;
            Types = TypesSeen.GetValue(driver, _ => []);
        }

        internal static async Task<BrowserView> OpenAsync(IPageDriver driver, ICdpSession session)
        {
            var view = new BrowserView(driver, session);
            view.Walk((await session.SendAsync("Page.getResourceTree", []))["frameTree"]!);
            return view;
        }

        private void Walk(JsonNode tree)
        {
            string frameId = tree["frame"]!["id"]!.GetValue<string>();
            foreach (JsonNode? resource in tree["resources"]?.AsArray() ?? [])
            {
                string address = resource!["url"]!.GetValue<string>().Split('#', 2)[0];
                string kind = BaseType(resource["mimeType"]?.GetValue<string>() ?? "");
                if (kind.Length > 0)
                {
                    Types[address] = kind;
                }
                if (Copied.Contains(resource["type"]!.GetValue<string>()) && resource["failed"]?.GetValue<bool>() != true
                    && resource["canceled"]?.GetValue<bool>() != true && !_held.ContainsKey(address))
                {
                    _held[address] = new JsonObject { ["frameId"] = frameId, ["url"] = resource["url"]!.GetValue<string>() };
                }
            }
            foreach (JsonNode? child in tree["childFrames"]?.AsArray() ?? [])
            {
                Walk(child!);
            }
        }

        internal async Task<byte[]?> CopyOfAsync(string url)
        {
            if (!_held.TryGetValue(url, out JsonObject? where))
            {
                return null;
            }
            if (!_received)
            {
                await DocumentsReceivedAsync(_driver, url);
                _received = true;
            }
            JsonNode content;
            try
            {
                if (!_enabled)
                {
                    // Never disabled after: under Selenium the session is ChromeDriver's own, which needs the Page domain.
                    await Session.SendAsync("Page.enable", []);
                    _enabled = true;
                }
                content = await Session.SendAsync("Page.getResourceContent", (JsonObject)where.DeepClone());
            }
            catch (Exception e) when (e is not ResourceUnreadableException)
            {
                // The protocol's refusal is read: no copy, or a named failure.
                if (NoCopy.Any(marker => e.Message.Contains(marker, StringComparison.Ordinal)))
                {
                    return null;
                }
                throw new ResourceUnreadableException(url, $"the browser's copy could not be read — {e.Message}", e);
            }
            if (content["base64Encoded"]?.GetValue<bool>() != true)
            {
                throw new ResourceUnreadableException(url, "the browser gave its copy as text, not as the bytes it received");
            }
            return Convert.FromBase64String(content["content"]!.GetValue<string>());
        }
    }

    private static async Task DocumentsReceivedAsync(IPageDriver driver, string url)
    {
        foreach (PageDocument document in await driver.DocumentsAsync())
        {
            try
            {
                await driver.DocumentReceivedAsync(document);
            }
            catch (DocumentStillReceivingException still)
            {
                throw new ResourceUnreadableException(url, "the browser gives its copy once every document of the page is received, and the frame "
                                                           + $"{still.DocumentUrl} was still receiving its document at the page load timeout — {still.Message}", still);
            }
            catch (Exception e) when (driver.IsPageChanging(e))
            {
                // A document leaving the page is not waited for.
            }
        }
    }

    /// <summary>Reads every resource the page cites. The session of the browser's view is disposed on every path.</summary>
    internal static async Task<(List<ReadResource> Resources, List<string> Unreachable)> ReadResourcesAsync(IPageDriver driver, string engineStyles)
    {
        ICdpSession session = await driver.OpenCdpAsync();
        await using (session)
        {
            return await ReadResourcesAsync(driver, engineStyles, await BrowserView.OpenAsync(driver, session));
        }
    }

    private static async Task<(List<ReadResource> Resources, List<string> Unreachable)> ReadResourcesAsync(IPageDriver driver, string engineStyles, BrowserView browser)
    {
        var read = new Dictionary<string, (Answered Answer, string? ContentType)>();
        var tried = new HashSet<string>();
        var unreachable = new List<string>();
        List<PageDocument> documents = await driver.DocumentsAsync();
        PageDocument top = TopOf(documents);
        string userAgent = (await EnvironmentOfAsync(driver))["userAgent"]!.GetValue<string>();
        foreach (PageDocument document in documents)
        {
            try
            {
                JsonNode cited = (await driver.EvaluateAsync(document, Capture("cited"), Args(document.Depth == 0 ? engineStyles : "")))!;
                List<string> following = Strings(cited["urls"]);
                while (following.Count > 0)
                {
                    List<string> fresh = following.Distinct().Where(tried.Add).ToList();
                    (List<Answered> answered, List<string> missed) = await ReadAllAsync(driver, document, cited, fresh, browser, userAgent);
                    unreachable.AddRange(missed);
                    var sheets = new JsonArray();
                    foreach (Answered answer in answered)
                    {
                        string? contentType = Typed(answer, browser.Types);
                        if (contentType == "text/css")
                        {
                            sheets.Add(new JsonObject { ["base64"] = Convert.ToBase64String(answer.Data), ["contentType"] = answer.ContentTypeHeader, ["url"] = answer.FinalUrl });
                        }
                        read[answer.Url] = (answer, contentType);
                    }
                    following = sheets.Count == 0 ? [] : (await driver.EvaluateAsync(top, Capture("sheetsCited"), Args(sheets)))!.AsArray().SelectMany(Strings).ToList();
                }
            }
            catch (Exception e) when (driver.IsPageChanging(e))
            {
                // A document the page is changing is left as it is, as the snapshot leaves it.
            }
        }
        return (await FrozenAsync(driver, top, read.Values.ToList()), unreachable);
    }

    private static async Task<List<ReadResource>> FrozenAsync(IPageDriver driver, PageDocument top, List<(Answered Answer, string? ContentType)> read)
    {
        int head = (await driver.EvaluateAsync(top, Capture("headBytes"), Args()))!.GetValue<int>();
        JsonArray may = read.Count == 0 ? [] : (await driver.EvaluateAsync(top, Capture("mayBeAnimated"),
            Args(new JsonArray(read.Select(r => (JsonNode?)Convert.ToBase64String(r.Answer.Data, 0, Math.Min(head, r.Answer.Data.Length))).ToArray()))))!.AsArray();
        List<int> candidates = Enumerable.Range(0, may.Count).Where(index => may[index] is JsonValue value && value.TryGetValue(out bool maybe) && maybe).ToList();
        JsonArray stills = candidates.Count == 0 ? [] : (await driver.EvaluateAsync(top, Capture("stills"),
            Args(new JsonArray(candidates.Select(index => (JsonNode?)Convert.ToBase64String(read[index].Answer.Data)).ToArray()))))!.AsArray();
        var stillOf = new Dictionary<int, string>();
        for (int at = 0; at < candidates.Count; at++)
        {
            if (stills[at] is JsonValue svg && svg.TryGetValue(out string? text))
            {
                stillOf[candidates[at]] = text;
            }
        }
        return read.Select((entry, index) =>
        {
            byte[] data = stillOf.TryGetValue(index, out string? svg) ? Encoding.UTF8.GetBytes(svg) : entry.Answer.Data;
            return new ReadResource(entry.Answer.Url, entry.Answer.Status, svg is null ? entry.ContentType : AnimatedImageMessageType, data, Sha256Hex(data));
        }).ToList();
    }

    private static string? Typed(Answered answer, Dictionary<string, string> types)
    {
        string fromSite = BaseType(answer.ContentTypeHeader);
        if (fromSite.Length > 0)
        {
            return fromSite;
        }
        return types.TryGetValue(answer.Url, out string? byUrl) ? byUrl : types.GetValueOrDefault(answer.FinalUrl);
    }

    private static string BaseType(string header) => header.Split(';', 2)[0].Trim().ToLowerInvariant();

    internal static string OriginOf(string url)
    {
        var parsed = new Uri(url);
        return parsed.IsDefaultPort ? $"{parsed.Scheme}://{parsed.Host}" : $"{parsed.Scheme}://{parsed.Host}:{parsed.Port}";
    }

    private static async Task<(List<Answered> Read, List<string> Unreachable)> ReadAllAsync(IPageDriver driver, PageDocument document, JsonNode cited, List<string> urls,
                                                                                         BrowserView browser, string userAgent)
    {
        var read = new List<Answered>();
        var readAgain = new List<string>();
        foreach (string url in urls)
        {
            byte[]? data = await browser.CopyOfAsync(url);
            if (data is null)
            {
                readAgain.Add(url);
            }
            else
            {
                Add(read, Kept(url, url, 200, "", data));
            }
        }
        string origin = cited["origin"]!.GetValue<string>();
        List<string> own = readAgain.Where(url => OriginOf(url) == origin).ToList();
        List<string> byRequest = readAgain.Where(url => OriginOf(url) != origin).ToList();
        JsonArray inPage = own.Count == 0 ? [] : (await driver.EvaluateAsync(document, Capture("readInPage"), Args(new JsonArray(own.Select(u => (JsonNode?)u).ToArray()))))!.AsArray();
        foreach (JsonNode? answer in inPage)
        {
            string answerUrl = answer!["url"]!.GetValue<string>();
            if (answer["failure"] is not null)
            {
                throw new ResourceUnreadableException(answerUrl, $"the page's fetch failed — {answer["failure"]}");
            }
            if (answer["refused"] is not null || answer["redirected"] is not null)
            {
                // Refused by the page (its Content Security Policy, or the network), or redirected: read outside the page.
                byRequest.Add(answerUrl);
                continue;
            }
            Add(read, Kept(answerUrl, answerUrl, answer["status"]!.GetValue<int>(), answer["contentType"]!.GetValue<string>(),
                           Convert.FromBase64String(answer["base64"]!.GetValue<string>())));
        }
        var unreachable = new List<string>();
        foreach (string url in byRequest)
        {
            (bool reached, Answered? answer) = await ReadOutsideAsync(browser.Session, userAgent, url, cited["url"]!.GetValue<string>());
            if (!reached)
            {
                unreachable.Add(url);
            }
            else
            {
                Add(read, answer);
            }
        }
        return (read, unreachable);
    }

    /// <summary>Reads an address outside the page as the browser would ask for it: its cookies, its user agent, the Referer of its policy.</summary>
    private static async Task<(bool Reached, Answered? Answer)> ReadOutsideAsync(ICdpSession session, string userAgent, string url, string referrer)
    {
        string address = url;
        for (int hop = 0; hop <= MaxRedirections; hop++)
        {
            using var request = new HttpRequestMessage(HttpMethod.Get, address);
            request.Headers.TryAddWithoutValidation("User-Agent", userAgent);
            string cookie = await CookieHeaderAsync(session, address);
            if (cookie.Length > 0)
            {
                request.Headers.TryAddWithoutValidation("Cookie", cookie);
            }
            string? referer = RefererOf(referrer, address);
            if (referer is not null)
            {
                request.Headers.TryAddWithoutValidation("Referer", referer);
            }
            HttpResponseMessage response;
            // The headers first: the body is read after, as it arrives, the whole read within the wait outside the page.
            using var deadline = new CancellationTokenSource(OutsideTimeout);
            try
            {
                response = await Outside.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, deadline.Token);
            }
            catch (HttpRequestException e) when (e.InnerException is SocketException or AuthenticationException || e.HttpRequestError is HttpRequestError.NameResolutionError
                                                     or HttpRequestError.ConnectionError or HttpRequestError.SecureConnectionError)
            {
                return (false, null);
            }
            catch (Exception e) when (e is HttpRequestException or OperationCanceledException or IOException)
            {
                throw new ResourceUnreadableException(url, $"the SDK's request failed — {e.Message}", e);
            }
            using (response)
            {
                int status = (int)response.StatusCode;
                Uri? location = response.Headers.Location;
                if (Redirections.Contains(status) && location is not null)
                {
                    address = new Uri(new Uri(address), location).ToString();
                    continue;
                }
                if (status < 200 || status >= 300)
                {
                    // A response the check does not cite: its body is not read.
                    return (true, null);
                }
                long? declared = response.Content.Headers.ContentLength;
                if (declared > MaxResourceBytes)
                {
                    throw new ResourceTooLargeException(url, declared.Value, MaxResourceBytes);
                }
                byte[] data;
                try
                {
                    data = await BoundedAsync(url, await response.Content.ReadAsStreamAsync(deadline.Token), deadline.Token);
                }
                catch (Exception e) when (e is HttpRequestException or OperationCanceledException or IOException)
                {
                    throw new ResourceUnreadableException(url, $"its body could not be read — {e.Message}", e);
                }
                string contentType = response.Content.Headers.TryGetValues("Content-Type", out IEnumerable<string>? types) ? string.Join(", ", types) : "";
                return (true, Kept(url, address, status, contentType, data));
            }
        }
        throw new ResourceUnreadableException(url, $"more than {MaxRedirections} redirections, the last to {address}");
    }

    /// <summary>
    /// The body of a response, read as it arrives: the read stops as soon as it passes the most bytes Delta-QA admits of
    /// one resource, with ResourceTooLargeException. The body is disposed on every path.
    /// </summary>
    internal static async Task<byte[]> BoundedAsync(string url, Stream body, CancellationToken cancel)
    {
        await using (body)
        {
            using var bytes = new MemoryStream();
            byte[] buffer = new byte[64 * 1024];
            long total = 0;
            for (int count = await body.ReadAsync(buffer, cancel); count > 0; count = await body.ReadAsync(buffer, cancel))
            {
                total += count;
                if (total > MaxResourceBytes)
                {
                    throw new ResourceTooLargeException(url, total, MaxResourceBytes);
                }
                bytes.Write(buffer, 0, count);
            }
            return bytes.ToArray();
        }
    }

    /// <summary>The Cookie header the browser would send: its cookies for the address, the longest path first (RFC 6265 § 5.4), then by name.</summary>
    internal static async Task<string> CookieHeaderAsync(ICdpSession session, string address)
    {
        JsonArray cookies = (await session.SendAsync("Network.getCookies", new JsonObject { ["urls"] = new JsonArray(address) }))["cookies"]!.AsArray();
        return string.Join("; ", cookies
            .Select(c => (Name: c!["name"]!.GetValue<string>(), Value: c["value"]!.GetValue<string>(), Path: c["path"]?.GetValue<string>() ?? ""))
            .OrderByDescending(c => c.Path.Length).ThenBy(c => c.Name, StringComparer.Ordinal)
            .Select(c => c.Name.Length == 0 ? c.Value : $"{c.Name}={c.Value}"));
    }

    /// <summary>The Referer of the browser's default policy (strict-origin-when-cross-origin).</summary>
    internal static string? RefererOf(string documentUrl, string target)
    {
        if (!Uri.TryCreate(documentUrl, UriKind.Absolute, out Uri? source) || (source.Scheme != "http" && source.Scheme != "https"))
        {
            return null;
        }
        if (source.Scheme == "https" && new Uri(target).Scheme == "http")
        {
            return null;
        }
        return OriginOf(documentUrl) == OriginOf(target) ? documentUrl.Split('#', 2)[0] : OriginOf(documentUrl) + "/";
    }

    private static Answered? Kept(string url, string finalUrl, int status, string contentTypeHeader, byte[] data) =>
        status < 200 || status >= 300 || data.Length == 0 ? null : new Answered(url, finalUrl, status, contentTypeHeader, data);

    private static void Add(List<Answered> read, Answered? answer)
    {
        if (answer is not null)
        {
            read.Add(answer);
        }
    }

    private static async Task SendMissingAsync(VisionGate gate, List<ReadResource> resources)
    {
        if (resources.Count == 0)
        {
            return;
        }
        if (resources.Count > MaxResources)
        {
            throw new ArgumentException($"The page cites {resources.Count} resources, more than the {MaxResources} a check admits");
        }
        var byHash = new Dictionary<string, ReadResource>();
        foreach (ReadResource resource in resources)
        {
            if (resource.Data.Length > MaxResourceBytes)
            {
                throw new ResourceTooLargeException(resource.Url, resource.Data.Length, MaxResourceBytes);
            }
            byHash.TryAdd(resource.Sha256, resource);
        }
        foreach (string digest in await gate.DeclareResourcesAsync(byHash.Keys))
        {
            ReadResource resource = byHash[digest];
            await gate.SendResourceAsync(digest, resource.ContentType ?? UntypedBytes, resource.Data, resource.Url);
        }
    }

    private static JsonObject Cited(ReadResource resource)
    {
        var entry = new JsonObject { ["url"] = resource.Url, ["method"] = "GET", ["requestBodyHash"] = "", ["status"] = resource.Status };
        if (resource.ContentType is not null)
        {
            entry["contentType"] = resource.ContentType;
        }
        entry["sha256"] = resource.Sha256;
        return entry;
    }

    private static List<string> Strings(JsonNode? node) => node is JsonArray array ? array.Select(item => item!.GetValue<string>()).ToList() : [];

    // --- The launches ------------------------------------------------------------------------------------------------

    private static readonly TimeSpan ResultTimeout = TimeSpan.FromMinutes(15);
    private static readonly TimeSpan PollInterval = TimeSpan.FromSeconds(2);

    internal sealed record TakenPage(PageSnapshot Snapshot, List<ReadResource> Resources, List<string> Unreachable, JsonObject? Zones);

    internal static async Task<TakenPage> TakePageAsync(IPageDriver driver, IReadOnlyList<object> ignore, IReadOnlyList<object> check, Size? size)
    {
        await RequirePageAsync(driver);
        JsonObject? zones = await DesignateZonesAsync(driver, ignore, check, size);
        PageSnapshot snapshot = await TakeSnapshotAsync(driver);
        (List<ReadResource> resources, List<string> unreachable) = await ReadResourcesAsync(driver, snapshot.EngineStyles);
        return new TakenPage(snapshot, resources, unreachable, zones);
    }

    internal static string CommitUrl(LaunchResult result, string commit)
    {
        string suffix = $"/comparisons/{result.LaunchId}";
        if (!result.ComparisonUrl.EndsWith(suffix, StringComparison.Ordinal))
        {
            throw new InvalidOperationException($"Delta-QA gave launch {result.LaunchId} the comparison address {result.ComparisonUrl}, not <app>{suffix}: "
                                                + $"the SDK cannot compose the link of commit {commit}");
        }
        return $"{result.ComparisonUrl[..^suffix.Length]}/ci/commit/{Uri.EscapeDataString(commit)}";
    }

    private static void RequireSizes(IReadOnlyList<Size> sizes)
    {
        if (sizes.Count == 0)
        {
            throw new ArgumentException("sizes is empty: declare at least one size, or leave sizes out to take the page at its own size");
        }
        var seen = new HashSet<Size>();
        foreach (Size size in sizes)
        {
            if (size.Width <= 0 || size.Height <= 0)
            {
                throw new ArgumentException($"A size is two whole numbers of CSS points above 0, got {size}");
            }
            if (!seen.Add(size))
            {
                throw new ArgumentException($"The size {size} is declared twice: each size is one launch");
            }
        }
    }

    /// <summary>The launches of a Vision test: one per size, the page at its own size when none is declared.</summary>
    internal sealed class Launches
    {
        private readonly VisionGate _gate;
        private readonly List<(Size Size, string LaunchId)> _launches;
        private readonly bool _resizes;

        private Launches(VisionGate gate, List<(Size, string)> launches, bool resizes)
        {
            _gate = gate;
            _launches = launches;
            _resizes = resizes;
        }

        internal static async Task<Launches> OpenAsync(VisionGate gate, IPageDriver driver, JsonObject request, IReadOnlyList<Size>? sizes)
        {
            if (sizes is not null)
            {
                RequireSizes(sizes);
            }
            JsonObject environment = await ReadEnvironmentAsync(driver);
            var sent = (JsonObject)request.DeepClone();
            if (sent["baseBranch"] is null || sent["baseBranch"]!.GetValue<string>() == sent["branch"]?.GetValue<string>())
            {
                sent.Remove("baseBranch");
            }
            var launches = new List<(Size, string)>();
            foreach (Size size in sizes ?? [new Size(environment["width"]!.GetValue<int>(), environment["height"]!.GetValue<int>())])
            {
                var opening = (JsonObject)sent.DeepClone();
                var at = (JsonObject)environment.DeepClone();
                at["width"] = size.Width;
                at["height"] = size.Height;
                opening["environment"] = at;
                launches.Add((size, (await gate.OpenLaunchAsync(opening))["launchId"]!.GetValue<string>()));
            }
            return new Launches(gate, launches, sizes is not null);
        }

        internal async Task<List<SentCheck>> CheckAsync(IPageDriver driver, string name, IReadOnlyList<object> ignore, IReadOnlyList<object> check)
        {
            var taken = new List<TakenPage>();
            if (_resizes)
            {
                Size before = await driver.ViewportAsync();
                try
                {
                    foreach ((Size size, _) in _launches)
                    {
                        await driver.ResizeAsync(size);
                        taken.Add(await TakePageAsync(driver, ignore, check, size));
                    }
                }
                finally
                {
                    await driver.ResizeAsync(before);
                }
            }
            else
            {
                taken.Add(await TakePageAsync(driver, ignore, check, null));
            }
            var unique = new Dictionary<string, ReadResource>();
            foreach (ReadResource resource in taken.SelectMany(page => page.Resources))
            {
                unique.TryAdd(resource.Sha256, resource);
            }
            await SendMissingAsync(_gate, unique.Values.ToList());
            var sent = new List<SentCheck>();
            for (int at = 0; at < _launches.Count; at++)
            {
                TakenPage page = taken[at];
                var request = new JsonObject
                {
                    ["name"] = name,
                    ["url"] = page.Snapshot.Url,
                    ["title"] = page.Snapshot.Title,
                    ["html"] = page.Snapshot.Html,
                    ["engineStyles"] = page.Snapshot.EngineStyles,
                    ["resources"] = new JsonArray(page.Resources.Select(r => (JsonNode?)Cited(r)).ToArray()),
                };
                if (page.Zones is not null)
                {
                    request["zones"] = page.Zones;
                }
                JsonNode added = await _gate.AddCheckAsync(_launches[at].LaunchId, request);
                sent.Add(new SentCheck(_launches[at].Size, added["step"]!.GetValue<int>(), page.Snapshot.UnreadableCanvases, page.Unreachable));
            }
            return sent;
        }

        internal async Task<List<LaunchResult>> CloseAsync()
        {
            foreach ((_, string launchId) in _launches)
            {
                try
                {
                    await _gate.CloseLaunchAsync(launchId);
                }
                catch (DeltaQaApiException refused) when (refused.Code == "LAUNCH_CLOSED")
                {
                    // Closed by the server, left without a check for its delay, and compared the same way.
                }
            }
            var results = new List<LaunchResult>();
            foreach ((Size size, string launchId) in _launches)
            {
                JsonNode read = await WaitForResultAsync(launchId);
                results.Add(new LaunchResult(size, launchId, read["result"]!.GetValue<string>(), read["isNew"]?.GetValue<bool>() == true,
                                             read["comparisonUrl"]!.GetValue<string>()));
            }
            return results;
        }

        private async Task<JsonNode> WaitForResultAsync(string launchId)
        {
            DateTime deadline = DateTime.UtcNow + ResultTimeout;
            string? last = null;
            while (true)
            {
                TimeSpan remaining = deadline - DateTime.UtcNow;
                if (remaining <= TimeSpan.Zero)
                {
                    throw new LaunchResultTimeoutException(launchId, ResultTimeout, last);
                }
                JsonNode read = await _gate.ReadLaunchAsync(launchId, remaining);
                last = read["result"]!.GetValue<string>();
                if (last != "RUNNING")
                {
                    return read;
                }
                TimeSpan left = deadline - DateTime.UtcNow;
                await Task.Delay(left < PollInterval ? (left > TimeSpan.Zero ? left : TimeSpan.Zero) : PollInterval);
            }
        }
    }
}
