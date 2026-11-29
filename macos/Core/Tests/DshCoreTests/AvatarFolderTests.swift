import XCTest
@testable import DshCore

/// macos-avatars-folders：AvatarLibrary（魔数与上限、data URL 往返、应答解码、方形裁剪、请求体）
/// 与 WorkFolders（overview/listing 解码、visible、unquote/isFullPath、ListingGate、请求体），
/// 与 Kotlin 同语义同夹具。
final class AvatarFolderTests: XCTestCase {
    private func obj(_ text: String) throws -> JsonObject {
        try XCTUnwrap(Json.parse(text)?.objectValue)
    }

    private func jpeg(_ size: Int) -> [UInt8] {
        var bytes = [UInt8](repeating: 0, count: size)
        bytes[0] = 0xFF
        bytes[1] = 0xD8
        bytes[2] = 0xFF
        return bytes
    }

    // MARK: - AvatarLibrary

    func testLimitsMatchUpstream() {
        // (160000 - "data:image/jpeg;base64,".count) / 4 * 3
        XCTAssertEqual(23, "data:image/jpeg;base64,".utf8.count)
        XCTAssertEqual(119_982, AvatarLibrary.maxBytes)
        guard case .ok(let ok) = AvatarLibrary.encode(jpeg(AvatarLibrary.maxBytes)) else {
            return XCTFail("应通过上限")
        }
        XCTAssertLessThanOrEqual(ok.url.utf8.count, AvatarLibrary.maxUrl)
        XCTAssertEqual("image/jpeg", ok.mime)
        guard case .bad(let problem) = AvatarLibrary.encode(jpeg(AvatarLibrary.maxBytes + 1)) else {
            return XCTFail("应超限")
        }
        XCTAssertEqual(.tooLarge, problem)
    }

