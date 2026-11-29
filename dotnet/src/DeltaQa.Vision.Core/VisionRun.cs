using System.Collections;
using System.Text.Json.Nodes;

namespace DeltaQa.Vision;

/// <summary>
/// An open Vision test, whatever the framework of its page: its checks, then its close, which waits for the verdict and
/// throws when a launch is not passed. Each adapter shows it to the test in its framework's own way — VisionTest on
/// Selenium, PlaywrightVisionTest on Playwright.
/// </summary>
internal sealed class VisionRun
{
    private static readonly HashSet<string> Passing = ["NEW", "PASSED"];
    private readonly IPageDriver _driver;
    private readonly Relay.Launches _launches;
    private readonly string _name;
    private readonly string _commit;
    private readonly HashSet<string> _names = [];
    private VisionResults? _closed;
    private Exception? _failure;

    private VisionRun(IPageDriver driver, Relay.Launches launches, string name, string commit)
    {
        _driver = driver;
        _launches = launches;
        _name = name;
        _commit = commit;
    }

    /// <summary>The variables of the process, where the key and the server are read when the test gives none.</summary>
    internal static IReadOnlyDictionary<string, string> ProcessEnvironment() =>
        Environment.GetEnvironmentVariables().Cast<DictionaryEntry>().ToDictionary(e => (string)e.Key, e => (string)e.Value!);

    /// <summary>Opens the launches of a Vision test on the page: one per size, the page at its own size when none is declared.</summary>
    internal static async Task<VisionRun> OpenAsync(IPageDriver page, VisionSettings settings, IReadOnlyDictionary<string, string> env)
    {
        VisionGate gate = VisionGate.FromEnvironment(env);
        var request = new JsonObject();
        if (settings.App is not null)
        {
            request["appName"] = settings.App;
        }
        request["testKey"] = settings.Id;
        request["testName"] = settings.Name;
        request["commit"] = settings.Commit;
        foreach ((string key, string? value) in new[] { ("tag", settings.Tag), ("branch", settings.Branch), ("baseBranch", settings.BaseBranch) })
        {
            if (value is not null)
            {
                request[key] = value;
            }
        }
        request["saveNewTests"] = settings.SaveNewTests;
        return new VisionRun(page, await Relay.Launches.OpenAsync(gate, page, request, settings.Sizes), settings.Name, settings.Commit);
    }

    internal bool IsClosed => _closed is not null || _failure is not null;

    internal async Task<VisionCheck> CheckAsync(string name, CheckSettings? settings)
    {
        if (string.IsNullOrEmpty(name))
        {
            throw new ArgumentException("A check of the Vision API needs its name, a text that is not empty");
        }
        if (IsClosed)
        {
            throw new InvalidOperationException("check after close: this Vision test is closed — open another one");
        }
        if (!_names.Add(name))
        {
            throw new DuplicateCheckNameException(name);
        }
        settings ??= new CheckSettings();
        IReadOnlyList<object> region = settings.Region is null ? [] : [settings.Region];
        return new VisionCheck(name, await _launches.CheckAsync(_driver, name, settings.Ignore, region));
    }

    /// <summary>Closes the launches and waits for their verdict; a second call gives the same results, or throws the same failure.</summary>
    internal async Task<VisionResults> CloseAsync()
    {
        if (_failure is not null)
        {
            throw _failure;
        }
        if (_closed is not null)
        {
            return _closed;
        }
        List<LaunchResult> read;
        try
        {
            read = await _launches.CloseAsync();
        }
        catch (Exception e)
        {
            _failure = e; // the failure of the close is kept for a second call, then thrown again
            throw;
        }
        var results = new VisionResults(_name, _commit, Relay.CommitUrl(read[0], _commit), read);
        if (read.Any(launch => !Passing.Contains(launch.Result)))
        {
            _failure = new VisionTestFailedException(results);
            throw _failure;
        }
        _closed = results;
        return results;
    }
}
