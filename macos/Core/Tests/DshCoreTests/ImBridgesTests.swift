import XCTest
@testable import DshCore

/// macos-im-schedules-usage：ImBridges（state.im/imStatus 解码、状态文案、标题与目标、
/// 平台目录、添加校验、扫码登录应答、请求体），与 Kotlin ImBridgesTest 同语义同夹具。
final class ImBridgesTests: XCTestCase {
    override func setUp() {
        super.setUp()
        I18n.source = nil
        I18n.lang = .zh
    }

    /// 0.3.10 state.im（im/index.js imView/viewOf）与 live imStatus（imStatusView）形态。
    let state = Json.parse(
        #"""
        {"bots":[{"id":"b1","name":"小助手"},{"id":"b2","name":"研究员"}],
         "rooms":[{"id":"r1","name":"项目群"}],
         "im":{"platforms":["telegram","weixin","feishu","future-im"],
           "connections":[
             {"id":"im_a1","platform":"telegram","account":{"id":"1","name":"@ds_bot"},"botId":"b1",
              "settings":{},"secrets":["token"],"enabled":true,
              "paired":[{"id":"u1","name":"Alice","at":1}],
              "requests":[{"id":"u2","name":"Bob","chatKey":"u2","chatKind":"direct","at":2}],
              "chats":{"u1":{"kind":"direct","title":"","at":1},"g9":{"kind":"group","title":"运维群","target":{"roomId":"r1"},"at":3},"g8":{"kind":"group","at":4}},
              "createdAt":1},
             {"id":"im_b2","platform":"feishu","account":null,"botId":"b2","settings":{"domain":"lark","appId":"cli_x"},
              "secrets":["appSecret"],"enabled":true,"paired":[],"requests":[],"chats":{},"createdAt":2},
             {"id":"im_c3","platform":"qq","account":null,"botId":null,"enabled":false,"paired":[],"requests":[],"chats":{}},
             {"platform":"x"}
           ]},
         "imStatus":{"im_a1":{"state":"ready","at":5},"im_b2":{"state":"error","error":"app secret invalid","at":6},"im_c3":{"state":"ready","at":7}}}
        """#
    )!.objectValue!

    func testGatingByImObjectPresence() {
        XCTAssertTrue(ImBridges.has(state))
        XCTAssertFalse(ImBridges.has(Json.parse(#"{"im":[]}"#)!.objectValue!))
        XCTAssertFalse(ImBridges.has(nil))
        XCTAssertNil(ImBridges.view(Json.parse(#"{}"#)!.objectValue!))
    }

    func testDecodesConnectionsChatsAndRequests() {
        let v = ImBridges.view(state)!
        XCTAssertEqual(["im_a1", "im_b2", "im_c3"], v.connections.map(\.id))
        let a = v.connections[0]
        XCTAssertEqual("@ds_bot", a.accountName)
        XCTAssertEqual([ImBridges.Paired(id: "u1", name: "Alice")], a.paired)
        XCTAssertEqual([ImBridges.Request(id: "u2", name: "Bob", chatKey: "u2", chatKind: "direct")], a.requests)
        XCTAssertEqual(["u1", "g9", "g8"], a.chats.map(\.key))
        XCTAssertEqual("运维群", a.chats[1].title)
        XCTAssertEqual(ImBridges.Target(botId: nil, roomId: "r1"), a.chats[1].target)
        XCTAssertNil(a.chats[0].title) // 空标题按 nil
        XCTAssertEqual("lark", v.connections[1].settings["domain"])
        XCTAssertFalse(v.connections[2].enabled)
        XCTAssertEqual("direct", a.chats[0].kind)
        XCTAssertEqual(["telegram", "weixin", "feishu", "future-im"], v.platforms)
        XCTAssertEqual(ImBridges.statusOf(state, "im_a1"), ImBridges.Status(state: "ready", error: nil))
        XCTAssertNil(ImBridges.statusOf(state, "missing"))
    }

    func testStateTextFollowsWebStateOf() {
        let v = ImBridges.view(state)!
        let a = v.connections[0], b = v.connections[1], c = v.connections[2]
        XCTAssertEqual("已连接", ImBridges.stateText(a, ImBridges.statusOf(state, a.id)))
        XCTAssertEqual("无法连接：app secret invalid", ImBridges.stateText(b, ImBridges.statusOf(state, b.id)))
        XCTAssertEqual("已停用", ImBridges.stateText(c, ImBridges.statusOf(state, c.id))) // 停用优先于 ready
        XCTAssertEqual("连接中…", ImBridges.stateText(a, nil))
        XCTAssertEqual("正在重试…", ImBridges.stateText(a, ImBridges.Status(state: "retrying", error: nil)))
        I18n.lang = .en
        XCTAssertEqual("Connected", ImBridges.stateText(a, ImBridges.statusOf(state, a.id)))
        XCTAssertEqual("Retrying…", ImBridges.stateText(a, ImBridges.Status(state: "retrying", error: nil)))
    }

    func testTitlesChatNamesAndTargets() {
        let v = ImBridges.view(state)!
        let a = v.connections[0]
        XCTAssertEqual("@ds_bot", ImBridges.title(a))
        XCTAssertEqual("飞书 / Lark", ImBridges.title(v.connections[1]))
        XCTAssertEqual("微信", ImBridges.title(ImBridges.Conn(id: "w", platform: "weixin", accountName: "WeChat", botId: nil, settings: [:], enabled: true, paired: [], requests: [], chats: [])))
        XCTAssertTrue(ImBridges.openable("https://liteapp.weixin.qq.com/q/x"))
        XCTAssertFalse(ImBridges.openable("weixin://x"))
        XCTAssertEqual("Alice", ImBridges.chatName(a, a.chats[0])) // 无标题回退配对名
        XCTAssertEqual("运维群", ImBridges.chatName(a, a.chats[1]))
        XCTAssertEqual("私聊", ImBridges.chatName(a, a.chats[2]))
        XCTAssertEqual("项目群", ImBridges.targetName(state, a.chats[1].target))
        XCTAssertEqual("小助手", ImBridges.targetName(state, ImBridges.Target(botId: "b1", roomId: nil)))
        XCTAssertNil(ImBridges.targetName(state, nil))
        XCTAssertNil(ImBridges.targetName(state, ImBridges.Target(botId: nil, roomId: "missing")))
        XCTAssertEqual(["b1=小助手", "b2=研究员"], ImBridges.bots(state).map { $0.0 + "=" + $0.1 })
        XCTAssertEqual(["r1=项目群"], ImBridges.rooms(state).map { $0.0 + "=" + $0.1 })
    }

    func testWaitingRequestsSpanConnections() {
        let v = ImBridges.view(state)!
        XCTAssertEqual(["im_a1:u2"], ImBridges.waiting(v).map { pair in pair.0.id + ":" + pair.1.id })
        let view2 = ImBridges.View(
            connections: [
                ImBridges.Conn(id: "x", platform: "telegram", accountName: nil, botId: nil, settings: [:], enabled: true,
                               paired: [], requests: [ImBridges.Request(id: "r1", name: "R1", chatKey: nil, chatKind: nil)],
                               chats: []),
                ImBridges.Conn(id: "y", platform: "telegram", accountName: nil, botId: nil, settings: [:], enabled: true,
                               paired: [], requests: [ImBridges.Request(id: "r2", name: "R2", chatKey: nil, chatKind: nil)],
                               chats: []),
            ],
            platforms: []
        )
        XCTAssertEqual(["x:r1", "y:r2"], ImBridges.waiting(view2).map { pair in pair.0.id + ":" + pair.1.id })
    }

    func testAddablePlatformsFollowRemoteListInCatalogOrder() {
        let v = ImBridges.view(state)!
        // 远端顺序；未内置表单的平台不可添加
        XCTAssertEqual(["telegram", "weixin", "feishu"], ImBridges.addablePlatforms(v).map(\.id))
        XCTAssertEqual(["future-im"], ImBridges.unknownPlatforms(v))
        let reordered = ImBridges.View(connections: v.connections, platforms: ["weixin", "telegram"])
        XCTAssertEqual(["weixin", "telegram"], ImBridges.addablePlatforms(reordered).map(\.id))
        let unknown = ImBridges.platformOf("future-im")
        XCTAssertEqual("future-im", unknown.name)
        XCTAssertTrue(unknown.fields.isEmpty)
        XCTAssertEqual("Telegram", ImBridges.platformOf("telegram").name)
        XCTAssertEqual("飞书 / Lark", ImBridges.platformOf("feishu").name)
        // 平台目录要素：步骤、链接与飞书 Lark 链接
        let feishu = ImBridges.platformOf("feishu")
        XCTAssertEqual(4, feishu.steps.count)
        XCTAssertEqual("https://open.feishu.cn/app", feishu.link?.0)
        XCTAssertEqual("https://open.larksuite.com/app", ImBridges.linkOf(feishu, domain: "lark")?.0)
        XCTAssertEqual("https://open.feishu.cn/app", ImBridges.linkOf(feishu, domain: "feishu")?.0)
        XCTAssertTrue(ImBridges.platformOf("weixin").qrLogin)
        XCTAssertEqual(8, ImBridges.platforms.count)
    }

    func testAddValidationAndFormDefaults() {
        let feishu = ImBridges.platformOf("feishu")
        XCTAssertEqual("先选择对话的 Bot", ImBridges.addProblem(feishu, "", ["appId": "a", "appSecret": "s"]))
        XCTAssertEqual("填写 App Secret", ImBridges.addProblem(feishu, "b1", ["appId": "a", "appSecret": " "]))
        XCTAssertNil(ImBridges.addProblem(feishu, "b1", ["appId": "a", "appSecret": "s"])) // 选项字段不必填
        let values = ImBridges.formValues(feishu, ["appId": "a", "appSecret": "s"])
        XCTAssertEqual(["domain=feishu", "appId=a", "appSecret=s"], values.map { $0.0 + "=" + $0.1 })
        XCTAssertEqual("lark", ImBridges.formValues(feishu, ["domain": "lark"]).first { $0.0 == "domain" }?.1)
        XCTAssertEqual("feishu", ImBridges.formValues(feishu, ["domain": "bogus"]).first { $0.0 == "domain" }?.1)
    }

    func testLoginAnswers() {
        let start = ImBridges.loginStart(Json.parse(#"{"loginId":"L1","qr":"https://liteapp.weixin.qq.com/q/x","expiresAt":1795500000000,"botId":"b1"}"#))!
        XCTAssertEqual("L1", start.loginId)
        XCTAssertEqual(Int64(1_795_500_000_000), start.expiresAt)
        XCTAssertNil(ImBridges.loginStart(Json.parse(#"{"loginId":"L1"}"#)))
        XCTAssertEqual("scanned", ImBridges.loginStatus(Json.parse(#"{"status":"scanned"}"#)))
        XCTAssertEqual("done", ImBridges.loginStatus(Json.parse(#"{"status":"done","id":"im_x"}"#)))
        XCTAssertEqual("waiting", ImBridges.loginStatus(Json.parse(#"{"status":"wait"}"#)))
        XCTAssertEqual("waiting", ImBridges.loginStatus(nil))
        XCTAssertEqual("正在获取二维码…", ImBridges.loginCaption("waiting", hasCode: false))
        XCTAssertEqual("用微信扫码", ImBridges.loginCaption("waiting", hasCode: true))
        XCTAssertEqual("二维码已过期", ImBridges.loginCaption("expired", hasCode: true))
        XCTAssertTrue(ImBridges.slowEndpoints.contains("im-login-wait") && ImBridges.slowEndpoints.contains("im-add"))
    }

    func testRequestBodiesMatchUpstreamEndpoints() {
        XCTAssertEqual(
            #"{"platform":"feishu","botId":"b1","fields":{"domain":"lark","appId":"cli_x","appSecret":"s3"}}"#,
            ImBridges.Requests.add("feishu", "b1", [("domain", "lark"), ("appId", " cli_x "), ("appSecret", "s3")])
        )
        XCTAssertEqual(#"{"id":"im_a1","enabled":false}"#, ImBridges.Requests.setEnabled("im_a1", false))
        XCTAssertEqual(#"{"id":"im_a1","botId":"b2"}"#, ImBridges.Requests.setBot("im_a1", "b2"))
        XCTAssertEqual(#"{"id":"im_a1"}"#, ImBridges.Requests.remove("im_a1"))
        XCTAssertEqual(#"{"id":"im_a1"}"#, ImBridges.Requests.retry("im_a1"))
        XCTAssertEqual(#"{"id":"im_a1","senderId":"u2","allow":true}"#, ImBridges.Requests.pair("im_a1", "u2", true))
        XCTAssertEqual(#"{"id":"im_a1","senderId":"u1"}"#, ImBridges.Requests.unpair("im_a1", "u1"))
        XCTAssertEqual(#"{"id":"im_a1","chatKey":"g9","target":{"roomId":"r1"}}"#, ImBridges.Requests.bindChat("im_a1", "g9", ImBridges.Target(botId: nil, roomId: "r1")))
        XCTAssertEqual(#"{"id":"im_a1","chatKey":"g9","target":{"botId":"b1"}}"#, ImBridges.Requests.bindChat("im_a1", "g9", ImBridges.Target(botId: "b1", roomId: nil)))
        XCTAssertEqual(#"{"id":"im_a1","chatKey":"g9","target":null}"#, ImBridges.Requests.bindChat("im_a1", "g9", nil))
        XCTAssertEqual(#"{"id":"im_a1","chatKey":"u1","remove":true}"#, ImBridges.Requests.removeChat("im_a1", "u1"))
        XCTAssertEqual(#"{"platform":"weixin","botId":"b1"}"#, ImBridges.Requests.loginStart("weixin", "b1"))
        XCTAssertEqual(#"{"platform":"weixin","botId":"b1","loginId":"L1"}"#, ImBridges.Requests.loginWait("weixin", "b1", "L1"))
    }
}
