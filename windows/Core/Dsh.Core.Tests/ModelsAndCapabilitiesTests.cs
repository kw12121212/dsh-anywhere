using Dsh.Core;
using Xunit;

namespace Dsh.Core.Tests;

public sealed class ModelsAndCapabilitiesTests
{
    private static DshJsonValue FixtureValue(string file) =>
        Assert.IsType<DsbotApi.Result.Ok>(DsbotApi.ParseResponse(200, TestFixtures.DsbotText(file))).Value;

    [Fact]
    public void ModelProviders_043DetailAndSave_LegacyFallback_AndLocalProfileRoute()
    {
        // 读取 0.4.3 共享夹具 provider-detail-043.json
        var detail = ModelProviders.DecodeDetail(FixtureValue("provider-detail-043.json"));
        Assert.NotNull(detail);
        Assert.Equal("spike-custom", detail!.Id);
        Assert.Equal("0", detail.RevisionJson);
        Assert.Equal(2, detail.UserModels.Count);

        // 整表物化：保留 model-b 原有 inputModalities 字段，新增 model-c
        var savePayload = ModelProviders.ProviderSaveModelsPayload(detail, ["model-b", "model-c"]);
        Assert.Contains("\"provider\":\"spike-custom\"", savePayload);
        Assert.Contains("\"revision\":0", savePayload);
        Assert.Contains("\"inputModalities\":[\"text\",\"image\"]", savePayload);
        Assert.Contains("\"id\":\"model-c\"", savePayload);
        Assert.DoesNotContain("\"model-a\"", savePayload);

        // 0.4.3 共享夹具 provider-models-save-removed-043.json 判定为 Unknown endpoint
        var removed = DsbotApi.ParseResponse(200, TestFixtures.DsbotText("provider-models-save-removed-043.json"));
        Assert.True(ModelProviders.IsUnknownEndpoint(removed));

        // 0.4.3 本地配置档路由判定：支持 local-claude-code@work、local-acp-1，不误判自定义服务商 local-ollama
        Assert.True(ModelProviders.IsLocalRoute("local-claude-code/sonnet"));
        Assert.True(ModelProviders.IsLocalRoute("local-claude-code@work-1/sonnet"));
        Assert.True(ModelProviders.IsLocalRoute("local-acp-custom/m1"));
        Assert.False(ModelProviders.IsLocalRoute("local-ollama/llama3"));
        Assert.False(ModelProviders.IsLocalRoute("local-claude-code@BadUpper/m"));
        Assert.False(ModelProviders.IsLocalRoute("local-claude-code@a@b/m"));
    }

    [Fact]
    public void CapabilityLibrary_DecodeSeverityValidationAndPayloads()
    {
        var state = DshJson.Parse("""
            {
              "capabilities":[
                {"name":"my-mcp","kind":"mcp","transport":"stdio","approved":false,"description":"local"},
                {"name":"ok-skill","kind":"skill","approved":true,"description":"ok"}
              ],
              "capabilityStatuses":{"b1":{"ok-skill":{"state":"error","error":"boom"}}}
            }
            """)!.AsObject!;
        var items = CapabilityLibrary.Decode(state);
        Assert.Equal(2, items.Count);
        Assert.True(items[0].NeedsApproval);
        Assert.Equal("pending", CapabilityLibrary.TeamStatus(state, items[0]).Severity);
        Assert.Equal("error", CapabilityLibrary.TeamStatus(state, items[1]).Severity);

        Assert.NotNull(CapabilityLibrary.NameProblem("github"));
        Assert.NotNull(CapabilityLibrary.NameProblem("  "));
        Assert.Null(CapabilityLibrary.NameProblem("my-cap"));
    }
}