    func testMagicNumbers() {
        let png: [UInt8] = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0, 0]
        XCTAssertEqual("image/png", AvatarLibrary.mimeOf(png))
        XCTAssertEqual("image/jpeg", AvatarLibrary.mimeOf(jpeg(4)))
        XCTAssertEqual("image/gif", AvatarLibrary.mimeOf(Array("GIF89a....".utf8)))
        XCTAssertEqual("image/gif", AvatarLibrary.mimeOf(Array("GIF87a".utf8)))
        XCTAssertEqual("image/webp", AvatarLibrary.mimeOf(Array("RIFF\u{0}\u{0}\u{0}\u{0}WEBPVP8 ".utf8)))
        XCTAssertNil(AvatarLibrary.mimeOf(Array("<svg></svg>".utf8)))
        XCTAssertNil(AvatarLibrary.mimeOf([]))
        guard case .bad(let problem) = AvatarLibrary.encode(Array("hello".utf8)) else {
            return XCTFail("应非图片")
        }
        XCTAssertEqual(.notImage, problem)
        XCTAssertTrue([AvatarLibrary.Problem.tooLarge, .notImage].allSatisfy { !AvatarLibrary.problemText($0).isEmpty })
    }

    func testDataUrlRoundTrip() {
        var bytes = jpeg(300)
        bytes[100] = 42
        guard case .ok(let encoded) = AvatarLibrary.encode(bytes) else { return XCTFail() }
        XCTAssertTrue(encoded.url.hasPrefix("data:image/jpeg;base64,"))
        XCTAssertEqual(bytes, AvatarLibrary.decode(encoded.url))
        XCTAssertNil(AvatarLibrary.decode("https://example.com/a.png"))
        XCTAssertNil(AvatarLibrary.decode("data:image/jpeg,raw"))
        XCTAssertNil(AvatarLibrary.decode("data:image/jpeg;base64,%%%"))
        XCTAssertNil(AvatarLibrary.decode(nil))
    }

    func testDecodePageAndEmptyFixture() throws {
        let empty = AvatarLibrary.decodePage(try TestFixtures.dsbotValue("avatar-library-empty.json"))
        XCTAssertTrue(empty.items.isEmpty)
        XCTAssertEqual(0, empty.total)
        XCTAssertFalse(empty.hasMore)
        let page = AvatarLibrary.decodePage(Json.parse(
            #"""
            {"items":[
              {"id":"aa","name":"猫","mime":"image/jpeg","bytes":1200,"createdAt":1795000000000,"image":"data:image/jpeg;base64,/9j/"},
              {"id":"bb","name":"缺图"},{"image":"data:image/png;base64,AA"},7],
              "total":60,"next":48}
            """#
        ))
        XCTAssertEqual(["aa"], page.items.map(\.id))
        XCTAssertEqual(Int64(1_795_000_000_000), page.items[0].createdAt)
        XCTAssertEqual(Int64(1200), page.items[0].bytes)
        XCTAssertTrue(page.hasMore)
        XCTAssertEqual(48, page.next)
        XCTAssertTrue(AvatarLibrary.decodePage(.null).items.isEmpty)
    }

    func testImportResults() {
        let r = AvatarLibrary.decodeImport(Json.parse(
            #"""
            {"imported":[{"id":"a1","name":"一"},{"id":"a2","name":"二"}],
               "duplicates":[{"id":"a0","name":"旧"}],
               "failed":[{"name":"坏图","message":"The avatar must be a PNG, JPEG, WebP, or GIF image."},{"name":"无原因"}]}
            """#
        ))
        XCTAssertEqual(["一", "二"], r.imported)
        XCTAssertEqual(["旧"], r.duplicates)
        XCTAssertEqual("The avatar must be a PNG, JPEG, WebP, or GIF image.", r.failed[0].message)
        XCTAssertFalse(r.failed[1].message.isEmpty)
        XCTAssertEqual("新增 2 张，重复 1 张，失败 2 张", AvatarLibrary.importSummary(r))
        let none = AvatarLibrary.decodeImport(nil)
        XCTAssertTrue(none.imported.isEmpty && none.failed.isEmpty)
    }

    func testSquareCrop() {
        // 横图：默认居中、边长 = 短边
        XCTAssertEqual(AvatarLibrary.Square(left: 200, top: 0, size: 600), AvatarLibrary.cropSquare(width: 1000, height: 600, zoom: 1, cx: 0.5, cy: 0.5))
        // 放大 2 倍：边长减半，中心不变
        XCTAssertEqual(AvatarLibrary.Square(left: 350, top: 150, size: 300), AvatarLibrary.cropSquare(width: 1000, height: 600, zoom: 2, cx: 0.5, cy: 0.5))
        // 中心推到边外：夹在图内
        XCTAssertEqual(AvatarLibrary.Square(left: 0, top: 0, size: 600), AvatarLibrary.cropSquare(width: 1000, height: 600, zoom: 1, cx: -1, cy: 0))
        XCTAssertEqual(AvatarLibrary.Square(left: 400, top: 0, size: 600), AvatarLibrary.cropSquare(width: 1000, height: 600, zoom: 1, cx: 2, cy: 1))
        // 竖图与缩放夹取（<1 当 1、>4 当 4）
        XCTAssertEqual(AvatarLibrary.Square(left: 0, top: 300, size: 600), AvatarLibrary.cropSquare(width: 600, height: 1200, zoom: 0.5, cx: 0.5, cy: 0.5))
        XCTAssertEqual(150, AvatarLibrary.cropSquare(width: 600, height: 1200, zoom: 9, cx: 0.5, cy: 0.5)?.size)
        XCTAssertNil(AvatarLibrary.cropSquare(width: 0, height: 10, zoom: 1, cx: 0.5, cy: 0.5))
    }

    func testAvatarRequestBodies() {
        XCTAssertEqual(#"{"offset":48}"#, AvatarLibrary.Requests.library(offset: 48))
        XCTAssertEqual(
            #"{"items":[{"name":"猫\"1\"","image":"data:image/jpeg;base64,AA=="},{"name":"b","image":"data:image/png;base64,BB"}]}"#,
            AvatarLibrary.Requests.import(items: [("猫\"1\"", "data:image/jpeg;base64,AA=="), ("b", "data:image/png;base64,BB")])
        )
        XCTAssertEqual(#"{"id":"abc"}"#, AvatarLibrary.Requests.delete(id: "abc"))
        XCTAssertNotNil(Json.parse(AvatarLibrary.Requests.import(items: [])))
        // 设照片保留形象；移除照片只留形象，无形象时清除
        XCTAssertEqual(#"{"id":"b1","avatar":{"shape":"star","image":"data:image/png;base64,AA"}}"#, BotManage.Requests.updatePhoto("b1", "star", "data:image/png;base64,AA"))
        XCTAssertEqual(#"{"id":"b1","avatar":{"image":"data:x"}}"#, BotManage.Requests.updatePhoto("b1", nil, "data:x"))
        XCTAssertEqual(#"{"id":"b1","avatar":{"shape":"star"}}"#, BotManage.Requests.removePhoto("b1", "star"))
        XCTAssertEqual(#"{"id":"b1","avatar":null}"#, BotManage.Requests.removePhoto("b1", nil))
    }

    func testProfileCarriesPhoto() throws {
        let state = try obj(#"{"bots":[{"id":"p","avatar":{"shape":"moon","image":"data:image/png;base64,AA"}},{"id":"r","avatar":{"imageRef":"x"}}]}"#)
        let p = try XCTUnwrap(BotManage.profileOf(state, "p"))
        XCTAssertEqual("data:image/png;base64,AA", p.photo)
        XCTAssertTrue(p.hasPhoto)
        // 引用形态：知道有照片，但没有内嵌图
        let r = try XCTUnwrap(BotManage.profileOf(state, "r"))
        XCTAssertTrue(r.hasPhoto)
        XCTAssertNil(r.photo)
    }

    // MARK: - WorkFolders

    func testDecodeOverviewWithFixtures() throws {
        let overview = try XCTUnwrap(WorkFolders.decodeOverview(try TestFixtures.dsbotValue("folders.json")))
        XCTAssertTrue(overview.canBrowse)
        XCTAssertEqual("browse", overview.picker)
        XCTAssertEqual("/home/user/.dsh/ds-bot/workspace", overview.team)
        XCTAssertEqual(["alpha", "notes"], overview.folders.map(\.title))
        // 缺 path 的最近项跳过；未知 picker 视为 nil
        let odd = try XCTUnwrap(WorkFolders.decodeOverview(Json.parse(
            #"{"team":"/t","picker":"weird","folders":[{"path":"/a","title":"A"},{"title":"缺路径"}]}"#
        )))
        XCTAssertEqual(["/a"], odd.folders.map(\.path))
        XCTAssertNil(odd.picker)
        XCTAssertFalse(odd.canBrowse)
        // picker 为 native 或缺失时不可浏览
        XCTAssertFalse(WorkFolders.decodeOverview(Json.parse(#"{"team":"/t","picker":"native"}"#)).canBrowse)
        XCTAssertFalse(WorkFolders.decodeOverview(Json.parse(#"{"team":"/t"}"#)).canBrowse)
        XCTAssertFalse(WorkFolders.decodeOverview(.null).canBrowse)
    }

    func testDecodeListingWithFixture() throws {
        let listing = try XCTUnwrap(WorkFolders.decodeListing(try TestFixtures.dsbotValue("folder-list-usr.json")))
        XCTAssertEqual("/usr", listing.path)
        XCTAssertNotNil(listing.home)
        XCTAssertFalse(listing.crumbs.isEmpty)
        XCTAssertFalse(listing.entries.isEmpty)
        // 名字回退：path 去尾斜杠取最后一段
        let fallback = try XCTUnwrap(WorkFolders.decodeListing(Json.parse(
            #"{"path":"/h/work/","crumbs":[],"entries":[{"path":"/h/work/","hidden":false}],"truncated":true}"#
        )))
        XCTAssertEqual("work", fallback.entries[0].name)
        XCTAssertTrue(fallback.truncated)
        // 缺 path 的应答按读取失败处理
        XCTAssertNil(WorkFolders.decodeListing(Json.parse(#"{"entries":[]}"#)))
        XCTAssertNil(WorkFolders.decodeListing(nil))
    }

    func testListingErrorFixtureIsBotRefusal() throws {
        // folder-list-missing.json 是错误应答（无 value）：读取层按 BotError bot/refused 处理
        let parsed = try TestFixtures.dsbotJson("folder-list-missing.json")
        if let err = parsed.objectValue?.object("error") {
            XCTAssertEqual("bot/refused", err.string("code"))
            XCTAssertTrue(err.string("message")?.contains("ENOENT") == true)
        } else {
            XCTFail("夹具应为错误应答")
        }
    }

    func testVisibleFiltersHidden() throws {
        let listing = try XCTUnwrap(WorkFolders.decodeListing(Json.parse(
            #"{"path":"/h","crumbs":[{"name":"h","path":"/h"}],"entries":[{"name":"a","path":"/h/a"},{"name":".b","path":"/h/.b","hidden":true}]}"#
        )))
        XCTAssertEqual(["/h/a"], WorkFolders.visible(listing, showHidden: false).map(\.path))
        XCTAssertEqual(2, WorkFolders.visible(listing, showHidden: true).count)
    }

    func testUnquoteAndFullPath() {
        XCTAssertEqual("/a b", WorkFolders.unquote(" \"/a b\" "))
        XCTAssertEqual("/a", WorkFolders.unquote("'/a'"))
        XCTAssertEqual("/a\"", WorkFolders.unquote("/a\""))
        XCTAssertTrue(WorkFolders.isFullPath("/home/u"))
        XCTAssertTrue(WorkFolders.isFullPath("\\\\server\\share"))
        XCTAssertTrue(WorkFolders.isFullPath("~"))
        XCTAssertTrue(WorkFolders.isFullPath("~/x"))
        XCTAssertTrue(WorkFolders.isFullPath("~\\x"))
        XCTAssertTrue(WorkFolders.isFullPath("C:\\Users\\u"))
        XCTAssertTrue(WorkFolders.isFullPath("D:/tools"))
        XCTAssertTrue(WorkFolders.isFullPath(#""/quoted/path""#))
        XCTAssertFalse(WorkFolders.isFullPath("projects/alpha"))
        XCTAssertFalse(WorkFolders.isFullPath("a:b"))
        XCTAssertFalse(WorkFolders.isFullPath(""))
        XCTAssertFalse(WorkFolders.isFullPath(" "))
        XCTAssertFalse(WorkFolders.isFullPath("./x"))
    }

    func testListingGateOnlyAcceptsLatest() {
        let gate = WorkFolders.ListingGate()
        let t1 = gate.next()
        let t2 = gate.next()
        XCTAssertTrue(gate.accept(t2))
        XCTAssertFalse(gate.accept(t1))
        let t3 = gate.next()
        XCTAssertFalse(gate.accept(t2))
        XCTAssertTrue(gate.accept(t3))
    }

    func testFolderRequestBodies() {
        XCTAssertEqual("{}", WorkFolders.Requests.list(path: nil))
        XCTAssertEqual("{}", WorkFolders.Requests.list(path: ""))
        XCTAssertEqual(#"{"path":"/home/u"}"#, WorkFolders.Requests.list(path: "/home/u"))
        XCTAssertEqual(#"{"path":"/new/team"}"#, WorkFolders.Requests.teamWorkspace(path: " /new/team "))
        XCTAssertEqual(#"{"id":"b1","workDir":"/w/a"}"#, WorkFolders.Requests.botFolder(id: "b1", path: " /w/a "))
        XCTAssertEqual(#"{"id":"r1","workDir":""}"#, WorkFolders.Requests.roomFolder(id: "r1", path: ""))
        XCTAssertEqual("/t", WorkFolders.teamOf(Json.parse(#"{"team":"/t"}"#)))
        XCTAssertNil(WorkFolders.teamOf(nil))
    }

    func testRoomStateHelpers() throws {
        let state = try obj(#"{"rooms":[{"id":"r1","name":"项目群","workDir":"/w/notes"},{"id":"r2","name":"闲聊群"}],"bots":[]}"#)
        XCTAssertEqual("/w/notes", WorkFolders.roomFolder(state, "r1"))
        XCTAssertNil(WorkFolders.roomFolder(state, "r2"))
        XCTAssertEqual("项目群", WorkFolders.roomName(state, "r1"))
        XCTAssertNil(WorkFolders.roomName(nil, "r1"))
    }
}
