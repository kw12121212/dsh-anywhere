import XCTest
@testable import DshCore

/// macos-avatar-marks：形象表与「按 Bot id 取默认形象/颜色」必须与网页端 DS-Bot 给出同一结果。
/// 夹具由网页端 `src/client/characters.js` 的原始实现（fnv1a / defaultShape / defaultColor / lookOf）
/// 在 2026-12-07 实跑导出，写死在此以锁定两端一致；网页端改算法时本测试会先红。
final class AvatarShapesTests: XCTestCase {
    /// 网页端 lookOf({id, avatar: {}, color: undefined}) 的实跑结果。
    private let webLooks: [(id: String, shape: String, color: String)] = [
        ("", "gumdrop", "black"),
        ("a", "squircle", "cyan"),
        ("chief", "spark", "blue"),
        ("bot-1", "acorn", "blue"),
        ("bot-2", "kitty", "violet"),
        ("maintenance", "sprout", "yellow"),
        ("管家", "bunny", "magenta"),
        ("脐橙小帮手", "octopus", "cyan"),
        ("dsh-anywhere", "bloom", "red"),
        ("b_01HXYZ", "gumdrop", "green"),
        (String(repeating: "x", count: 60), "sprout", "blue"),
        ("bot:7f3a", "kitty", "blue"),
        ("UPPER-Case", "sprout", "red"),
        ("中文 id 空格", "peanut", "magenta"),
        ("a1b2c3d4e5f6g7h8i9j0", "spark", "red"),
        // 代理对与组合字符：按 UTF-16 码元逐个参与哈希。
        ("\u{1F600}", "sprout", "magenta"),
        ("a\u{1F600}b", "gumdrop", "green"),
        ("ß", "octopus", "blue"),
        ("\u{AC00}", "kitty", "blue"),
        ("\u{00E9}", "bear", "green"),
        ("e\u{0301}", "acorn", "blue"),
    ]

    /// 网页端 fnv1a 的实跑值（32 位无符号）。
    private let webFnv: [(text: String, value: UInt32)] = [
        ("a", 3_826_002_220),
        ("\u{1F600}", 3_409_036_472),
        ("a\u{1F600}b", 2_412_414_209),
        ("ß", 1_510_690_798),
        ("\u{AC00}", 73_554_207),
        ("\u{00E9}", 1_812_687_940),
        ("e\u{0301}", 2_484_688_179),
    ]

    func testShapeTableMatchesWebInventory() {
        // 选形器 20 种（legacy 三种不在内）加 3 种 legacy，键序与网页端 CHARACTERS 一致。
        XCTAssertEqual(
            AvatarShapes.orderedIds,
            [
                "whale", "star", "moon", "cloud", "spark", "bear", "puppy", "kitty", "bunny", "octopus", "sprout",
                "bloom", "acorn", "squircle", "gumdrop", "peanut", "saucer", "beacon", "pebbles", "plus",
                "magnet", "ring", "gem",
            ]
        )
        XCTAssertEqual(AvatarShapes.pickerShapes.count, 20)
        XCTAssertFalse(AvatarShapes.pickerShapes.contains { AvatarShapes.legacyShapes.contains($0) })
        XCTAssertEqual(AvatarShapes.all.count, 23)
        XCTAssertEqual(AvatarShapes.fallbackShape, "gumdrop")
        XCTAssertEqual(AvatarShapes.mainLookShape, "whale")
        XCTAssertEqual(AvatarShapes.mainLookColor, "deepseek")
    }

    func testEveryShapeParsesIntoInBoundsGeometry() {
        for id in AvatarShapes.orderedIds {
            let geometry = AvatarShapes.geometry(shapeId: id)
            // 身体由一个或多个闭合子路径组成（ring 为内外两圈，按 evenodd 填充成环）。
            XCTAssertFalse(geometry.body.isEmpty, "\(id) 的身体应可解析")
            XCTAssertTrue(geometry.body.allSatisfy(\.closed), "\(id) 的身体应闭合")
            XCTAssertGreaterThanOrEqual(geometry.body.map(\.points.count).reduce(0, +), 12, "\(id) 的身体折线点过少")
            XCTAssertEqual(geometry.eyes.count, 2, "\(id) 应有两只眼睛")
            let polygons = geometry.body + geometry.eyes + geometry.layers.flatMap(\.polygons)
            for polygon in polygons {
                for p in polygon.points {
                    XCTAssertTrue(p.x.isFinite && p.y.isFinite, "\(id) 含非有限坐标")
                    XCTAssertTrue(p.x >= -1 && p.x <= 101 && p.y >= -1 && p.y <= 101, "\(id) 坐标越出 viewBox：\(p)")
                }
            }
        }
        // 只有鲸鱼带附加图层（白肚）；ring 是内外两圈的环。
        XCTAssertEqual(AvatarShapes.shape("whale").layers.map(\.fill), ["#fff"])
        XCTAssertEqual(AvatarShapes.shape("star").layers.count, 0)
        XCTAssertEqual(AvatarShapes.geometry(shapeId: "ring").body.count, 2)
        XCTAssertEqual(AvatarShapes.geometry(shapeId: "star").body.count, 1)
    }

