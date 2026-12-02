using Dsh.Core;
using Xunit;

namespace Dsh.Core.Tests;

public sealed class AgentsTests
{
    [Fact]
    public void DshAgents_AndLocalAgents_DecodeValidateAndBuildPayloads()
    {
        var state = DshJson.Parse("""
            {"agents":[{"id":"ag1","name":"Main Agent","sessions":["s1","s2"],"createdAt":100}],"work":{"agents":{"ag1":{"step":1}}}}
            """)!.AsObject!;
        var agents = DshAgents.Agents(state);
        var ag = Assert.Single(agents);
        Assert.Equal("s2", ag.CurrentSession);
        Assert.True(DshAgents.Running(state, "ag1"));
        Assert.NotNull(DshAgents.TitleProblem("   "));
        Assert.Null(DshAgents.TitleProblem("Refactor"));

        var capsWithAgents = new Capabilities(Capabilities.CapabilityMode.Declared, new HashSet<string>(["agents"]), "b1");
        Assert.False(DshAgents.CanAdd(capsWithAgents, state));
        Assert.True(DshAgents.CanAdd(capsWithAgents, DshJson.Parse("""{"agents":[]}""")!.AsObject!));

        var localView = LocalAgents.Decode(DshJson.Parse("""
            {"available":true,"detected":[{"route":"local-claude-code","name":"Claude Code","version":"1.2.3","signedIn":true}],
             "custom":[{"id":"c1","name":"MyACP","command":"my-acp","args":["--stdio"],"available":true}]}
            """)!);
        Assert.NotNull(localView);
        Assert.Single(localView!.DetectedList);
        Assert.Single(localView.CustomList);
        Assert.Equal(["--a", "b"], LocalAgents.SplitArgs("  --a   b "));
        Assert.NotNull(LocalAgents.ValidateCustom("", "cmd"));
        Assert.NotNull(LocalAgents.ValidateCustom("name", ""));
        Assert.Null(LocalAgents.ValidateCustom("name", "cmd"));

        var models = LocalAgents.DecodeModels(DshJson.Parse("""{"models":[{"id":"m1","name":"Model 1"}]}""")!);
        Assert.Equal("m1", Assert.Single(models).Id);
    }
}
