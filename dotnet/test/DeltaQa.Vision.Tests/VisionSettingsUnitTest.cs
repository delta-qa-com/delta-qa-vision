using Xunit;

namespace DeltaQa.Vision.Tests;

/// <summary>The settings of a Vision test refuse what Delta-QA would refuse, before anything is sent.</summary>
public sealed class VisionSettingsUnitTest
{
    [Theory]
    [InlineData(null, "got null")]
    [InlineData("", "got an empty text")]
    public void ABranchAbsentOrEmptyIsRefusedNamingTheSetting(string? branch, string got)
    {
        var refused = Assert.Throws<ArgumentException>(() => new VisionSettings("cart", "Cart", "c0ffee", branch!));
        Assert.Contains("The setting Branch of a Vision test is required", refused.Message);
        Assert.Contains(got, refused.Message);
    }

    [Fact]
    public void TheBranchIsKeptAsTheCiGivesIt() =>
        Assert.Equal("feature/cart", new VisionSettings("cart", "Cart", "c0ffee", "feature/cart").Branch);
}