    func testDefaultLookMatchesWeb() {
        for fixture in webLooks {
            let look = AvatarShapes.lookOf(botId: fixture.id, avatar: nil, color: nil)
            XCTAssertEqual(look.shape, fixture.shape, "形象与网页端不一致：id=\(fixture.id)")
            XCTAssertEqual(look.color, fixture.color, "颜色与网页端不一致：id=\(fixture.id)")
        }
    }

    func testFnv1aMatchesWeb() {
        for fixture in webFnv {
            XCTAssertEqual(AvatarShapes.fnv1a(fixture.text), fixture.value, "fnv1a 与网页端不一致：\(fixture.text)")
        }
    }

    func testExplicitLookDecisionsMatchWeb() {
        // 已设形象与有效颜色原样采用。
        var look = AvatarShapes.lookOf(botId: "a", avatar: avatar(shape: "star"), color: "red")
        XCTAssertEqual(look, AvatarShapes.Look(shape: "star", color: "red", image: nil))
        // 旧形象名换成现名；旧服务商墨色名不算有效颜色，按 id 取默认。
        look = AvatarShapes.lookOf(botId: "a", avatar: avatar(shape: "zed"), color: "kimi")
        XCTAssertEqual(look, AvatarShapes.Look(shape: "bear", color: "cyan", image: nil))
        // 未知形象按 id 取默认；十六进制颜色大小写不敏感且原样保留。
        look = AvatarShapes.lookOf(botId: "a", avatar: avatar(shape: "nope"), color: "#123456")
        XCTAssertEqual(look, AvatarShapes.Look(shape: "squircle", color: "#123456", image: nil))
        // 非法颜色按 id 取默认，已设形象保留。
        look = AvatarShapes.lookOf(botId: "a", avatar: avatar(shape: "moon"), color: "not-a-color")
        XCTAssertEqual(look, AvatarShapes.Look(shape: "moon", color: "cyan", image: nil))
        // 照片数据随外观带出。
        look = AvatarShapes.lookOf(
            botId: "a",
            avatar: avatar(shape: "star", image: "data:image/png;base64,xx"),
            color: "blue"
        )
        XCTAssertEqual(look.image, "data:image/png;base64,xx")
        XCTAssertEqual(look.shape, "star")
        XCTAssertEqual(look.color, "blue")
        // 无 id：形象兜底、颜色 black，即便给了非法值。
        look = AvatarShapes.lookOf(botId: nil, avatar: avatar(shape: "nope"), color: "nope")
        XCTAssertEqual(look, AvatarShapes.Look(shape: "gumdrop", color: "black", image: nil))
    }

    func testLookOfReadsRawBotObject() {
        let raw = Json.parse("""
        {"id":"a","avatar":{"shape":"zed","image":"data:image/png;base64,yy"},"color":"#ABCDEF"}
        """)?.objectValue
        let look = AvatarShapes.lookOf(botRaw: raw)
        XCTAssertEqual(look.shape, "bear")
        XCTAssertEqual(look.color, "#ABCDEF")
        XCTAssertEqual(look.image, "data:image/png;base64,yy")
    }

    func testHexColorValidationMatchesWeb() {
        XCTAssertTrue(AvatarShapes.isHexColor("#ABCDEF"))
        XCTAssertTrue(AvatarShapes.isHexColor("#123456"))
        XCTAssertFalse(AvatarShapes.isHexColor("#abc"), "三位短写不算颜色")
        XCTAssertFalse(AvatarShapes.isHexColor("#12345g"))
        XCTAssertFalse(AvatarShapes.isHexColor("123456"))
        XCTAssertFalse(AvatarShapes.isHexColor(nil))
    }

