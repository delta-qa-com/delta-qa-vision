using OpenQA.Selenium;

namespace DeltaQa.Vision;

/// <summary>Delta-QA Vision for .NET: a Selenium test (Chrome, Chromium, Edge) sends its pages to Delta-QA and reads the verdict.</summary>
public static class Vision
{
    /// <summary>Opens a Vision test on the page of a Selenium test, reading the key and the server from the environment.</summary>
    public static VisionTest Open(IWebDriver driver, VisionSettings settings) => Open(driver, settings, VisionRun.ProcessEnvironment());

    /// <summary>Opens a Vision test on the page of a Selenium test: one launch per size, the page at its own size when none is declared.</summary>
    public static VisionTest Open(IWebDriver driver, VisionSettings settings, IReadOnlyDictionary<string, string> env) =>
        new(VisionTest.Wait(() => VisionRun.OpenAsync(new SeleniumPageDriver(driver), settings, env)));
}

/// <summary>
/// An open Vision test: its checks, then its close, which waits for the verdict and throws when a launch is not passed.
/// Never disposable: a close in a using block would wait for the verdict and could throw over the test's own failure.
/// </summary>
public sealed class VisionTest
{
    private readonly VisionRun _run;

    internal VisionTest(VisionRun run)
    {
        _run = run;
    }

    public bool IsClosed => _run.IsClosed;

    public VisionCheck Check(string name, CheckSettings? settings = null) => Wait(() => _run.CheckAsync(name, settings));

    /// <summary>Closes the launches and waits for their verdict; a second call gives the same results, or throws the same failure.</summary>
    public VisionResults Close() => Wait(_run.CloseAsync);

    /// <summary>
    /// Waits for a step of the relay, as a Selenium test calls it: the step runs on the thread pool, out of any
    /// synchronization context of the test, so that its wait never holds the thread it needs; its failure is thrown as it is.
    /// </summary>
    internal static T Wait<T>(Func<Task<T>> step) => Task.Run(step).GetAwaiter().GetResult();
}
