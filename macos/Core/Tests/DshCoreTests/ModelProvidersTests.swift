import XCTest
@testable import DshCore

/// macos-models-capabilities：ModelProviders（providers 解码、key 状态、本地 Agent 路由、模型草稿、
/// 受影响 Bot、校验与请求体）与 BotModelBatch，与 Kotlin ModelProvidersTest 同语义同数据。
final class ModelProvidersTests: XCTestCase {
    private func obj(_ t: String) throws -> JsonObject {
        try XCTUnwrap(Json.parse(t)?.objectValue)
    }

    /// 0.3.10 providersView 形态（providers.js）。
    private let answer = try! Json.parse(
        """
        {
          "available": true,
          "providers": [
            { "id": "deepseek", "name": "DeepSeek", "models": [ { "id": "v4", "ref": "deepseek/v4", "name": "DeepSeek V4" } ], "declaredModels": [],
              "refreshable": false, "key": { "configured": true, "writable": true }, "removable": false, "custom": false },
            { "id": "env-route", "name": "Env", "models": [], "declaredModels": [], "refreshable": false,
              "key": { "configured": true, "writable": false }, "removable": false, "custom": false, "error": "fetch failed" },
            { "id": "my-gw", "name": "My Gateway", "models": [ { "id": "a", "ref": "my-gw/a", "name": "A" }, { "id": "b", "ref": "my-gw/b", "name": "B" } ],
              "declaredModels": [ { "id": "a", "ref": "my-gw/a", "name": "A" }, { "id": "b", "ref": "my-gw/b", "name": "B" } ],
              "refreshable": true, "key": { "configured": false, "writable": true }, "removable": true, "custom": true },
            { "id": "oauth-route", "name": "Account", "models": [ { "id": "x", "ref": "oauth-route/x", "name": "X" } ], "declaredModels": [], "refreshable": false, "key": null, "removable": false, "custom": false },
            { "name": "no id" }
          ],
          "addable": [ { "id": "zai", "name": "Z.ai" }, { "id": "groq", "name": "Groq" } ],
          "protocols": ["openai-completions", "openai-responses", "anthropic-messages"],
          "revision": 7
        }
        """
    )!.objectValue!

    private let state = try! Json.parse(
        #"{"bots":[{"id":"b1","name":"甲","model":"my-gw/b"},{"id":"b2","name":"乙","appliedModel":"my-gw/a"},{"id":"b3","name":"丙","model":"deepseek/v4"},{"id":"b4","name":"丁","model":"local-claude-code/sonnet"}]}"#
    )!.objectValue!

    private var view: ModelProviders.View { ModelProviders.decode(.object(answer))! }
    private func p(_ id: String) -> ModelProviders.Provider {
        view.providers.first { $0.id == id }!
    }

