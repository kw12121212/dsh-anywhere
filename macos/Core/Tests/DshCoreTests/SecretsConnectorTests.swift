import XCTest
@testable import DshCore

/// macos-secrets-connectors：SecretsSettings（解码/规范化校验/文案/请求体）、
/// ConnectorSettings（视图解码/动作派生/分组搜索/请求体）、MailSettings（账号/规则/发送卡/请求体），
/// 与 Kotlin 对应测试同语义。
final class SecretsConnectorTests: XCTestCase {
    private func obj(_ t: String) throws -> JsonObject {
        try XCTUnwrap(Json.parse(t)?.objectValue)
    }

    override func setUp() {
        super.setUp()
        I18n.source = nil
        I18n.lang = .zh
    }

    override func tearDown() {
        I18n.source = nil
        I18n.lang = .zh
        super.tearDown()
    }

    // ---- SecretsSettings ----

    func testSecretsDecodeAndGating() throws {
        XCTAssertFalse(SecretsSettings.hasSecrets(nil))
        XCTAssertTrue(SecretsSettings.hasSecrets(try obj(#"{"secrets":[]}"#)))
        XCTAssertNil(SecretsSettings.entries(try obj(#"{"bots":[]}"#)))
        let state = try obj(#"{"secrets":[{"name":"API_KEY","purpose":"搜索","scope":"all","requestedBy":"b2","createdAt":100,"updatedAt":200,"lastUsedAt":300},{"name":" dsh secret 2 ","scope":["b1","b2","b1"]},{"name":""},{"junk":1}],"bots":[{"id":"b1","name":"甲"},{"id":"b2","name":"乙"}],"secretStore":{"mode":"encrypted","locked":true,"reason":"missing-passphrase"}}"#)
        let entries = try XCTUnwrap(SecretsSettings.entries(state))
        XCTAssertEqual(2, entries.count)
        // 按 name.lowercase() 排序：" dsh secret 2 "（前导空格）排在 "API_KEY" 前；名称不做规范化（原样存储）
        XCTAssertEqual(" dsh secret 2 ", entries[0].name)
        XCTAssertEqual("API_KEY", entries[1].name)
        if case .bots(let ids) = entries[0].scope {
            XCTAssertEqual(["b1", "b2"], ids)
        } else { XCTFail("应为 bots 作用域") }
        if case .all = entries[1].scope {} else { XCTFail("字符串 scope 为 all") }
        let store = try XCTUnwrap(SecretsSettings.storeStatus(state))
        XCTAssertTrue(store.locked && store.isEncrypted)
        XCTAssertNil(store.source)
        XCTAssertEqual("missing-passphrase", store.reason)
        XCTAssertEqual(2, SecretsSettings.bots(state).count)
    }

    func testSecretsNormalizeAndValidate() {
        XCTAssertEqual("MY_KEY", SecretsSettings.normalizeName(" dsh_secret_my-key "))
        XCTAssertEqual("MY_KEY", SecretsSettings.normalizeName("$env:dsh_secret_my_key"))
        XCTAssertEqual("MY_KEY", SecretsSettings.normalizeName("$MY_KEY"))
        XCTAssertEqual("MY_KEY", SecretsSettings.normalizeName("my  key"))      // 连续空白折叠为单个 _
        XCTAssertEqual("MY_KEY", SecretsSettings.normalizeName("MY--KEY"))
        XCTAssertNotNil(SecretsSettings.nameProblem("密钥"))                      // 非 ASCII 拒绝
        XCTAssertNotNil(SecretsSettings.nameProblem("MY_É"))
        XCTAssertNil(SecretsSettings.nameProblem("GOOD_NAME"))
        XCTAssertNotNil(SecretsSettings.nameProblem(""))
        XCTAssertNotNil(SecretsSettings.nameProblem("1BAD"))
        XCTAssertNotNil(SecretsSettings.nameProblem("BAD NAME!"))  // 规范化后仍含非法字符
        XCTAssertNil(SecretsSettings.nameProblem("bad-lower"))      // 规范化为 BAD_LOWER 合法
        XCTAssertNil(SecretsSettings.valueProblem(" abcd "))
        XCTAssertNotNil(SecretsSettings.valueProblem("  abc  "))
        XCTAssertNotNil(SecretsSettings.valueProblem(String(repeating: "x", count: 16385)))
        XCTAssertNotNil(SecretsSettings.passphraseProblem("short"))
        XCTAssertNil(SecretsSettings.passphraseProblem(String(repeating: "p", count: 8)))
        XCTAssertNotNil(SecretsSettings.encryptProblem("12345678", "123456789"))
        XCTAssertNil(SecretsSettings.encryptProblem("12345678", "12345678"))
    }

    func testSecretsRequestBodies() {
        XCTAssertEqual(#"{"name":"MY_KEY","value":"v","purpose":"","scope":"all"}"#, SecretsSettings.Requests.setNew(" my-key ", " v "))
        XCTAssertEqual(#"{"name":"K","value":"v","purpose":"p","scope":["b1","b2"]}"#,
                       SecretsSettings.Requests.setNew("k", "v", purpose: "p", scope: .bots(["b1", "b2"])))
        XCTAssertEqual(#"{"name":"K","value":"v"}"#, SecretsSettings.Requests.replaceValue("k", " v "))
        XCTAssertEqual(#"{"name":"K","scope":["b1"]}"#, SecretsSettings.Requests.update("k", scope: .bots(["b1"])))
        XCTAssertEqual(#"{"name":"K","purpose":"p"}"#, SecretsSettings.Requests.update("k", purpose: " p "))
        XCTAssertEqual(#"{"name":"K"}"#, SecretsSettings.Requests.delete("k"))
        XCTAssertEqual(#"{"passphrase":"p w"}"#, SecretsSettings.Requests.unlock("p w"))
        XCTAssertEqual("{}", SecretsSettings.Requests.store())
    }

    func testSecretsMetaLine() {
        let bots = [SecretsSettings.BotRef(id: "b1", name: "甲"), SecretsSettings.BotRef(id: "b2", name: "乙")]
        let entry = SecretsSettings.Entry(name: "K", purpose: "", scope: .all, requestedBy: nil,
                                          createdAt: 1000, updatedAt: 2000, lastUsedAt: nil)
        let line = SecretsSettings.metaLine(entry, bots, now: 4000, zone: TimeZone(identifier: "Asia/Shanghai")!)
        XCTAssertTrue(line.contains("你"))
        XCTAssertTrue(line.contains("更新于"))
        XCTAssertTrue(line.contains("尚未使用"))
        XCTAssertEqual("所有 Bot", SecretsSettings.scopeSummary(.all, bots))
        XCTAssertEqual("甲、乙", SecretsSettings.scopeSummary(.bots(["b1", "b2"]), bots))
        XCTAssertTrue(SecretsSettings.scopeSummary(.bots(["gone"]), bots).contains("无 Bot"))
    }

    // ---- ConnectorSettings ----

    private let connectorsView = #"""
    {"connectors":[
      {"id":"github","name":"GitHub","category":"dev","about":"Repositories, issues, and pull requests",
       "auth":{"kind":"oauth","token":true,"client":{"id":"public","deviceFlow":true}},
       "state":"ready","account":"octocat","readOnly":false,"offFor":["b2"],"tools":3},
      {"id":"linear","name":"Linear","category":"work","about":"Issues, projects, and cycles",
       "auth":{"kind":"oauth","token":false},"state":"off"},
      {"id":"sentry","name":"Sentry","category":"dev","about":"Errors, traces, and releases",
       "auth":{"kind":"key","keyUrl":"https://sentry.io/settings"},"state":"error","error":"bad key"},
      {"id":"slack","name":"Slack","category":"work","about":"Channels and messages",
       "auth":{"kind":"oauth","token":false,"clientSetup":{"kind":"oauth","appUrl":"https://api.slack.com/apps"}},
       "state":"needs-client"},
      {"id":"mail","name":"Mail"},
      {"id":"custom-1","name":"My MCP","category":"custom","auth":{"kind":"custom"},"state":"ready","custom":true},
      {"name":"no id"},
      "junk"
    ],
    "mail":{"accounts":[{"id":"m1","address":"a@b.c","provider":"qq","auth":"password"}],"google":false,
      "allowedRecipients":["x@y.z"],"noDraftFor":["b1"],"pending":[]}}
    """#

    private func viewState() throws -> JsonObject {
        try obj(#"{"connectors":\#(connectorsView)}"#.replacingOccurrences(of: "\\#(", with: ""))
    }

    func testConnectorDecodeAndGating() throws {
        XCTAssertFalse(ConnectorSettings.has(nil))
        let state = try obj("{\"connectors\":\(connectorsView)}")
        XCTAssertTrue(ConnectorSettings.has(state))
        let view = try XCTUnwrap(ConnectorSettings.view(state))
        XCTAssertEqual(5, view.rows.count) // mail 行与无 id 行被剔除
        XCTAssertEqual(1, view.mail.accounts.count)
        let gh = view.rows[0]
        XCTAssertEqual("github", gh.id)
        XCTAssertEqual("public", gh.auth.clientId)
        XCTAssertTrue(gh.auth.token && gh.auth.deviceFlow)
        XCTAssertFalse(gh.readOnly!)
        XCTAssertEqual(["b2"], gh.offFor)
        XCTAssertEqual(3, gh.tools)
        // import 应答 {view, created} 解包
        let wrapped = try obj("{\"created\":1,\"view\":\(connectorsView)}")
        XCTAssertNotNil(ConnectorSettings.decodeView(.object(wrapped)))
    }

    func testConnectorStatusTextAndActions() throws {
        let view = try XCTUnwrap(ConnectorSettings.view(try obj("{\"connectors\":\(connectorsView)}")))
        let gh = view.rows[0]
        XCTAssertEqual("已连接：octocat · 3 个工具", ConnectorSettings.statusText(gh))
        XCTAssertEqual("仓库、issue 和 PR", ConnectorSettings.aboutText(gh.about))
        I18n.lang = .en
        XCTAssertEqual("Repositories, issues, and pull requests", ConnectorSettings.aboutText(gh.about))
        I18n.lang = .zh
        let sentry = view.rows[2]
        XCTAssertEqual("无法连接：bad key", ConnectorSettings.statusText(sentry))
        XCTAssertEqual([ConnectorSettings.Action.retry, .disconnect], ConnectorSettings.actions(sentry))
        // 视图无 needs-sign-in 行：改用内联构造验证该状态的动作
        let stale = ConnectorSettings.Row(id: "gh2", name: "GH", category: "dev", about: "",
                                          auth: ConnectorSettings.Auth(kind: "oauth", token: false, clientId: nil, deviceFlow: false,
                                                                       keyUrl: nil, clientSetupKind: nil, clientSetupAppUrl: nil),
                                          state: ConnectorSettings.needsSignIn, error: nil, account: "u", readOnly: true,
                                          offFor: [], tools: 0, custom: false, pending: nil, redirectUri: nil)
        XCTAssertEqual([ConnectorSettings.Action.signInAgain, .disconnect], ConnectorSettings.actions(stale))
        let linear = view.rows[1]
        XCTAssertEqual([ConnectorSettings.Action.connect], ConnectorSettings.actions(linear))
        XCTAssertEqual(ConnectorSettings.ConnectKind.signIn, ConnectorSettings.connectKind(linear))
        XCTAssertEqual(ConnectorSettings.ConnectKind.key, ConnectorSettings.connectKind(sentry))
        XCTAssertEqual(ConnectorSettings.ConnectKind.signIn, ConnectorSettings.connectKind(gh)) // 有内置客户端
        XCTAssertEqual([ConnectorSettings.Action.remove], ConnectorSettings.actions(view.rows.first { $0.custom } ?? gh))
        let slack = view.rows[3]
        XCTAssertTrue(ConnectorSettings.actions(slack).isEmpty)
        XCTAssertTrue(ConnectorSettings.showClientForm(slack))
        XCTAssertTrue(ConnectorSettings.showReadOnly(gh))
        XCTAssertFalse(ConnectorSettings.showReadOnly(linear))
        XCTAssertEqual("github.com/x", ConnectorSettings.hostOf("https://github.com/x"))
    }

    func testConnectorSectionsAndBotRows() throws {
        let view = try XCTUnwrap(ConnectorSettings.view(try obj("{\"connectors\":\(connectorsView)}")))
        let sections = ConnectorSettings.sections(view, query: "")
        // sentry(error)与 slack(needs-client)都算已连接（isConnected=state!=off）；linear 未连接归工作
        XCTAssertEqual(["connected", "work"], sections.map(\.key))
        XCTAssertEqual(["mail", "github", "sentry", "slack", "custom-1"], sections[0].entries.map(\.id))
        XCTAssertEqual(["linear"], sections[1].entries.map(\.id))
        let search = ConnectorSettings.sections(view, query: "github")
        XCTAssertEqual(1, search.count)
        XCTAssertEqual("Results", search[0].title.replacingOccurrences(of: "搜索结果", with: "Results"))
        XCTAssertEqual(1, search[0].entries.count)
        XCTAssertEqual(["github", "custom-1"], ConnectorSettings.botRows(view).map(\.id))
        let gh = view.rows[0]
        XCTAssertEqual(["b2", "b1"], ConnectorSettings.offForToggled(gh, botId: "b1", on: false))
        XCTAssertEqual([], ConnectorSettings.offForToggled(gh, botId: "b2", on: true))
    }

    func testConnectorAddValidationAndRequests() {
        XCTAssertNil(ConnectorSettings.addProblem(kind: .url, name: "n", url: "https://x.dev/sse", command: ""))
        XCTAssertNil(ConnectorSettings.addProblem(kind: .url, name: "n", url: "http://127.0.0.1:3333/sse", command: ""))
        XCTAssertNotNil(ConnectorSettings.addProblem(kind: .url, name: "", url: "https://x", command: ""))
        XCTAssertNotNil(ConnectorSettings.addProblem(kind: .url, name: "n", url: "http://x.dev", command: ""))
        XCTAssertNotNil(ConnectorSettings.addProblem(kind: .command, name: "n", url: "", command: " "))
        let items = ConnectorSettings.importItems(Json.parse(#"[{"source":"claude","name":"fs","command":"npx","args":["-y"]}]"#))
        XCTAssertEqual(1, items.count)
        XCTAssertEqual("npx -y", items[0].target)
        XCTAssertEqual("Claude Desktop", ConnectorSettings.sourceLabel("claude"))
        XCTAssertEqual(#"{"id":"github"}"#, ConnectorSettings.Requests.connect("github"))
        XCTAssertEqual(#"{"id":"sentry","key":"sk-1"}"#, ConnectorSettings.Requests.connectKey("sentry", " sk-1 "))
        XCTAssertEqual(#"{"id":"github","token":"gho_1"}"#, ConnectorSettings.Requests.connectToken("github", " gho_1 "))
        XCTAssertEqual(#"{"id":"slack","clientId":"123","clientSecret":"s"}"#, ConnectorSettings.Requests.client("slack", "123", "s"))
        XCTAssertEqual(#"{"id":"slack","clientId":"123"}"#, ConnectorSettings.Requests.client("slack", " 123 ", " "))
        XCTAssertEqual(#"{"id":"github","readOnly":true}"#, ConnectorSettings.Requests.setReadOnly("github", true))
        XCTAssertEqual(#"{"id":"github","offFor":["b1","b2"]}"#, ConnectorSettings.Requests.setOffFor("github", ["b1", "b2"]))
        XCTAssertEqual(#"{"name":"n","url":"https://x","oauth":true}"#, ConnectorSettings.Requests.addUrl("n", "https://x", oauth: true))
        XCTAssertEqual(#"{"name":"n","command":"npx -y"}"#, ConnectorSettings.Requests.addCommand("n", "npx -y"))
        XCTAssertEqual(#"{"items":[{"source":"claude","name":"fs"}]}"#, ConnectorSettings.Requests.import(items))
        XCTAssertEqual("{}", ConnectorSettings.Requests.importScan())
        XCTAssertTrue(ConnectorSettings.slowEndpoints.contains("connector-connect"))
        XCTAssertTrue(ConnectorSettings.slowEndpoints.contains("mail-send-answer"))
    }

    // ---- MailSettings ----

    func testMailDecodeSummaryAndGuides() throws {
        let mail = MailSettings.decode(try obj(#"{"accounts":[{"id":"m1","address":"a@qq.com","provider":"qq","auth":"password"},{"id":"","address":"x"}],"google":true,"allowedRecipients":["r@x.com"],"noDraftFor":["b1"],"pending":[{"url":"https://google.auth","address":"g@x.com"},{"url":""}]}"#).self)
        XCTAssertEqual(1, mail.accounts.count)
        XCTAssertTrue(mail.google)
        XCTAssertEqual(["r@x.com"], mail.allowedRecipients)
        XCTAssertEqual(1, mail.pending.count)
        XCTAssertEqual("已连接：a@qq.com", MailSettings.summary(mail))
        XCTAssertEqual("qq", MailSettings.guessProvider("a@foxmail.com"))
        XCTAssertEqual("gmail", MailSettings.guessProvider("a@googlemail.com"))
        XCTAssertNil(MailSettings.guessProvider("a@unknown.com"))
        XCTAssertEqual("163", MailSettings.chosenProvider(picked: nil, address: "a@163.com"))
        XCTAssertEqual("163", MailSettings.chosenProvider(picked: "163", address: "a@qq.com"))
        XCTAssertNotNil(MailSettings.guide("qq"))
        XCTAssertEqual("应用专用密码", MailSettings.guide("gmail")?.label)
        XCTAssertEqual("授权码", MailSettings.guide("163")?.label)
        XCTAssertEqual("应用专用密码", MailSettings.guide("icloud")?.label)
        XCTAssertNil(MailSettings.guide("other"))
        XCTAssertEqual("密码或应用专用密码", MailSettings.passwordLabel("other"))
    }

    func testMailAddValidationAndRequests() {
        XCTAssertNil(MailSettings.addProblem("a@qq.com", "authcode", "qq", "", ""))
        XCTAssertNotNil(MailSettings.addProblem("bad", "p", "qq", "", ""))
        XCTAssertNotNil(MailSettings.addProblem("a@qq.com", " ", "qq", "", ""))
        XCTAssertNotNil(MailSettings.addProblem("a@x.com", "p", "other", "imap.x.com", ""))
        XCTAssertTrue(MailSettings.validAddress("a.b+c@x.co.uk"))
        XCTAssertFalse(MailSettings.validAddress("a@x"))
        XCTAssertEqual(#"{"address":"a@qq.com","password":"p","provider":"qq","imapHost":"","smtpHost":""}"#,
                       MailSettings.Requests.add(" a@qq.com ", "p", "qq", " ", " "))
        XCTAssertEqual(#"{"address":"g@x.com","google":true}"#, MailSettings.Requests.addGoogle(" g@x.com "))
        XCTAssertEqual(#"{"id":"m1"}"#, MailSettings.Requests.remove("m1"))
        XCTAssertEqual(#"{"removeRecipient":"r@x.com"}"#, MailSettings.Requests.removeRecipient("r@x.com"))
        XCTAssertEqual(#"{"botId":"b1","noDraft":false}"#, MailSettings.Requests.botDirectOff("b1"))
        XCTAssertEqual(#"{"address":"a@qq.com","input":"123456"}"#, MailSettings.Requests.signInCode("a@qq.com", " 123456 "))
        XCTAssertEqual(#"{"input":"123456"}"#, MailSettings.Requests.signInCode(nil, "123456"))
        let fields = MailSettings.Fields(to: " r@x.com ", cc: "", bcc: "", subject: " s ", body: "b\nc")
        XCTAssertEqual(#"{"requestId":"r1","choice":"send","fields":{"to":"r@x.com","cc":"","bcc":"","subject":"s","body":"b\nc"},"rule":"allow-recipient"}"#,
                       MailSettings.Requests.sendAnswer("r1", send: true, fields: fields, rule: .allowRecipient))
        XCTAssertEqual(#"{"requestId":"r1","choice":"cancel","rule":"require-approval"}"#,
                       MailSettings.Requests.sendAnswer("r1", send: false, fields: nil, rule: .requireApproval))
        XCTAssertTrue(MailSettings.canSend(fields))
        XCTAssertFalse(MailSettings.canSend(MailSettings.Fields(to: " ", cc: "", bcc: "", subject: "", body: "")))
    }

    func testMailSendCardsAndRules() throws {
        let state = try obj(#"{"connectors":{"mail":{"accounts":[{"id":"m1","address":"me@qq.com"}]}},"mailRequests":{"b1":[{"id":"s1","to":"r@x.com","subject":"hi","attachments":["a.txt"],"status":"pending"},{"id":"s2","status":"sent"},{"id":"s3","sessionId":"other","status":"pending"},{"id":"s4","sessionId":"cur","attachmentDetails":[{"name":"b.pdf","size":1048576},{"name":""}],"status":"pending"}]},"bots":[{"id":"b1","name":"甲"}]}"#)
        let sends = MailSettings.pendingSends(state, botId: "b1", sessionIds: ["cur"])
        XCTAssertEqual(["s1", "s4"], sends.map(\.id))
        XCTAssertEqual("a.txt", sends[0].attachments[0].name)
        XCTAssertEqual("b.pdf (1.0 MB)", MailSettings.attachmentsText(sends[1]))
        // sends[0].account 为 nil：回退空串；带账号的请求经内联构造验证
        XCTAssertEqual("", MailSettings.fromAddress(state, request: sends[0]))
        let withAccount = MailSettings.SendRequest(id: "s9", sessionId: nil, account: "m1", to: "", cc: "", bcc: "",
                                                   subject: "", body: "", attachments: [], status: nil)
        XCTAssertEqual("me@qq.com", MailSettings.fromAddress(state, request: withAccount))
        XCTAssertEqual("1.0 MB", MailSettings.humanSize(1048576))
        XCTAssertEqual("2 KB", MailSettings.humanSize(2048))
        XCTAssertEqual("512 B", MailSettings.humanSize(512))
        let mail = MailSettings.decode(state["connectors"]?.objectValue?["mail"]?.objectValue)
        XCTAssertEqual(1, mail.accounts.count)
        XCTAssertTrue(MailSettings.rules(mail, state).isEmpty) // 该 state 的 mail 无规则字段
        let withRules = MailSettings.decode(try obj(#"{"allowedRecipients":["r@x.com"],"noDraftFor":["b1"]}"#))
        let rules = MailSettings.rules(withRules, state)
        XCTAssertEqual(2, rules.count)
        if case .recipient(let address) = rules[0] {
            XCTAssertEqual("r@x.com", address)
        } else { XCTFail("首条应为收件人") }
        if case .bot(let botId, let name) = rules[1] {
            XCTAssertEqual("b1", botId)
            XCTAssertEqual("甲", name)
        } else { XCTFail("应为 bot 规则") }
    }
}
