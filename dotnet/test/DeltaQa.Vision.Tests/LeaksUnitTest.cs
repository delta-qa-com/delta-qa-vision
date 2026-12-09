using System.Text.Json.Nodes;
using Xunit;

namespace DeltaQa.Vision.Tests;

/// <summary>
/// What the relay gives back on every path, a failure halfway included: the notes erased, the frame marks taken off, the
/// frame tags released, the sessions of Chromium's protocol disposed, the read of a body stopped past the limit. A page of two documents, played by
/// a fake adapter that names each call of the capture script.
/// </summary>
public sealed class LeaksUnitTest
{
    [Fact]
    public async Task ANoteThatFailsInAFrameErasesTheNoteWrittenInTheTopDocument()
    {
        var page = new FakePage { Failing = { ["note frame"] = "note refused" } };

        Assert.Equal("note refused", (await Assert.ThrowsAsync<InvalidOperationException>(() => Relay.TakeSnapshotAsync(page))).Message);

        int noted = page.Calls.IndexOf("note frame");
        Assert.True(noted >= 0 && page.Calls.IndexOf("eraseNotes top") > noted, string.Join(", ", page.Calls));
        Assert.Equal(1, page.DisposedSessions);
    }

    [Fact]
    public async Task AFailedTakeReleasesTheContextsDisposesTheSessionAndErasesTheNotes()
    {
        var page = new FakePage { Failing = { ["serialize top"] = "page unreadable" } };

        Assert.Equal("page unreadable", (await Assert.ThrowsAsync<InvalidOperationException>(() => Relay.TakeSnapshotAsync(page))).Message);

        Assert.Contains("unmarkFrame", page.Calls);
        Assert.Equal(page.Hosts, page.Released);
        Assert.Contains("eraseNotes top", page.Calls);
        Assert.Contains("eraseNotes frame", page.Calls);
        Assert.Contains("Runtime.releaseObjectGroup", page.Calls);
        Assert.Equal(1, page.DisposedSessions);
    }

    [Fact]
    public async Task AFailureToEraseTheNotesIsThrownWithTheFailureOfTheTake()
    {
        var page = new FakePage { Failing = { ["serialize top"] = "page unreadable", ["eraseNotes top"] = "erase refused" } };

        var thrown = await Assert.ThrowsAsync<AggregateException>(() => Relay.TakeSnapshotAsync(page));

        Assert.Equal(["page unreadable", "erase refused"], thrown.InnerExceptions.Select(e => e.Message));
    }

    [Fact]
    public async Task APageTakenTakesTheMarksOffReleasesTheFrameTagsAndDisposesTheOneSessionItOpened()
    {
        var page = new FakePage();

        Relay.PageSnapshot taken = await Relay.TakeSnapshotAsync(page);

        Assert.Equal("<html>top</html>", taken.Html);
        Assert.Contains("unmarkFrame", page.Calls);
        Assert.Single(page.Hosts);
        Assert.Equal(page.Hosts, page.Released);
        Assert.Contains("eraseNotes frame", page.Calls);
        Assert.Equal(1, page.OpenedSessions);
        Assert.Equal(1, page.DisposedSessions);
    }

    [Fact]
    public async Task TheReadOfTheResourcesDisposesItsSessionReadOrFailed()
    {
        var read = new FakePage();
        await Relay.ReadResourcesAsync(read, "");
        Assert.Equal(1, read.OpenedSessions);
        Assert.Equal(1, read.DisposedSessions);

        var failed = new FakePage { Failing = { ["cited top"] = "cited refused" } };
        Assert.Equal("cited refused", (await Assert.ThrowsAsync<InvalidOperationException>(() => Relay.ReadResourcesAsync(failed, ""))).Message);
        Assert.Equal(1, failed.DisposedSessions);
    }

    [Fact]
    public async Task ABodyLargerThanTheLimitIsRefusedWhileItIsReadTheReadStoppedJustPastTheLimit()
    {
        var body = new Endless(long.MaxValue);

        var refused = await Assert.ThrowsAsync<ResourceTooLargeException>(() => Relay.BoundedAsync("https://cdn.example/huge.bin", body, CancellationToken.None));

        Assert.Contains("https://cdn.example/huge.bin", refused.Message);
        Assert.InRange(body.Served, Relay.MaxResourceBytes + 1L, Relay.MaxResourceBytes + 128L * 1024);
        Assert.True(body.Disposed);
    }

    [Fact]
    public async Task ABodyAtTheLimitIsReadWhole()
    {
        Assert.Equal(Relay.MaxResourceBytes, (await Relay.BoundedAsync("https://cdn.example/max.bin", new Endless(Relay.MaxResourceBytes), CancellationToken.None)).Length);
    }

    [Fact]
    public async Task AFrameWhoseMarkFailsIsReleasedAndNotLeftMarked()
    {
        var page = new FakePage { Failing = { ["markFrame"] = "mark refused" } };

        Assert.Equal("mark refused", (await Assert.ThrowsAsync<InvalidOperationException>(() => Relay.TakeSnapshotAsync(page))).Message);

        Assert.DoesNotContain("unmarkFrame", page.Calls);
        Assert.Single(page.Hosts);
        Assert.Equal(page.Hosts, page.Released);
        Assert.Equal(1, page.DisposedSessions);
    }

    /// <summary>A body that ends at size: it counts what it served.</summary>
    private sealed class Endless(long size) : Stream
    {
        internal long Served { get; private set; }

