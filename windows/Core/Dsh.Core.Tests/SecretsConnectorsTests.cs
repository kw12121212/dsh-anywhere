using Dsh.Core;
using Xunit;

namespace Dsh.Core.Tests;

public sealed class SecretsConnectorsTests
{
    [Fact]
    public void SecretsSettings_Entries043External_ValidationAndPayloads()
    {
        var state = DshJson.Parse("""
            {"secrets":[
              {"name":"API_KEY","purpose":"model","scope":["b1"],"updatedAt":100,"kind":"external","externalStatus":"error"},
              {"name":"B_TOKEN","purpose":"ci","scope":[],"updatedAt":200}
            ]}
            """)!.AsObject!;
        Assert.True(SecretsSettings.HasSecrets(state));
        var entries = SecretsSettings.Entries(state);
        Assert.Equal(2, entries.Count);

        var ext = entries.First(e => e.Name == "API_KEY");
        Assert.True(ext.External);
        Assert.True(ext.ExternalError);
        Assert.False(ext.CanReplaceValue); // 0.4.3 external 不提供替换值

        var normal = entries.First(e => e.Name == "B_TOKEN");
        Assert.False(normal.External);
        Assert.True(normal.CanReplaceValue);

        Assert.NotNull(SecretsSettings.NameProblem("bad-name"));
        Assert.Null(SecretsSettings.NameProblem("GOOD_NAME_2"));
        Assert.NotNull(SecretsSettings.ValueProblem("abc"));
        Assert.Null(SecretsSettings.ValueProblem("abcd"));
        Assert.Null(SecretsSettings.ValueProblem("  " + new string('a', 100) + "  ", "file"));
        Assert.NotNull(SecretsSettings.ValueProblem(" " + new string('a', SecretsSettings.MaxValue) + " ", "file"));
    }

    [Fact]
    public void Connectors_AndMail_DecodeActionsAndPayloads()
    {
        var state = DshJson.Parse("""
            {
              "connectors":{"connectors":[
                {"id":"github","name":"GitHub","category":"dev","auth":{"kind":"oauth","token":true},"state":"off"},
                {"id":"webhook","name":"Webhook","category":"dev","auth":{"kind":"key","keyUrl":"https://example.com/key"},"state":"error","error":"401"}
              ],"mail":{"accounts":[{"id":"m1","address":"a@b.c","provider":"qq"}]}},
              "mailRequests":{"b1":[{"id":"s1","subject":"Daily","to":"x@y.z","status":"pending"}]}
            }
            """)!.AsObject!;

        var rows = Connectors.Rows(state);
        Assert.Equal(2, rows.Count);
        var gh = rows.First(r => r.Id == "github");
        Assert.True(gh.AuthInfo.IsOAuth);
        Assert.True(gh.CanConnect);
        var wh = rows.First(r => r.Id == "webhook");
        Assert.True(wh.AuthInfo.IsKey);
        Assert.True(wh.CanRetry);

        var accounts = MailSettings.Accounts(state);
        Assert.Single(accounts);
        var pending = MailSettings.PendingSends(state, "b1", new HashSet<string>());
        Assert.Single(pending);

        Assert.Equal("""{"id":"webhook","key":"kk"}""", Connectors.KeyPayload("webhook", "kk"));
        Assert.Equal("""{"id":"s1","approved":true}""", MailSettings.SendAnswerPayload("s1", true));
    }
}