    func testShapeAliasesResolveLikeWeb() {
        for (alias, target) in AvatarShapes.aliases {
            XCTAssertTrue(AvatarShapes.hasShape(alias), "\(alias) 应是可用的旧名")
            XCTAssertEqual(AvatarShapes.shapeId(alias), target)
            XCTAssertEqual(AvatarShapes.shape(alias).id, target)
        }
        for legacy in AvatarShapes.legacyShapes {
            XCTAssertTrue(AvatarShapes.hasShape(legacy))
        }
        XCTAssertFalse(AvatarShapes.hasShape("nope"))
        XCTAssertFalse(AvatarShapes.hasShape(nil))
        XCTAssertEqual(AvatarShapes.shapeId("nope"), AvatarShapes.fallbackShape)
        XCTAssertEqual(AvatarShapes.shape(nil).id, AvatarShapes.fallbackShape)
        XCTAssertEqual(AvatarShapes.geometry(shapeId: "nope"), AvatarShapes.geometry(shapeId: "gumdrop"))
    }

    func testInksAndPoolsMatchWeb() {
        // 墨色浅/深变体与网页端 inks.js 同值。
        let web: [String: (String, String)] = [
            "deepseek": ("#4D6BFE", "#6A84FF"), "charcoal": ("#141416", "#F1F2F4"), "graphite": ("#2D2D2D", "#D6D6DA"),
            "rose": ("#EC2F6B", "#FF5A7A"), "sky": ("#0AA8D6", "#2EE6E0"), "tangerine": ("#FF6900", "#FF8A2E"),
            "cobalt": ("#082DFF", "#5C78FF"), "black": ("#000000", "#FFFFFF"), "brown": ("#9A6B44", "#7C5332"),
            "red": ("#FF3E51", "#E02135"), "orange": ("#FF6B1A", "#FF5E00"), "yellow": ("#FFB020", "#F59E0B"),
            "green": ("#10B981", "#059669"), "cyan": ("#06B6D4", "#0891B2"), "blue": ("#2563EB", "#3B82F6"),
            "violet": ("#8B5CF6", "#7C3AED"), "magenta": ("#F43F85", "#E11D74"), "gray": ("#8A8F98", "#6E737B"),
            "aurora": ("#00B8D4", "#2EE6E0"),
        ]
        XCTAssertEqual(AvatarShapes.inks.count, web.count)
        for (name, pair) in web {
            XCTAssertEqual(AvatarShapes.inks[name]?.light, pair.0, "\(name) 浅色与网页端不一致")
            XCTAssertEqual(AvatarShapes.inks[name]?.dark, pair.1, "\(name) 深色与网页端不一致")
        }
        XCTAssertEqual(AvatarShapes.characterColors, [
            "black", "brown", "red", "orange", "yellow", "green", "cyan", "blue", "violet", "magenta", "gray", "aurora",
        ])
        XCTAssertEqual(AvatarShapes.defaultColors, ["red", "orange", "yellow", "green", "cyan", "blue", "violet", "magenta"])
        XCTAssertEqual(AvatarShapes.defaultShapes, [
            "star", "moon", "cloud", "octopus", "spark", "bear", "puppy", "sprout", "bloom", "squircle",
            "gumdrop", "peanut", "bunny", "kitty", "acorn",
        ])
        XCTAssertEqual(AvatarShapes.gradients["aurora"]?.map(\.color), ["#A4FFB0", "#00F0E4", "#2E9EF7"])
    }

    func testInkHexResolution() {
        XCTAssertEqual(AvatarShapes.inkHex("#123456", dark: false), "#123456")
        XCTAssertEqual(AvatarShapes.inkHex("red", dark: false), "#FF3E51")
        XCTAssertEqual(AvatarShapes.inkHex("red", dark: true), "#E02135")
        XCTAssertEqual(AvatarShapes.inkHex("deepseek", dark: true), "#6A84FF")
        // 旧服务商墨色名只在取墨色时映射；未知与空值按 gray。
        XCTAssertEqual(AvatarShapes.inkHex("kimi", dark: false), "#141416")
        XCTAssertEqual(AvatarShapes.inkHex("nope", dark: false), "#8A8F98")
        XCTAssertEqual(AvatarShapes.inkHex(nil, dark: true), "#6E737B")
        XCTAssertEqual(AvatarShapes.inkName("zai"), "graphite")
        XCTAssertEqual(AvatarShapes.inkName(nil), "gray")
        // 旧服务商墨色名不是有效颜色值。
        XCTAssertFalse(AvatarShapes.isValidColor("kimi"))
        XCTAssertTrue(AvatarShapes.isValidColor("blue"))
        XCTAssertTrue(AvatarShapes.isValidColor("#000000"))
        XCTAssertFalse(AvatarShapes.isValidColor("nope"))
    }

