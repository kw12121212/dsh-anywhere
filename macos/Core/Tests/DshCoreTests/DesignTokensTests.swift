import XCTest
@testable import DshCore

/// macos-design-tokens：共享品牌设计令牌单源锁定——DesignTokens 常量、TeamPrefs 主题与强调色
/// 与仓库根 testdata/design/tokens.json 逐项一致（#filePath 定位，避免复制令牌文件制造第二真相源）；
/// 语义色 fg 在 surface 与 container 上浅/深两组均满足 WCAG >= 4.5:1。
/// 仅 import XCTest 与 DshCore（tech：macOS 测试禁 Apple 专有框架，Linux 完整回归可编译）。
final class DesignTokensTests: XCTestCase {
    private var root: JsonObject = JsonObject()

    override func setUpWithError() throws {
        // macos/Core/Tests/DshCoreTests → 五级上溯到仓库根。
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .appendingPathComponent("testdata/design/tokens.json")
        let text = try String(contentsOf: url, encoding: .utf8)
        root = try XCTUnwrap(Json.parse(text)?.objectValue, "tokens.json 顶层必须是 JSON 对象")
    }

    private func obj(_ key: String) throws -> JsonObject {
        try XCTUnwrap(root.object(key), "缺少对象字段 \(key)")
    }

    private func str(_ o: JsonObject, _ key: String) throws -> String {
        try XCTUnwrap(o.string(key), "缺少字符串字段 \(key)")
    }

    private func intVal(_ o: JsonObject, _ key: String) throws -> Int {
        try XCTUnwrap(o.int(key), "缺少整数字段 \(key)")
    }

    private func paletteHex(_ o: JsonObject) throws -> DesignTokens.ThemePaletteHex {
        DesignTokens.ThemePaletteHex(
            bg: try str(o, "bg"),
            bubble: try str(o, "bubble"),
            card: try str(o, "card"),
            text: try str(o, "text"),
            user: try str(o, "user"),
            userText: try str(o, "userText"),
            accent: try str(o, "accent")
        )
    }