    func testDecodesProvidersAddableProtocolsRevision() throws {
        XCTAssertTrue(view.available)
        XCTAssertEqual(["deepseek", "env-route", "my-gw", "oauth-route"], view.providers.map(\.id))
        XCTAssertEqual(["Groq", "Z.ai"], view.addable.map(\.name)) // 按名称排序
        XCTAssertEqual("7", view.revision) // 原样 JSON 文本：数字
        XCTAssertEqual("\"12\"", ModelProviders.decode(.object(try obj(#"{"available":true,"providers":[],"revision":"12"}"#)))!.revision) // 字符串保持字符串
        XCTAssertEqual(3, view.protocols.count)
        XCTAssertNil(p("oauth-route").key)
        XCTAssertFalse(p("env-route").key!.writable)
        XCTAssertTrue(p("my-gw").refreshable && p("my-gw").removable)
        XCTAssertFalse(ModelProviders.decode(.object(try obj(#"{"available":false}"#)))!.available)
        XCTAssertNil(ModelProviders.decode(Json.parse(#"[]"#)))
    }

    func testLocalRoutesFollowUpstreamBadgeOf() {
        XCTAssertTrue(ModelProviders.isLocal("local-claude-code/sonnet"))
        XCTAssertTrue(ModelProviders.isLocal("local-codex-cli/gpt-5"))
        XCTAssertTrue(ModelProviders.isLocal("local-acp-agent-m1/default"))
        XCTAssertFalse(ModelProviders.isLocal("local-ollama/llama3")) // 自定义服务商 id 恰好以 local- 开头
        XCTAssertFalse(ModelProviders.isLocal("deepseek/v4"))
        XCTAssertFalse(ModelProviders.isLocal(nil))
    }

    func testKeyTextHintAndUsers() throws {
        let env = p("env-route")
        XCTAssertEqual("key 已设置", ModelProviders.keyText(p("deepseek").key))
        XCTAssertEqual("key 在 DS Bot 之外设置", ModelProviders.keyText(env.key))
        XCTAssertEqual("需要 API key", ModelProviders.keyText(p("my-gw").key))
        XCTAssertNil(ModelProviders.keyText(nil))
        XCTAssertEqual("fetch failed", ModelProviders.hint(env))
        XCTAssertEqual("2 个模型", ModelProviders.hint(p("my-gw")))
        let envNoError = ModelProviders.Provider(id: env.id, name: env.name, models: env.models, declaredModels: env.declaredModels,
                                                 refreshable: env.refreshable, key: env.key, removable: env.removable, custom: env.custom, error: nil)
        XCTAssertEqual("没有模型", ModelProviders.hint(envNoError))
        let bots = ModelProviders.bots(state)
        XCTAssertEqual(["b1", "b2"], ModelProviders.users(p("my-gw"), bots).map(\.id))
        XCTAssertEqual("OpenAI Responses", ModelProviders.protocolName("openai-responses"))
        XCTAssertEqual("weird", ModelProviders.protocolName("weird"))
    }

    func testDraftAndAffectedBotsSkipLocalAgents() throws {
        let found = ModelProviders.discovered(Json.parse(#"[{"id":"c","name":"C new"},{"id":"a","contextWindow":8000},{"id":"c"},{"name":"no id"}]"#))
        let d = ModelProviders.draftFrom(p("my-gw"), found, view.revision)
        XCTAssertEqual(["c", "a", "b"], d.rows.map(\.id)) // 返回的在前去重，未返回的已有在后
        XCTAssertEqual([true, true, false], d.rows.map(\.returned))
        XCTAssertEqual([false, true, true], d.rows.map(\.existing))
        XCTAssertEqual(3, d.selected.count)
        XCTAssertEqual(1, d.added)
        let d2 = d.toggle("b")
        XCTAssertEqual(1, d2.removed)
        let bots = ModelProviders.bots(state) + [ModelProviders.BotRef(id: "b5", name: "戊", model: "local-x/y", appliedModel: "my-gw/b")]
        XCTAssertEqual(["b1"], ModelProviders.affected(p("my-gw"), d2, bots).map(\.id))
        // 当前模型保留、只有已应用模型被移除的不算；当前模型在本地 Agent 上的不算
        let keptCurrent = ModelProviders.BotRef(id: "b6", name: "己", model: "deepseek/v4", appliedModel: "my-gw/b")
        let localCurrent = ModelProviders.BotRef(id: "b7", name: "庚", model: "local-claude-code/sonnet", appliedModel: "my-gw/b")
        XCTAssertTrue(ModelProviders.affected(p("my-gw"), d2, [keptCurrent, localCurrent]).isEmpty)
        XCTAssertTrue(ModelProviders.affected(p("my-gw"), d, bots).isEmpty)
    }

    func testKeyValidationMirrorsCheckKey() {
        XCTAssertEqual("填写 API key", ModelProviders.keyProblem(" "))
        XCTAssertEqual("只粘贴 key 本身，不要 NAME=value 这一整行", ModelProviders.keyProblem("OPENAI_API_KEY=sk-1"))
        XCTAssertEqual("粘贴 key 时不要带引号", ModelProviders.keyProblem("\"sk-1\""))
        XCTAssertEqual("API key 不含空格或特殊字符", ModelProviders.keyProblem("sk 1"))
        XCTAssertEqual("API key 不含空格或特殊字符", ModelProviders.keyProblem("sk-中文"))
        XCTAssertNil(ModelProviders.keyProblem(" sk-abc_123== "))
    }

    func testCustomProviderValidationAndModels() {
        let protos = ["openai-completions", "anthropic-messages"]
        let idMsg = "服务商 id 为小写字母、数字与连字符，以字母开头，连字符不能连续或结尾"
        XCTAssertEqual(idMsg, ModelProviders.customProblem("My-GW", "https://x/v1", "openai-completions", protos, "", ["m"]))
        XCTAssertEqual(idMsg, ModelProviders.customProblem("1gw", "https://x/v1", "openai-completions", protos, "", ["m"]))
        XCTAssertEqual("端点须为 http 或 https 地址", ModelProviders.customProblem("gw", "ftp://x", "openai-completions", protos, "", ["m"]))
        XCTAssertEqual("端点须为 http 或 https 地址", ModelProviders.customProblem("gw", "not a url", "openai-completions", protos, "", ["m"]))
        XCTAssertEqual("选择协议", ModelProviders.customProblem("gw", "https://x/v1", "nope", protos, "", ["m"]))
        XCTAssertEqual("粘贴 key 时不要带引号", ModelProviders.customProblem("gw", "https://x/v1", "openai-completions", protos, "'k'", ["m"]))
        XCTAssertEqual("至少添加一个模型", ModelProviders.customProblem("gw", "https://x/v1", "openai-completions", protos, "", []))
        XCTAssertNil(ModelProviders.customProblem("my-gw2", "http://localhost:8080/v1", "openai-completions", protos, "", ["m"]))
        // 上游 ROUTE_ID：连字符不能连续或结尾
        for bad in ["gw-", "a--b", "-gw"] {
            XCTAssertTrue(ModelProviders.customProblem(bad, "https://x/v1", "openai-completions", protos, "", ["m"])!.hasPrefix("服务商 id"), bad)
        }
        XCTAssertNil(ModelProviders.customProblem("a-b-c1", "http://my_gw:8080/v1", "openai-completions", protos, "", ["m"])) // 主机名带下划线可以
        let found = ModelProviders.discovered(Json.parse(#"[{"id":"a"},{"id":"b"}]"#))
        XCTAssertEqual(["b", "x", "y"], ModelProviders.customModels(found, ["b"], " x, y  b "))
        XCTAssertEqual(["x", "y"], ModelProviders.typedIds("x,,y\n"))
    }

    func testRequestBodiesMatchUpstreamEndpoints() throws {
        XCTAssertEqual(#"{"provider":"my-gw","value":"sk-1"}"#, ModelProviders.Requests.setKey("my-gw", " sk-1 "))
        XCTAssertEqual(#"{"provider":"my-gw","value":null}"#, ModelProviders.Requests.clearKey("my-gw"))
        XCTAssertEqual(#"{"provider":"zai"}"#, ModelProviders.Requests.addKnown("zai", " "))
        XCTAssertEqual(#"{"provider":"zai","key":"k"}"#, ModelProviders.Requests.addKnown("zai", "k"))
        XCTAssertEqual(
            #"{"custom":true,"provider":"gw","name":"GW","baseURL":"https://x/v1","api":"openai-completions","key":"k","models":[{"id":"a"},{"id":"b"}]}"#,
            ModelProviders.Requests.addCustom(" gw ", " GW ", " https://x/v1 ", "openai-completions", "k", ["a", "b"])
        )
        XCTAssertEqual(#"{"custom":true,"provider":"gw","baseURL":"https://x/v1","api":"anthropic-messages","models":[{"id":"a"}]}"#,
                       ModelProviders.Requests.addCustom("gw", "", "https://x/v1", "anthropic-messages", "", ["a"]))
        XCTAssertEqual(#"{"provider":"my-gw"}"#, ModelProviders.Requests.discoverStored("my-gw"))
        XCTAssertEqual(#"{"baseURL":"https://x/v1","api":"openai-completions"}"#, ModelProviders.Requests.discoverEndpoint("https://x/v1", "openai-completions", ""))
        XCTAssertEqual(#"{"ref":"deepseek/v4"}"#, ModelProviders.Requests.efforts("deepseek/v4"))
        XCTAssertEqual(#"{"provider":"my-gw"}"#, ModelProviders.Requests.remove("my-gw"))
        let found = ModelProviders.discovered(Json.parse(#"[{"id":"c","name":"C"}]"#))
        let d = ModelProviders.draftFrom(p("my-gw"), found, "7").toggle("a")
        XCTAssertEqual(#"{"provider":"my-gw","models":[{"id":"c","name":"C"},{"id":"b"}],"revision":7}"#, ModelProviders.Requests.saveModels("my-gw", d))
        XCTAssertEqual(#"{"provider":"my-gw","models":[{"id":"b"}],"revision":"12"}"#,
                       ModelProviders.Requests.saveModels("my-gw", ModelProviders.draftFrom(p("my-gw"), [], "\"12\"").toggle("a"))) // 字符串 revision 原样回传
        XCTAssertEqual(#"{"provider":"my-gw","models":[{"id":"b"}]}"#,
                       ModelProviders.Requests.saveModels("my-gw", ModelProviders.draftFrom(p("my-gw"), [], nil).toggle("a")))
        XCTAssertTrue(ModelProviders.slowEndpoints.contains("provider-models"))
    }

    func testBotModelBatch() throws {
        let bots = ModelProviders.bots(state)
        let steps = BotModelBatch.plan(bots, "deepseek/v4", ["deepseek/v4", "my-gw/b"])
        XCTAssertEqual([BotModelBatch.Action.change, .change, .keep, .skipLocal], steps.map(\.action))
        // 目标 ref 不在目录中：非本地 Bot 全部跳过（本地 Bot 仍优先本地跳过）
        XCTAssertEqual([BotModelBatch.Action.skipUnavailable, .skipUnavailable, .skipUnavailable, .skipLocal],
                       BotModelBatch.plan(bots, "gone/model", ["deepseek/v4"]).map(\.action))
        let results = [
            BotModelBatch.Result(id: "b1", name: "甲", status: .updated),
            BotModelBatch.Result(id: "b2", name: "乙", status: .unchanged),
            BotModelBatch.Result(id: "b3", name: "丙", status: .skipped),
            BotModelBatch.Result(id: "b4", name: "丁", status: .failed, message: "nope"),
        ]
        let s = BotModelBatch.summarize(results)
        XCTAssertEqual(4, s.total)
        XCTAssertEqual("已更新 1 · 未变 1 · 跳过 1 · 失败 1", BotModelBatch.summaryText(s))
        XCTAssertEqual("失败：nope", BotModelBatch.statusText(results[3]))
        XCTAssertEqual(#"{"id":"b1","model":"deepseek/v4"}"#, BotModelBatch.request("b1", "deepseek/v4"))
    }
}
