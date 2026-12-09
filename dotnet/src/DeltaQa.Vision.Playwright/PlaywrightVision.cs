using Microsoft.Playwright;

namespace DeltaQa.Vision;

/// <summary>
/// Delta-QA Vision on the page of a Playwright test, in Chrome, Chromium or Edge — the same settings and checks as on
/// Selenium, asynchronous as Playwright is. A package of its own: a Playwright test pulls neither Selenium nor its adapter.
/// </summary>
public static class PlaywrightVision
{
    /// <summary>Opens a Vision test on the page of a Playwright test, reading the key and the server from the environment.</summary>
    /// <exception cref="UnsupportedBrowserException">The browser is not Chrome, Chromium or Edge.</exception>
    /// <exception cref="DeltaQaConfigurationException">A variable is missing or wrong; the error names it.</exception>
    public static Task<PlaywrightVisionTest> OpenAsync(IPage page, VisionSettings settings) => OpenAsync(page, settings, VisionRun.ProcessEnvironment());

    /// <summary>
    /// Opens a Vision test on the page of a Playwright test: its settings are kept, nothing is sent to Delta-QA. One check
    /// per size at each check, the page at its own size when none is declared.
    /// </summary>
    public static async Task<PlaywrightVisionTest> OpenAsync(IPage page, VisionSettings settings, IReadOnlyDictionary<string, string> env)
    {
        ArgumentNullException.ThrowIfNull(page);
        ArgumentNullException.ThrowIfNull(settings);
        return new PlaywrightVisionTest(await VisionRun.OpenAsync(new PlaywrightPageDriver(page), settings, env));
    }
}

/// <summary>
/// A Vision test on a Playwright page: its checks, each sent alone and compared by Delta-QA in the background. Nothing to
/// close: the last step of the CI reads the result of the commit.
/// </summary>
public sealed class PlaywrightVisionTest
{
    private readonly VisionRun _run;

    internal PlaywrightVisionTest(VisionRun run)
    {
        _run = run;
    }

    /// <summary>Sends the page as the test sees it now, under its name; a zone is a CSS selector, an <see cref="ILocator"/> or an <see cref="IElementHandle"/> of the page.</summary>
    public Task<VisionCheck> CheckAsync(string name, CheckSettings? settings = null) => _run.CheckAsync(name, settings);
}