    func testTokensJsonMatchesDesignTokensAndTeamPrefs() throws {
        XCTAssertEqual(DesignTokens.schemaVersion, try intVal(root, "schemaVersion"))

        // 1. themes 逐项一致且与 TeamPrefs 主题一致
        let themesObj = try obj("themes")
        XCTAssertEqual(Set(DesignTokens.themes.keys), Set(themesObj.keys))
        XCTAssertEqual(Set(TeamPrefs.themeIds), Set(themesObj.keys))
        for (id, token) in DesignTokens.themes {
            let t = try XCTUnwrap(themesObj.object(id), "缺少主题 \(id)")
            XCTAssertEqual(token.label, try str(t, "label"))
            XCTAssertEqual(token.label, TeamPrefs.themeLabel(id))
            XCTAssertEqual(token.light, try paletteHex(try XCTUnwrap(t.object("light"))))
            XCTAssertEqual(token.dark, try paletteHex(try XCTUnwrap(t.object("dark"))))

            var prefs = TeamPrefs.defaults
            prefs.theme = id
            prefs.accent = nil
            for dark in [false, true] {
                let expected = dark ? token.dark : token.light
                let p = TeamPrefs.palette(prefs, dark: dark)
                XCTAssertEqual(DesignTokens.parseRgb(expected.bg), p.bg, "\(id) dark=\(dark) bg")
                XCTAssertEqual(DesignTokens.parseRgb(expected.bubble), p.bubble, "\(id) dark=\(dark) bubble")
                XCTAssertEqual(DesignTokens.parseRgb(expected.card), p.card, "\(id) dark=\(dark) card")
                XCTAssertEqual(DesignTokens.parseRgb(expected.text), p.text, "\(id) dark=\(dark) text")
                XCTAssertEqual(DesignTokens.parseRgb(expected.user), p.user, "\(id) dark=\(dark) user")
                XCTAssertEqual(DesignTokens.parseRgb(expected.userText), p.userText, "\(id) dark=\(dark) userText")
                XCTAssertEqual(DesignTokens.parseRgb(expected.accent), p.accent, "\(id) dark=\(dark) accent")
            }
        }

        // 2. accents 与 TeamPrefs.accents 逐项一致
        let accentsArr = try XCTUnwrap(root.array("accents"))
        XCTAssertEqual(DesignTokens.accents.count, accentsArr.count)
        XCTAssertEqual(TeamPrefs.accents.count, accentsArr.count)
        for (idx, el) in accentsArr.enumerated() {
            let o = try XCTUnwrap(el.objectValue)
            let token = DesignTokens.accents[idx]
            let tp = TeamPrefs.accents[idx]
            XCTAssertEqual(token.name, try str(o, "name"))
            XCTAssertEqual(token.light, try str(o, "light"))
            XCTAssertEqual(token.dark, try str(o, "dark"))
            XCTAssertEqual(token.name, tp.name)
            XCTAssertEqual(token.light, tp.light)
            XCTAssertEqual(token.dark, tp.dark)
        }

        // 3. botColors 逐项一致（含别名归一）
        let botsObj = try obj("botColors")
        XCTAssertEqual(Set(DesignTokens.botColors.keys), Set(botsObj.keys))
        for (name, dual) in DesignTokens.botColors {
            let b = try XCTUnwrap(botsObj.object(name))
            XCTAssertEqual(dual.light, try str(b, "light"))
            XCTAssertEqual(dual.dark, try str(b, "dark"))
        }
        XCTAssertEqual("#757575", DesignTokens.botColorHex("charcoal", dark: false, fallback: "#000000"))
        XCTAssertEqual("#9E9E9E", DesignTokens.botColorHex("graphite", dark: true, fallback: "#000000"))
        XCTAssertEqual("#000000", DesignTokens.botColorHex("aurora", dark: false, fallback: "#000000"))
        XCTAssertEqual("#000000", DesignTokens.botColorHex(nil, dark: false, fallback: "#000000"))

        // 4. semantic 逐项一致
        let semObj = try obj("semantic")
        XCTAssertEqual(Set(DesignTokens.semantic.keys), Set(semObj.keys))
        for (name, sem) in DesignTokens.semantic {
            let s = try XCTUnwrap(semObj.object(name))
            let l = try XCTUnwrap(s.object("light"))
            let d = try XCTUnwrap(s.object("dark"))
            XCTAssertEqual(sem.light.fg, try str(l, "fg"))
            XCTAssertEqual(sem.light.container, try str(l, "container"))
            XCTAssertEqual(sem.dark.fg, try str(d, "fg"))
            XCTAssertEqual(sem.dark.container, try str(d, "container"))
        }

        // 5. spacing & radius 逐项一致
        let sp = try obj("spacing")
        XCTAssertEqual(DesignTokens.spacing.xs, try intVal(sp, "xs"))
        XCTAssertEqual(DesignTokens.spacing.sm, try intVal(sp, "sm"))
        XCTAssertEqual(DesignTokens.spacing.md, try intVal(sp, "md"))
        XCTAssertEqual(DesignTokens.spacing.lg, try intVal(sp, "lg"))
        XCTAssertEqual(DesignTokens.spacing.xl, try intVal(sp, "xl"))
        XCTAssertEqual(DesignTokens.spacing.xxl, try intVal(sp, "xxl"))

        let rd = try obj("radius")
        XCTAssertEqual(DesignTokens.radius.sm, try intVal(rd, "sm"))
        XCTAssertEqual(DesignTokens.radius.md, try intVal(rd, "md"))
        XCTAssertEqual(DesignTokens.radius.lg, try intVal(rd, "lg"))
        XCTAssertEqual(DesignTokens.radius.xl, try intVal(rd, "xl"))
        XCTAssertEqual(DesignTokens.radius.full, try intVal(rd, "full"))
    }

