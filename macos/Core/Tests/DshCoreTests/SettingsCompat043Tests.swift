import Foundation
import XCTest
@testable import DshCore

/// macos-settings-compat-043：0.4.3 设置族兼容——provider-detail/provider-save（Detail 解码、
/// keptEntries、adopt、entriesToSave、请求体与回退判定）、isLocal 配置档路由、密钥卡 delivery
/// 原样提交、外部密钥条目呈现。
final class SettingsCompat043Tests: XCTestCase {
    // MARK: - provider-detail 解码（filter: ModelProviders）

    private func fixtureDetail() throws -> ModelProviders.Detail {
        let value = try TestFixtures.dsbotValue("provider-detail-043.json")
        return try XCTUnwrap(ModelProviders.decodeDetail(value))
    }

    func testModelProvidersDecodeDetailFixture() throws {
        let d = try fixtureDetail()
        XCTAssertEqual("spike-custom", d.id)
        XCTAssertEqual("pi-ai", d.family)
        XCTAssertTrue(d.declared)
        XCTAssertEqual("0", d.revision, "数字 revision 取原样文本")
        XCTAssertTrue(d.canSaveModels)
        XCTAssertEqual(["displayName", "baseURL", "api", "models", "retryPolicy"], d.fields)
        XCTAssertEqual(["model-a", "model-b"], d.user?.compactMap { $0["id"]?.stringValue })
        XCTAssertNil(d.overrides)
        XCTAssertTrue(d.inherited.isEmpty)
        XCTAssertTrue(d.installed.isEmpty)
        XCTAssertEqual(["model-a", "model-b"], d.served.compactMap { $0["id"]?.stringValue })

        // 非对象 / 缺 id 均为 nil
        XCTAssertNil(ModelProviders.decodeDetail(.array([])))
        XCTAssertNil(ModelProviders.decodeDetail(.object(JsonObject())))
        var noId = JsonObject()
        noId["family"] = .string("pi-ai")
        XCTAssertNil(ModelProviders.decodeDetail(.object(noId)))
        // 字符串 revision 保持 JSON 编码文本
        var strRev = JsonObject()
        strRev["id"] = .string("p")
        strRev["revision"] = .string("r7")
        XCTAssertEqual("\"r7\"", ModelProviders.decodeDetail(.object(strRev))?.revision)
    }

    func testModelProvidersKeptEntriesBranches() {
        func detail(family: String?, declared: Bool, user: [JsonObject]?, inherited: [JsonObject],
                    installed: [JsonObject], served: [JsonObject], overrides: JsonObject?) -> ModelProviders.Detail {
            ModelProviders.Detail(id: "p", family: family, declared: declared, revision: "1", fields: ["models"],
                                  user: user, overrides: overrides, inherited: inherited,
                                  installed: installed, served: served)
        }
        func entry(_ id: String?, extra: [(String, JsonValue)] = []) -> JsonObject {
            var o = JsonObject()
            if let id { o["id"] = .string(id) }
            for (k, v) in extra { o[k] = v }
            return o
        }

        // family 为 nil → 空
        XCTAssertTrue(ModelProviders.keptEntries(detail(family: nil, declared: false, user: nil, inherited: [], installed: [], served: [], overrides: nil)).isEmpty)
        // user 列表（无 id 的条目被过滤）
        let user = [entry("m1", extra: [("contextWindow", .number("1000"))]), entry(nil), entry("m2")]
        XCTAssertEqual(["m1", "m2"], ModelProviders.keptEntries(detail(family: "x", declared: true, user: user, inherited: [], installed: [], served: [], overrides: nil)).compactMap { $0["id"]?.stringValue })
        // deepseek → 继承
        XCTAssertEqual(["i1"], ModelProviders.keptEntries(detail(family: "deepseek", declared: false, user: nil, inherited: [entry("i1")], installed: [entry("z")], served: [], overrides: nil)).compactMap { $0["id"]?.stringValue })
        // 已声明有继承 → 继承
        XCTAssertEqual(["i1"], ModelProviders.keptEntries(detail(family: "x", declared: true, user: nil, inherited: [entry("i1")], installed: [entry("z")], served: [], overrides: nil)).compactMap { $0["id"]?.stringValue })
        // 已声明无继承 → 空
        XCTAssertTrue(ModelProviders.keptEntries(detail(family: "x", declared: true, user: nil, inherited: [], installed: [entry("z")], served: [], overrides: nil)).isEmpty)
        // 目录路由：installed 叠加 overrides（空则 served）
        var overrides = JsonObject()
        var extra = JsonObject()
        extra["contextWindow"] = .number("2000")
        overrides["s1"] = .object(extra)
        let kept = ModelProviders.keptEntries(detail(family: "x", declared: false, user: nil, inherited: [], installed: [entry("s1"), entry("s2")], served: [], overrides: overrides))
        XCTAssertEqual(["s1", "s2"], kept.compactMap { $0["id"]?.stringValue })
        XCTAssertEqual("2000", kept[0]["contextWindow"]?.numberRaw)
        XCTAssertNil(kept[1]["contextWindow"])
        // installed 为空回退 served
        let fromServed = ModelProviders.keptEntries(detail(family: "x", declared: false, user: nil, inherited: [], installed: [], served: [entry("t1")], overrides: nil))
        XCTAssertEqual(["t1"], fromServed.compactMap { $0["id"]?.stringValue })
    }

