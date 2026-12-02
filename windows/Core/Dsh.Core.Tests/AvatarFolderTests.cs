using Dsh.Core;
using Xunit;

namespace Dsh.Core.Tests;

public sealed class AvatarFolderTests
{
    private static DshJsonValue FixtureValue(string file) =>
        Assert.IsType<DsbotApi.Result.Ok>(DsbotApi.ParseResponse(200, TestFixtures.DsbotText(file))).Value;

    [Fact]
    public void AvatarLibrary_MagicBytes_Crop_Limits_AndSharedEmptyFixture()
    {
        var png = new byte[] { 0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 1, 2 };
        var encoded = AvatarLibrary.EncodeDataUrl(png);
        Assert.True(encoded.Ok);
        Assert.Equal("image/png", encoded.Mime);
        Assert.StartsWith("data:image/png;base64,", encoded.DataUrl);

        var notImg = AvatarLibrary.EncodeDataUrl("hello"u8.ToArray());
        Assert.False(notImg.Ok);
        Assert.Equal(AvatarLibrary.Problem.NotImage, notImg.Error);

        var huge = new byte[AvatarLibrary.MaxBytes + 100];
        png.CopyTo(huge, 0);
        Assert.Equal(AvatarLibrary.Problem.TooLarge, AvatarLibrary.EncodeDataUrl(huge).Error);

        Assert.Equal(new AvatarLibrary.Square(100, 0, 200), AvatarLibrary.CenterSquare(400, 200));

        var emptyPage = AvatarLibrary.DecodePage(FixtureValue("avatar-library-empty.json"));
        Assert.Empty(emptyPage.Items);
        Assert.False(emptyPage.HasMore);
    }

    [Fact]
    public void WorkFolders_SharedFixtures_VisibilityAndPayloads()
    {
        var overview = WorkFolders.DecodeOverview(FixtureValue("folders.json"));
        Assert.NotNull(overview);

        var listing = WorkFolders.DecodeListing(FixtureValue("folder-list-usr.json"));
        Assert.NotNull(listing);
        Assert.True(listing!.Entries.Count > 0);
        var visible = WorkFolders.VisibleEntries(listing, showHidden: false);
        Assert.DoesNotContain(visible, e => e.Hidden || e.Name.StartsWith('.'));

        Assert.IsType<DsbotApi.Result.BotError>(DsbotApi.ParseResponse(200, TestFixtures.DsbotText("folder-list-missing.json")));
        Assert.Equal("""{"id":"r1","workDir":null}""", WorkFolders.SetRoomWorkDirPayload("r1", null));
        Assert.Equal("""{"team":"/work"}""", WorkFolders.SetTeamWorkspacePayload("/work"));
    }
}