        internal bool Disposed { get; private set; }

        public override bool CanRead => true;

        public override bool CanSeek => false;

        public override bool CanWrite => false;

        public override long Length => throw new NotSupportedException();

        public override long Position { get => Served; set => throw new NotSupportedException(); }

        public override int Read(byte[] buffer, int offset, int count)
        {
            int served = (int)Math.Min(count, size - Served);
            Served += served;
            return served;
        }

        public override void Flush()
        {
        }

        public override long Seek(long offset, SeekOrigin origin) => throw new NotSupportedException();

        public override void SetLength(long value) => throw new NotSupportedException();

        public override void Write(byte[] buffer, int offset, int count) => throw new NotSupportedException();

        protected override void Dispose(bool disposing)
        {
            Disposed = true;
            base.Dispose(disposing);
        }
    }

    /// <summary>
    /// A page of a top document and one frame. Each call of the capture script is recorded as "function document"; a call
    /// named in Failing throws its message.
    /// </summary>
    internal sealed class FakePage : IPageDriver
    {
        internal List<string> Calls { get; } = [];

        internal Dictionary<string, string> Failing { get; } = [];

        internal int OpenedSessions { get; private set; }

        internal int DisposedSessions { get; set; }

        /// <summary>The frame tags handed to the relay, then those it released, in order.</summary>
        internal List<object> Hosts { get; } = [];

        internal List<object> Released { get; } = [];

        public Task<(bool Chromium, string Name)> BrowserAsync() => Task.FromResult((true, "chromium"));

        public Task<string> UrlAsync() => Task.FromResult("https://shop.example/");

        public Task<string> TitleAsync() => Task.FromResult("Shop");

        public Task<List<PageDocument>> DocumentsAsync() =>
            Task.FromResult<List<PageDocument>>([new("https://shop.example/", 0, "top"), new("https://widget.example/", 1, "frame")]);

        public Task<JsonNode?> EvaluateAsync(PageDocument document, PageFunction function, JsonArray args)
        {
            string name = NameOf(function);
            string call = $"{name} {document.Handle}";
            Calls.Add(call);
            Fail(call);
            Fail(name);
            return Task.FromResult<JsonNode?>(name switch
            {
                "serialize" => JsonValue.Create($"<html>{document.Handle}</html>"),
                "engineStyles" => JsonValue.Create(""),
                "note" => new JsonArray(),
                "cited" => new JsonObject { ["urls"] = new JsonArray(), ["origin"] = "https://shop.example", ["url"] = "https://shop.example/" },
                "headBytes" => JsonValue.Create(16),
                "environment" => new JsonObject
                {
                    ["userAgent"] = "Chrome/1", ["devicePixelRatio"] = 1.0, ["width"] = 1280.0, ["height"] = 720.0, ["language"] = "en-US",
                    ["timezone"] = "Europe/Paris", ["dark"] = false,
                },
                _ => null,
            });
        }

        public Task<object> HostOfAsync(PageDocument document)
        {
            var host = new object();
            Hosts.Add(host);
            return Task.FromResult(host);
        }

        public Task<JsonNode?> EvaluateOnAsync(object element, PageFunction function, JsonArray args)
        {
            string name = NameOf(function);
            Calls.Add(name);
            Fail(name);
            return Task.FromResult<JsonNode?>(null);
        }

        public Task ReleaseAsync(object element)
        {
            Released.Add(element);
            return Task.CompletedTask;
        }

        public Task DocumentReceivedAsync(PageDocument document) => Task.CompletedTask;

        public Task<ICdpSession> OpenCdpAsync()
        {
            OpenedSessions++;
            return Task.FromResult<ICdpSession>(new Session(this));
        }

        public Task<Size> ViewportAsync() => Task.FromResult(new Size(1280, 720));

        public Task ResizeAsync(Size size) => throw new NotSupportedException("not resized");

        public Task<(string Described, JsonArray Sets)> ZoneSelectorSetsAsync(object zone, string kind, PageFunction function) => throw new NotSupportedException("no zone");

        public bool IsPageChanging(Exception error) => false;

        private void Fail(string call)
        {
            if (Failing.TryGetValue(call, out string? message))
            {
                throw new InvalidOperationException(message);
            }
        }

        /// <summary>The function of the capture script a page function calls.</summary>
        private static string NameOf(PageFunction function)
        {
            const string Marker = "return DeltaQaCapture.";
            int start = function.Body.LastIndexOf(Marker, StringComparison.Ordinal) + Marker.Length;
            return function.Body[start..function.Body.IndexOf(".apply", start, StringComparison.Ordinal)];
        }

        private sealed class Session(FakePage page) : ICdpSession
        {
            public Task<JsonNode> SendAsync(string method, JsonObject parameters)
            {
                page.Calls.Add(method);
                return Task.FromResult<JsonNode>(method switch
                {
                    "Runtime.evaluate" => new JsonObject { ["result"] = new JsonObject { ["value"] = false } },
                    "Page.getResourceTree" => new JsonObject { ["frameTree"] = new JsonObject { ["frame"] = new JsonObject { ["id"] = "top" }, ["resources"] = new JsonArray() } },
                    _ => new JsonObject(),
                });
            }

            public ValueTask DisposeAsync()
            {
                page.DisposedSessions++;
                return ValueTask.CompletedTask;
            }
        }
    }
}