    func testSemanticColorsSatisfyWcagAAContrast() throws {
        let lightSurface = try XCTUnwrap(DesignTokens.themes["deepseek"]).light.bg
        let darkSurface = try XCTUnwrap(DesignTokens.themes["deepseek"]).dark.bg
        for (name, sem) in DesignTokens.semantic {
            let lightOnSurface = DesignTokens.contrastRatio(sem.light.fg, lightSurface)
            let lightOnContainer = DesignTokens.contrastRatio(sem.light.fg, sem.light.container)
            let darkOnSurface = DesignTokens.contrastRatio(sem.dark.fg, darkSurface)
            let darkOnContainer = DesignTokens.contrastRatio(sem.dark.fg, sem.dark.container)

            XCTAssertGreaterThanOrEqual(lightOnSurface, 4.5, "\(name) light fg on surface contrast=\(lightOnSurface) < 4.5")
            XCTAssertGreaterThanOrEqual(lightOnContainer, 4.5, "\(name) light fg on container contrast=\(lightOnContainer) < 4.5")
            XCTAssertGreaterThanOrEqual(darkOnSurface, 4.5, "\(name) dark fg on surface contrast=\(darkOnSurface) < 4.5")
            XCTAssertGreaterThanOrEqual(darkOnContainer, 4.5, "\(name) dark fg on container contrast=\(darkOnContainer) < 4.5")
        }
    }

    func testPixelSegmentMatchesPixelTokens() throws {
        let pixel = try obj("pixel")
        let scene = try XCTUnwrap(pixel.object("scene"))

        func ramp(_ o: JsonObject) throws -> PixelTokens.Ramp {
            PixelTokens.Ramp(light: try str(o, "light"), base: try str(o, "base"), dark: try str(o, "dark"))
        }

        XCTAssertEqual(PixelTokens.floor, try ramp(try XCTUnwrap(scene.object("floor"))))
        XCTAssertEqual(PixelTokens.wall, try ramp(try XCTUnwrap(scene.object("wall"))))
        XCTAssertEqual(PixelTokens.door, try ramp(try XCTUnwrap(scene.object("door"))))
        XCTAssertEqual(PixelTokens.corridor, try ramp(try XCTUnwrap(scene.object("corridor"))))
        XCTAssertEqual(PixelTokens.furniture, try ramp(try XCTUnwrap(scene.object("furniture"))))
        XCTAssertEqual(PixelTokens.outlineInk, try str(try XCTUnwrap(scene.object("outline")), "ink"))

        let character = try XCTUnwrap(pixel.object("character"))
        let skin = try XCTUnwrap(character.object("skin"))
        XCTAssertEqual(
            PixelTokens.skin,
            PixelTokens.SkinTones(light: try str(skin, "light"), dark: try str(skin, "dark"))
        )
        let hair = try XCTUnwrap(character.object("hair"))
        XCTAssertEqual(
            PixelTokens.hair,
            PixelTokens.HairTones(dark: try str(hair, "dark"), mid: try str(hair, "mid"), light: try str(hair, "light"))
        )

        func stringMap(_ o: JsonObject) -> [String: String] {
            var out: [String: String] = [:]
            for entry in o.entries {
                if let value = entry.value.stringValue { out[entry.key] = value }
            }
            return out
        }

        XCTAssertEqual(PixelTokens.status, stringMap(try XCTUnwrap(character.object("status"))))
        XCTAssertEqual(PixelTokens.botMainColors, stringMap(try XCTUnwrap(pixel.object("botMainColors"))))

        // 场景色板去重后不超过上限（character 色与小人主色映射不计入）
        var colors: [String] = []
        func collect(_ o: JsonObject) {
            for entry in o.entries {
                if let value = entry.value.stringValue {
                    colors.append(value)
                } else if let child = entry.value.objectValue {
                    collect(child)
                }
            }
        }
        collect(scene)
        XCTAssertLessThanOrEqual(Set(colors).count, PixelTokens.sceneColorLimit)
    }
}
