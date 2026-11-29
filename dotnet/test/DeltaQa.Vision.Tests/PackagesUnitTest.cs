using Xunit;

namespace DeltaQa.Vision.Tests;

/// <summary>What each package pulls into a test: Selenium only with the Selenium adapter, Playwright only with the Playwright one.</summary>
public sealed class PackagesUnitTest
{
    private static List<string> ReferencedBy(Type type) => type.Assembly.GetReferencedAssemblies().Select(name => name.Name!).ToList();

    [Fact]
    public void ThePartEveryAdapterSharesNamesNoFramework()
    {
        Assert.Equal("DeltaQa.Vision.Core", typeof(VisionSettings).Assembly.GetName().Name);
        Assert.DoesNotContain("Selenium.WebDriver", ReferencedBy(typeof(VisionSettings)));
        Assert.DoesNotContain("Microsoft.Playwright", ReferencedBy(typeof(VisionSettings)));
    }

    [Fact]
    public void APlaywrightTestPullsNoSelenium()
    {
        List<string> referenced = ReferencedBy(typeof(PlaywrightVision));
        Assert.Contains("Microsoft.Playwright", referenced);
        Assert.Contains("DeltaQa.Vision.Core", referenced);
        Assert.DoesNotContain("Selenium.WebDriver", referenced);
        Assert.DoesNotContain("DeltaQa.Vision", referenced);
    }

    [Fact]
    public void ASeleniumTestPullsNoPlaywright()
    {
        List<string> referenced = ReferencedBy(typeof(Vision));
        Assert.Contains("Selenium.WebDriver", referenced);
        Assert.DoesNotContain("Microsoft.Playwright", referenced);
    }
}
