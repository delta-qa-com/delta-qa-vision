namespace DeltaQa.Vision;

/// <summary>The environment does not let the SDK reach Delta-QA: a variable is missing or wrong — named, never its value.</summary>
public sealed class DeltaQaConfigurationException(string message, string variable) : Exception(message)
{
    public string Variable { get; } = variable;
}

/// <summary>A refusal answered by Delta-QA, or an answer the SDK cannot read: its code, and the ticket to quote. Never the API key.</summary>
public sealed class DeltaQaApiException(string message, int status, string? code = null, string? ticket = null) : Exception(message)
{
    public int Status { get; } = status;
    public string? Code { get; } = code;
    public string? Ticket { get; } = ticket;
}

/// <summary>Delta-QA could not be reached: no answer came, the network said why (its cause).</summary>
public sealed class DeltaQaUnreachableException(string message, Exception cause) : Exception(message, cause);

/// <summary>A resource the page cites could not be read, for another reason than the network: nothing is sent.</summary>
public sealed class ResourceUnreadableException(string url, string reason, Exception? cause = null)
    : Exception($"The resource {url} could not be read: {reason}", cause)
{
    public string Url { get; } = url;
}

/// <summary>A resource is larger than Delta-QA admits in a check: nothing is sent.</summary>
public sealed class ResourceTooLargeException(string url, long size, long limit)
    : Exception($"The resource {url} weighs {size} bytes, more than the {limit} bytes Delta-QA admits");

/// <summary>A zone of a check designates no element of the page: nothing is sent.</summary>
public sealed class ZoneNotFoundException(string kind, string zone, string? size)
    : Exception($"The zone to {kind} {zone} designates no element of the page" + (size is null ? "" : $" at the size {size}"));

/// <summary>The browser of the test is not at a device pixel ratio of 1, the only one Delta-QA compares pages at: nothing is sent.</summary>
public sealed class UnsupportedDensityException(double devicePixelRatio)
    : Exception($"The browser of the test is at the screen density {devicePixelRatio}: Delta-QA compares pages at a device pixel ratio of 1 only"
                + " — give the browser --force-device-scale-factor=1");

/// <summary>The browser of the test is not Chrome, Chromium or Edge, the only browsers the SDK captures the page in: nothing is sent.</summary>
public sealed class UnsupportedBrowserException(string browser)
    : Exception($"Delta-QA Vision captures the page in Chrome, Chromium or Edge. This test runs in {browser}: run it under Chrome.")
{
    public const string ErrorCode = "DELTAQA_UNSUPPORTED_BROWSER";
}

/// <summary>A document of the page was still being received at the page load timeout of the test.</summary>
internal sealed class DocumentStillReceivingException(string documentUrl, string message, Exception? cause = null) : Exception(message, cause)
{
    public string DocumentUrl { get; } = documentUrl;
}
