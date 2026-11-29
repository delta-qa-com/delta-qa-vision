namespace DeltaQa.Vision;

/// <summary>A Vision test: its id (its reference across runs), its name, the commit it tests; its tag, branch and base branch.</summary>
public sealed record VisionSettings
{
    public VisionSettings(string id, string name, string commit)
    {
        Id = RequireText(id, nameof(Id));
        Name = RequireText(name, nameof(Name));
        Commit = RequireText(commit, nameof(Commit));
    }

    public string Id { get; }

    public string Name { get; }

    public string Commit { get; }

    private readonly string? _tag;

    public string? Tag { get => _tag; init => _tag = OptionalText(value, nameof(Tag)); }

    private readonly string? _branch;

    public string? Branch { get => _branch; init => _branch = OptionalText(value, nameof(Branch)); }

    private readonly string? _baseBranch;

    public string? BaseBranch { get => _baseBranch; init => _baseBranch = OptionalText(value, nameof(BaseBranch)); }

    private readonly string? _app;

    public string? App { get => _app; init => _app = OptionalText(value, nameof(App)); }

    /// <summary>One launch per size; none declared, the page is taken at its own size.</summary>
    public IReadOnlyList<Size>? Sizes { get; init; }

    public bool SaveNewTests { get; init; } = true;

    private static string RequireText(string value, string setting) =>
        string.IsNullOrEmpty(value) ? throw new ArgumentException($"The setting {setting} of a Vision test is a text that is not empty") : value;

    private static string? OptionalText(string? value, string setting) =>
        value is not null && value.Length == 0 ? throw new ArgumentException($"The setting {setting} of a Vision test is a text that is not empty, or null when there is none") : value;
}

/// <summary>
/// What a check leaves out (Ignore: zones) or looks at alone (Region: one zone). A zone is a CSS selector, or an element of
/// the test's framework: a By or an IWebElement on Selenium, an ILocator or an IElementHandle on Playwright.
/// </summary>
public sealed record CheckSettings
{
    public IReadOnlyList<object> Ignore { get; init; } = [];

    public object? Region { get; init; }
}

/// <summary>A check sent: one per size.</summary>
public sealed record SentCheck(Size Size, int Step, IReadOnlyList<string> UnreadableCanvases, IReadOnlyList<string> UnreachableResources);

/// <summary>A check of the test: its name, and what each size sent.</summary>
public sealed record VisionCheck(string Name, IReadOnlyList<SentCheck> Sizes);

/// <summary>The verdict of one launch.</summary>
public sealed record LaunchResult(Size Size, string LaunchId, string Result, bool IsNew, string ComparisonUrl);

/// <summary>The verdicts of a Vision test, and the link of its commit in Delta-QA.</summary>
public sealed record VisionResults(string TestName, string Commit, string CommitUrl, IReadOnlyList<LaunchResult> Launches);