    func testModelProvidersAdoptAndEntriesToSave() throws {
        let d = try fixtureDetail()
        // adopt：id、与 id 不同的 name、正数窗口、按 family 的输入键（pi-ai → input）
        var candidate = JsonObject()
        candidate["id"] = .string("new-m")
        candidate["name"] = .string("New M")
        candidate["contextWindow"] = .number("0")
        candidate["maxTokens"] = .number("8192")
        candidate["input"] = .array([.string("text")])
        let adopted = ModelProviders.adopt(candidate, d.family)
        XCTAssertEqual("new-m", adopted["id"]?.stringValue)
        XCTAssertEqual("New M", adopted["name"]?.stringValue)
        XCTAssertNil(adopted["contextWindow"], "非正数窗口不带入")
        XCTAssertEqual("8192", adopted["maxTokens"]?.numberRaw)
        XCTAssertEqual([.string("text")], adopted["input"]?.arrayValue)
        XCTAssertNil(adopted["inputModalities"], "family 非 deepseek 时输入键为 input")
        // name 与 id 相同不带 name
        var same = JsonObject()
        same["id"] = .string("x")
        same["name"] = .string("x")
        XCTAssertNil(ModelProviders.adopt(same, nil)["name"])
        // deepseek → inputModalities
        let deepseek = ModelProviders.adopt(candidate, "deepseek")
        XCTAssertNil(deepseek["input"])
        XCTAssertEqual([.string("text")], deepseek["inputModalities"]?.arrayValue)

        // entriesToSave：保留项用已存条目（fixture user 含 contextWindow），新增项按 adopt，兜底只带 id
        let draft = ModelProviders.Draft(rows: [
            .init(id: "model-a", ref: "spike-custom/model-a", name: "model-a", existing: true, returned: false, selected: true, raw: nil),
            .init(id: "brand-new", ref: "spike-custom/brand-new", name: "brand-new", existing: false, returned: true, selected: true, raw: candidate),
            .init(id: "typed-only", ref: "spike-custom/typed-only", name: "typed-only", existing: false, returned: false, selected: true, raw: nil),
        ], revision: "0", detail: d)
        let entries = ModelProviders.entriesToSave(d, draft)
        XCTAssertEqual(3, entries.count)
        XCTAssertEqual("1000000", entries[0]["contextWindow"]?.numberRaw, "保留项用已存条目原对象")
        XCTAssertEqual("New M", entries[1]["name"]?.stringValue, "新增项按 adopt")
        XCTAssertEqual(["id"], entries[2].keys, "无来源的兜底只带 id")

        // 已存条目重复 id（远端数据不保证去重）：取最后一条，不得崩溃
        var dupUser1 = JsonObject()
        dupUser1["id"] = .string("dup")
        dupUser1["contextWindow"] = .number("100")
        var dupUser2 = JsonObject()
        dupUser2["id"] = .string("dup")
        dupUser2["contextWindow"] = .number("200")
        var dupModels = JsonObject()
        dupModels["user"] = .array([.object(dupUser1), .object(dupUser2)])
        var dupRoot = JsonObject()
        dupRoot["id"] = .string("p")
        dupRoot["family"] = .string("x")
        dupRoot["declared"] = .bool(true)
        dupRoot["models"] = .object(dupModels)
        let dupDetail = try XCTUnwrap(ModelProviders.decodeDetail(.object(dupRoot)))
        let dupDraft = ModelProviders.Draft(rows: [
            .init(id: "dup", ref: "p/dup", name: "dup", existing: true, returned: false, selected: true, raw: nil),
        ], revision: nil, detail: dupDetail)
        XCTAssertEqual("200", ModelProviders.entriesToSave(dupDetail, dupDraft)[0]["contextWindow"]?.numberRaw, "重复 id 取最后一条")

        // saveDetailModels 请求体（revision 原样回传 + patch.models 整表）
        let body = ModelProviders.Requests.saveDetailModels("spike-custom", "0", entries)
        XCTAssertTrue(body.hasPrefix("{\"provider\":\"spike-custom\",\"revision\":0,\"patch\":{\"models\":["))
        XCTAssertTrue(body.contains("{\"id\":\"model-a\",\"name\":"))
        XCTAssertFalse(body.contains("provider-models-save"))
    }

