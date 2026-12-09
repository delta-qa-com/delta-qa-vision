using OpenQA.Selenium;

namespace DeltaQa.Vision;

/// <summary>Delta-QA Vision for .NET: a Selenium test (Chrome, Chromium, Edge) sends its pages to Delta-QA, each as a check.</summary>
public static class Vision
{
    /// <summary>Opens a Vision test on the page of a Selenium test, reading the key and the server from the environment.</summary>
    public static VisionTest Open(IWebDriver driver, VisionSettings settings) => Open(driver, settings, VisionRun.ProcessEnvironment());

    /// <summary>
    /// Opens a Vision test on the page of a Selenium test: its settings are kept, nothing is sent to Delta-QA. One check per
    /// size at each check, the page at its own size when none is declared.
    /// </summary>
    public static VisionTest Open(IWebDriver driver, VisionSettings settings, IReadOnlyDictionary<string, string> env)
    {
        ArgumentNullException.ThrowIfNull(driver);
        ArgumentNullException.ThrowIfNull(settings);
        return new(VisionTest.Wait(() => VisionRun.OpenAsync(new SeleniumPageDriver(driver), settings, env)));
    }
}

/// <summary>
/// A Vision test: its checks, each sent alone and compared by Delta-QA in the background. Nothing to close: the last step
/// of the CI reads the result of the commit.
/// </summary>
public sealed class VisionTest
{
    private readonly VisionRun _run;

    internal VisionTest(VisionRun run)
    {
        _run = run;
    }

    /// <summary>Sends the page as the test sees it now, under its name; a zone is a CSS selector, a <see cref="By"/> or an <see cref="IWebElement"/>.</summary>
    public VisionCheck Check(string name, CheckSettings? settings = null) => Wait(() => _run.CheckAsync(name, settings));

    /// <summary>
    /// Waits for a step of the relay, as a Selenium test calls it: the step runs on the thread pool, out of any
    /// synchronization context of the test, so that its wait never holds the thread it needs; its failure is thrown as it is.
    /// </summary>
    internal static T Wait<T>(Func<Task<T>> step) => Task.Run(step).GetAwaiter().GetResult();
}
