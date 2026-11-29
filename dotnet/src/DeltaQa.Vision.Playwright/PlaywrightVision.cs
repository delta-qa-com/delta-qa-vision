using Microsoft.Playwright;

namespace DeltaQa.Vision;

/// <summary>
/// Delta-QA Vision on the page of a Playwright test, in Chrome, Chromium or Edge — the same settings, checks and verdict as
/// on Selenium, asynchronous as Playwright is. A package of its own: a Playwright test pulls neither Selenium nor its adapter.
/// </summary>
public static class PlaywrightVision
{
    /// <summary>Opens a Vision test on the page of a Playwright test, reading the key and the server from the environment.</summary>
    /// <exception cref="UnsupportedBrowserException">The browser is not Chrome, Chromium or Edge: no launch is opened.</exception>
    /// <exception cref="DeltaQaConfigurationException">A variable is missing or wrong; the error names it.</exception>
    public static Task<PlaywrightVisionTest> OpenAsync(IPage page, VisionSettings settings) => OpenAsync(page, settings, VisionRun.ProcessEnvironment());

    /// <summary>Opens a Vision test on the page of a Playwright test: one launch per size, the page at its own size when none is declared.</summary>
    public static async Task<PlaywrightVisionTest> OpenAsync(IPage page, VisionSettings settings, IReadOnlyDictionary<string, string> env)
    {
        ArgumentNullException.ThrowIfNull(page);
        ArgumentNullException.ThrowIfNull(settings);
        return new PlaywrightVisionTest(await VisionRun.OpenAsync(new PlaywrightPageDriver(page), settings, env));
    }
}

/// <summary>
/// An open Vision test on a Playwright page: its checks, then its close, which waits for the verdict and throws when a
/// launch is not passed. Never disposable: a close in an await using block would wait for the verdict and could throw over
/// the test's own failure.
/// </summary>
public sealed class PlaywrightVisionTest
{
    private readonly VisionRun _run;

    internal PlaywrightVisionTest(VisionRun run)
    {
        _run = run;
    }

    public bool IsClosed => _run.IsClosed;

    /// <summary>Sends the page as the test sees it now; a zone is a CSS selector, an <see cref="ILocator"/> or an <see cref="IElementHandle"/> of the page.</summary>
    public Task<VisionCheck> CheckAsync(string name, CheckSettings? settings = null) => _run.CheckAsync(name, settings);

    /// <summary>Closes the launches and waits for their verdict; a second call gives the same results, or throws the same failure.</summary>
    /// <exception cref="VisionTestFailedException">Delta-QA decided a launch UNRESOLVED, REJECTED or FAILED.</exception>
    public Task<VisionResults> CloseAsync() => _run.CloseAsync();
}
