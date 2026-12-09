using System.Collections;
using System.Text.Json.Nodes;

namespace DeltaQa.Vision;

/// <summary>
/// A Vision test, whatever the framework of its page: its settings, kept, and its checks, each sent alone. Nothing is
/// opened on Delta-QA and nothing is closed: the last step of the CI reads the result of the commit. Each adapter shows it
/// to the test in its framework's own way — VisionTest on Selenium, PlaywrightVisionTest on Playwright.
/// </summary>
internal sealed class VisionRun
{
    private readonly IPageDriver _driver;
    private readonly Relay.Checks _checks;

    private VisionRun(IPageDriver driver, Relay.Checks checks)
    {
        _driver = driver;
        _checks = checks;
    }

    /// <summary>The variables of the process, where the key and the server are read when the test gives none.</summary>
    internal static IReadOnlyDictionary<string, string> ProcessEnvironment() =>
        Environment.GetEnvironmentVariables().Cast<DictionaryEntry>().ToDictionary(e => (string)e.Key, e => (string)e.Value!);

    /// <summary>
    /// A Vision test on the page: the key and the server read, the browser and its environment read in the page — no request
    /// is sent to Delta-QA. One check per size at each check, the page at its own size when none is declared.
    /// </summary>
    internal static async Task<VisionRun> OpenAsync(IPageDriver page, VisionSettings settings, IReadOnlyDictionary<string, string> env)
    {
        VisionGate gate = VisionGate.FromEnvironment(env);
        var test = new JsonObject();
        if (settings.App is not null)
        {
            test["appName"] = settings.App;
        }
        test["testKey"] = settings.Id;
        test["testName"] = settings.Name;
        test["commit"] = settings.Commit;
        test["branch"] = settings.Branch;
        foreach ((string key, string? value) in new[] { ("tag", settings.Tag), ("baseBranch", settings.BaseBranch) })
        {
            if (value is not null)
            {
                test[key] = value;
            }
        }
        return new VisionRun(page, await Relay.Checks.OpenAsync(gate, page, test, settings.Sizes));
    }

    /// <summary>
    /// Takes the page and sends it as a check, one per size; Delta-QA compares it in the background. A name sent again in the
    /// test is sent again: the last check of a name replaces the former one.
    /// </summary>
    internal async Task<VisionCheck> CheckAsync(string name, CheckSettings? settings)
    {
        if (string.IsNullOrEmpty(name))
        {
            throw new ArgumentException("A check of the Vision API needs its name, a text that is not empty: the name alone pairs a check with its reference");
        }
        settings ??= new CheckSettings();
        IReadOnlyList<object> region = settings.Region is null ? [] : [settings.Region];
        return new VisionCheck(name, await _checks.SendAsync(_driver, name, settings.Ignore, region));
    }
}