    func testModelProvidersDetailUnsupportedAndDraftFromDetail() throws {
        // 0.4.3 已删除 provider-models-save（夹具实证）→ 命中回退判定
        let removed = try TestFixtures.dsbotJson("provider-models-save-removed-043.json")
        let err = try XCTUnwrap(removed.objectValue?["error"]?.objectValue)
        XCTAssertTrue(ModelProviders.detailUnsupported(
            code: err["code"]?.stringValue ?? "",
            message: err["message"]?.stringValue ?? ""
        ))
        XCTAssertFalse(ModelProviders.detailUnsupported(code: "bot/not-found", message: "Unknown provider"))
        XCTAssertFalse(ModelProviders.detailUnsupported(code: "bot/invalid", message: "Unknown endpoint"))

        // draftFrom 带详情：已有 = keptEntries（user 条目），revision 取详情
        let d = try fixtureDetail()
        let p = ModelProviders.Provider(id: "spike-custom", name: "spike", models: [], declaredModels: [], refreshable: true, key: nil, removable: true, custom: true, error: nil)
        let draft = ModelProviders.draftFrom(p, [], "99", detail: d)
        XCTAssertEqual(Set(["model-a", "model-b"]), Set(draft.rows.map(\.id)))
        XCTAssertTrue(draft.rows.allSatisfy(\.existing))
        XCTAssertEqual("0", draft.revision, "revision 详情优先")
        XCTAssertEqual(d, draft.detail)
        // 无详情：沿用既有路径与传入 revision
        let legacy = ModelProviders.draftFrom(p, [], "99")
        XCTAssertNil(legacy.detail)
        XCTAssertEqual("99", legacy.revision)
    }

    func testModelProvidersIsLocalProfileRoutes() throws {
        // 0.4.3 真实夹具的配置档路由（local-agents-profiles-043.json profiles[].route）
        let profiles = try TestFixtures.dsbotJson("local-agents-profiles-043.json").objectValue?["profiles"]?.arrayValue ?? []
        let routes = try XCTUnwrap(profiles.compactMap { $0.objectValue?["route"]?.stringValue })
        XCTAssertFalse(routes.isEmpty)
        for route in routes {
            XCTAssertTrue(ModelProviders.isLocal(route), "夹具配置档路由 \(route) 须按本地 Agent 识别")
            XCTAssertTrue(ModelProviders.isLocal("\(route)/some-model"))
        }
        XCTAssertTrue(routes.contains("local-claude-code@work"))
        // 0.4.3 配置档路由：local-<已知 CLI>@<合法配置档>
        XCTAssertTrue(ModelProviders.isLocal("local-claude-code@work"))
        XCTAssertTrue(ModelProviders.isLocal("local-claude-code@work/claude-sonnet-4"))
        XCTAssertTrue(ModelProviders.isLocal("local-gemini-cli@a1-b_2"))
        // 恰一个 @、配置档 id 合法才按配置档取基础路由
        XCTAssertFalse(ModelProviders.isLocal("local-claude-code@work@x"), "两个 @ 不是配置档路由")
        XCTAssertFalse(ModelProviders.isLocal("local-claude-code@Work"), "大写配置档 id 不合法 → 整串当路由不匹配")
        XCTAssertFalse(ModelProviders.isLocal("local-claude-code@abcdefghijklmnopqrstuvwxyz0123456"), "超过 32 位不合法")
        XCTAssertFalse(ModelProviders.isLocal("local-ollama@work"), "基础路由须为已知 CLI")
        XCTAssertFalse(ModelProviders.isLocal("local-ollama"), "既有：自定义服务商不是本地 Agent")
        XCTAssertFalse(ModelProviders.isLocal("deepseek/chat"))
        XCTAssertFalse(ModelProviders.isLocal("local-claude-code@work\n"), "整串结尾：结尾换行不合法")
        // 既有行为不变
        XCTAssertTrue(ModelProviders.isLocal("local-opencode/gpt-x"))
        XCTAssertTrue(ModelProviders.isLocal("local-acp-myagent/m"))
        XCTAssertFalse(ModelProviders.isLocal(nil))
        // 请求字面量与慢端点登记
        XCTAssertEqual("{\"provider\":\"my-gw\"}", ModelProviders.Requests.detail("my-gw"))
        XCTAssertTrue(ModelProviders.slowEndpoints.contains("provider-detail"))
        XCTAssertTrue(ModelProviders.slowEndpoints.contains("provider-save"))
    }