    func testLookKnowsGradient() {
        let look = AvatarShapes.Look(shape: "star", color: "aurora", image: nil)
        XCTAssertTrue(look.isGradient)
        XCTAssertEqual(look.inkHex(dark: false), "#00B8D4")
        XCTAssertFalse(AvatarShapes.Look(shape: "star", color: "red", image: nil).isGradient)
    }

    func testPolygonsParseRelativeAbsoluteAndCompactForms() {
        // 相对画线：命令后的数对隐式续画，负号前无空格。
        var polygons = AvatarShapes.polygons("M0 0l10 0 0 10-10 0z")
        XCTAssertEqual(polygons.count, 1)
        XCTAssertTrue(polygons[0].closed)
        XCTAssertEqual(polygons[0].points, [
            AvatarShapes.Point(x: 0, y: 0), AvatarShapes.Point(x: 10, y: 0),
            AvatarShapes.Point(x: 10, y: 10), AvatarShapes.Point(x: 0, y: 10),
        ])
        // 紧凑小数 1.2.3 读作 1.2 与 0.3；大写 L 为绝对坐标。
        polygons = AvatarShapes.polygons("M1.2.3l4 5L20 20")
        XCTAssertEqual(polygons.count, 1)
        XCTAssertFalse(polygons[0].closed)
        XCTAssertEqual(polygons[0].points, [
            AvatarShapes.Point(x: 1.2, y: 0.3), AvatarShapes.Point(x: 5.2, y: 5.3), AvatarShapes.Point(x: 20, y: 20),
        ])
        // 两个子路径：z 闭合后 M 另起。
        polygons = AvatarShapes.polygons("M0 0l1 0z M50 50l1 1z")
        XCTAssertEqual(polygons.count, 2)
        XCTAssertEqual(polygons[0].points.count, 2)
        XCTAssertEqual(polygons[1].points.first, AvatarShapes.Point(x: 50, y: 50))
        XCTAssertTrue(AvatarShapes.polygons("").isEmpty)
    }

    func testEyePolygonIsRotatedCapsule() {
        let upright = AvatarShapes.eyePolygon(AvatarShapes.Eye(cx: 40, cy: 50, width: 10, height: 30, tilt: 0), segments: 8)
        XCTAssertTrue(upright.closed)
        XCTAssertEqual(upright.points.count, 18)
        let xs = upright.points.map(\.x)
        let ys = upright.points.map(\.y)
        XCTAssertEqual(xs.max() ?? 0, 45, accuracy: 1e-9)
        XCTAssertEqual(xs.min() ?? 0, 35, accuracy: 1e-9)
        XCTAssertEqual(ys.max() ?? 0, 65, accuracy: 1e-9)
        XCTAssertEqual(ys.min() ?? 0, 35, accuracy: 1e-9)
        // 旋转 90 度后宽高互换，中心不变。
        let sideways = AvatarShapes.eyePolygon(AvatarShapes.Eye(cx: 40, cy: 50, width: 10, height: 30, tilt: 90), segments: 8)
        let sx = sideways.points.map(\.x)
        let sy = sideways.points.map(\.y)
        XCTAssertEqual(sx.max() ?? 0, 55, accuracy: 1e-9)
        XCTAssertEqual(sx.min() ?? 0, 25, accuracy: 1e-9)
        XCTAssertEqual(sy.max() ?? 0, 55, accuracy: 1e-9)
        XCTAssertEqual(sy.min() ?? 0, 45, accuracy: 1e-9)
    }

    func testEyesLieInsideBodySoEvenOddFillMatchesWebMask() {
        // 网页端用 mask 把眼睛镂空；眼睛都在身体内时，「身体 + 眼睛」合成一条路径奇偶填充即等价。
        for id in AvatarShapes.orderedIds {
            XCTAssertTrue(AvatarShapes.eyesInsideBody(shapeId: id), "\(id) 的眼睛越出身体轮廓")
        }
        // 奇偶判定：ring 的外圈之内、内圈之外算在内，环心（内圈）算在外。
        let ring = AvatarShapes.geometry(shapeId: "ring")
        XCTAssertTrue(AvatarShapes.contains(ring.eyes[0].points[0], polygons: ring.body))
        XCTAssertTrue(AvatarShapes.contains(AvatarShapes.Point(x: 50, y: 50), polygons: [ring.body[0]]))
        XCTAssertFalse(AvatarShapes.contains(AvatarShapes.Point(x: 50, y: 50), polygons: ring.body), "环心是镂空的")
    }

    private func avatar(shape: String, image: String? = nil) -> JsonObject {
        var fields: [(String, JsonValue)] = [("shape", .string(shape))]
        if let image { fields.append(("image", .string(image))) }
        return JsonObject(fields)
    }
}
