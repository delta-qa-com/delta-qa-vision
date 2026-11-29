using System.Text.Json.Nodes;

namespace DeltaQa.Vision;

/// <summary>A size of the page, in CSS points.</summary>
public readonly record struct Size(int Width, int Height)
{
    public override string ToString() => $"{Width}x{Height}";
}

/// <summary>A document of the page: its address, its depth (0 for the top one), and the adapter's own handle of it.</summary>
internal sealed record PageDocument(string Url, int Depth, object Handle);

/// <summary>A function the page evaluates: its parameters, then its body, which reads its arguments by them.</summary>
internal sealed record PageFunction(IReadOnlyList<string> Params, string Body);

/// <summary>
/// A session of Chromium's protocol on the page. The relay disposes every session it opens, once done with it: an adapter
/// that opened the session for the call detaches it there; an adapter that lends a session it does not own keeps the
/// default, which does nothing.
/// </summary>
internal interface ICdpSession : IAsyncDisposable
{
    Task<JsonNode> SendAsync(string method, JsonObject parameters);

    ValueTask IAsyncDisposable.DisposeAsync() => ValueTask.CompletedTask;
}

/// <summary>
/// The port of the relay to the browser of a test: what an adapter of a test framework gives so that the relay takes the
/// page — the same port as the JavaScript SDK's (src/core/driver.ts). The relay decides every step; an adapter only carries
/// them, so that two SDKs send the same files for the same page. Values cross it as JSON. Every call is asynchronous, as
/// the port of the JavaScript SDK: an adapter of a synchronous framework answers with a task already completed.
/// </summary>
internal interface IPageDriver
{
    Task<(bool Chromium, string Name)> BrowserAsync();

    Task<string> UrlAsync();

    Task<string> TitleAsync();

    /// <summary>The top document first, then each frame that received a document, each with its depth.</summary>
    Task<List<PageDocument>> DocumentsAsync();

    Task<JsonNode?> EvaluateAsync(PageDocument document, PageFunction function, JsonArray args);

    /// <summary>The live tag of a frame in its parent document, held until <see cref="ReleaseAsync"/>.</summary>
    Task<object> HostOfAsync(PageDocument document);

    Task<JsonNode?> EvaluateOnAsync(object element, PageFunction function, JsonArray args);

    /// <summary>Lets go of an element <see cref="HostOfAsync"/> gave: the relay calls it once for each, on every path.</summary>
    Task ReleaseAsync(object element);

    /// <summary>Waits until the document is received, within the page load timeout of the test.</summary>
    Task DocumentReceivedAsync(PageDocument document);

    /// <summary>A session of Chromium's protocol on the target of the page — the top document's, never a frame's. The caller disposes it.</summary>
    Task<ICdpSession> OpenCdpAsync();

    Task<Size> ViewportAsync();

    /// <summary>Resizes the page and waits for its resize event, at most <see cref="ResizeWait.Timeout"/>; its listener is taken off on every path.</summary>
    Task ResizeAsync(Size size);

    /// <summary>The zone as the test wrote it, and one selector set per element it designates (null for an element of a frame).</summary>
    Task<(string Described, JsonArray Sets)> ZoneSelectorSetsAsync(object zone, string kind, PageFunction function);

    /// <summary>The page changed under the call: its document was replaced, its frame left the page, its element died.</summary>
    bool IsPageChanging(Exception error);
}

/// <summary>
/// The wait for the page's resize event once an adapter resized it, the same for every adapter: one listener, put on the
/// page before the resize, read until it heard its event or the wait ran out, then taken off.
/// </summary>
internal static class ResizeWait
{
    /// <summary>The longest wait for the page's resize event once the page is resized.</summary>
    internal static readonly TimeSpan Timeout = TimeSpan.FromSeconds(10);

    /// <summary>Listens once for the page's next resize event; <see cref="Unlisten"/> takes the listener off, whether its event came or not.</summary>
    internal const string Listen = "const listening = { fired: false }; listening.listener = () => { listening.fired = true; };"
                                   + " window.addEventListener('resize', listening.listener, { once: true }); window.__deltaQaResized = listening;";

    /// <summary>An expression: true once the listener heard its event.</summary>
    internal const string Fired = "window.__deltaQaResized.fired === true";

    internal const string Unlisten = "window.removeEventListener('resize', window.__deltaQaResized.listener); delete window.__deltaQaResized;";

    internal static InvalidOperationException TimedOut(Size size, Exception? cause = null) =>
        new($"The page gave no resize event within {Timeout.TotalSeconds:0} s of being resized to {size} CSS points: its layout at that size could not be taken", cause);
}