    // MARK: - 外部密钥条目与密钥卡 delivery（filter: SecretsSettings）

    func testSecretsSettingsExternalEntriesFixture() throws {
        let arr = try TestFixtures.dsbotJson("secrets-external-043.json")
        let entries = try XCTUnwrap(arr.arrayValue).compactMap { SecretsSettings.decodeEntry($0) }
        XCTAssertEqual(3, entries.count)
        // ready：就绪、不可替换
        XCTAssertTrue(entries[0].external)
        XCTAssertEqual("op://Dev/db/password", entries[0].reference)
        XCTAssertTrue(entries[0].externalReady)
        XCTAssertFalse(entries[0].canReplaceValue)
        // error：出错标签与原因
        XCTAssertTrue(entries[1].externalError)
        XCTAssertEqual("1Password is locked", entries[1].externalErrorText)
        XCTAssertFalse(entries[1].canReplaceValue)
        // pending：缺省 externalStatus 也按读取中
        XCTAssertTrue(entries[2].externalPending)
        XCTAssertFalse(entries[2].externalReady)
        // 非 external 条目可替换、无引用
        var stored = JsonObject()
        stored["name"] = .string("MY_KEY")
        stored["scope"] = .string("all")
        let plain = try XCTUnwrap(SecretsSettings.decodeEntry(.object(stored)))
        XCTAssertFalse(plain.external)
        XCTAssertTrue(plain.canReplaceValue)
        // 未知 externalStatus 回 nil（不误判）
        var unknown = stored
        unknown["kind"] = .string("external")
        unknown["externalStatus"] = .string("weird")
        let weird = try XCTUnwrap(SecretsSettings.decodeEntry(.object(unknown)))
        XCTAssertNil(weird.externalStatus)
        XCTAssertTrue(weird.externalPending)
        // 状态文案
        XCTAssertEqual("出错", SecretsSettings.externalStatusLabel(pending: false, ready: false, error: true))
        XCTAssertEqual("读取中", SecretsSettings.externalStatusLabel(pending: true, ready: false, error: false))
        XCTAssertEqual("已就绪", SecretsSettings.externalStatusLabel(pending: false, ready: true, error: false))
        XCTAssertEqual("", SecretsSettings.externalStatusLabel(pending: false, ready: false, error: false))
        // secret-refresh-external 应答可解析
        let refresh = try TestFixtures.dsbotJson("secret-refresh-external-043.json")
        XCTAssertEqual(true, refresh.objectValue?["value"]?.objectValue?["refreshed"]?.boolValue)
    }

    func testSecretsSettingsDockSecretDelivery() {
        func entry(_ delivery: String?) -> PendingDock.Payload.SecretEntry {
            var o = JsonObject()
            o["id"] = .string("r1")
            o["name"] = .string("K")
            o["status"] = .string("pending")
            if let delivery { o["delivery"] = .string(delivery) }
            return PendingDock.secretsOf(stateWithSecretRequest(o), botId: "b", sessionIds: []).first!
        }
        func stateWithSecretRequest(_ req: JsonObject) -> JsonObject? {
            var requests = JsonObject()
            requests["b"] = .array([.object(req)])
            var state = JsonObject()
            state["secretRequests"] = .object(requests)
            return state
        }

        // 缺省与未知值回 vault
        XCTAssertEqual("vault", entry(nil).delivery)
        XCTAssertEqual("vault", entry("weird").delivery)
        XCTAssertEqual("ref", entry("ref").delivery)
        XCTAssertEqual("file", entry("file").delivery)

        // vault：去首尾空白（既有行为）
        XCTAssertEqual("abc", entry(nil).submitted("  abc\n"))
        // ref/file：原样提交（保留首尾空白与换行）
        XCTAssertEqual("  abc\n", entry("ref").submitted("  abc\n"))
        XCTAssertEqual("line1\nline2\n", entry("file").submitted("line1\nline2\n"))

        // 校验：trim 后过短拒绝；file 按原长上限拒绝、ref 只按 trim
        XCTAssertNotNil(entry("ref").problem("  ab  "))
        XCTAssertNotNil(entry("file").problem("  ab  "))
        // 原长 16385（首尾各一空格）> 上限、trim 后 16383 ≤ 上限：file 拒绝、ref 通过
        let padded = " " + String(repeating: "a", count: 16383) + " "
        XCTAssertNil(entry("ref").problem(padded), "ref 按 trim 后长度（≤16384）通过")
        XCTAssertNotNil(entry("file").problem(padded), "file 按原长（>16384）拒绝")
        XCTAssertNil(entry("file").problem("  " + String(repeating: "a", count: 16380) + "  "))
    }
}
