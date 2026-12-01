import XCTest
@testable import DshCore

/// macos-self-update：MacUpdate（latest.json 解析/版本比较/sha256 比对/https 源校验/URL 拼接）。
final class MacUpdateTests: XCTestCase {
    private func value(_ t: String) throws -> JsonValue {
        try XCTUnwrap(Json.parse(t))
    }

    func testParseManifest() throws {
        // 顶层 Android 字段与 macos 子对象共存（Android 客户端忽略未知子对象）
        let m = try XCTUnwrap(MacUpdate.parseManifest(try value(
            #"{"version_name":"1.2.3","version_code":10203,"sha256":"aaa","size":456,"macos":{"version":"1.9.1","zip":"dsh-anywhere_1.9.1_macos_universal.zip","sha256":"AbCdEf00112233445566778899aabbccddeeff00112233445566778899AABBCC","size":24000000}}"#
        )))
        XCTAssertEqual("1.9.1", m.version)
        XCTAssertEqual("dsh-anywhere_1.9.1_macos_universal.zip", m.zip)
        XCTAssertEqual("abcdef00112233445566778899aabbccddeeff00112233445566778899aabbcc", m.sha256, "sha256 统一小写")
        XCTAssertEqual(24_000_000, m.size)
        // 缺 macos 子对象 / 缺字段 / sha 非 64 位 / 版本非法 → nil
        XCTAssertNil(MacUpdate.parseManifest(try value(#"{"version_name":"1.2.3"}"#)))
        XCTAssertNil(MacUpdate.parseManifest(try value(#"{"macos":{"version":"1.9.1"}}"#)))
        XCTAssertNil(MacUpdate.parseManifest(try value(#"{"macos":{"version":"1.9.1","zip":"z.zip","sha256":"short"}}"#)))
        XCTAssertNil(MacUpdate.parseManifest(try value(#"{"macos":{"version":"not-semver","zip":"z.zip","sha256":"AbCdEf00112233445566778899aabbccddeeff00112233445566778899AABBCC"}}"#)))
        XCTAssertNil(MacUpdate.parseManifest(nil))
        XCTAssertNil(MacUpdate.parseManifest(try value(#"[]"#)))
    }

    func testCheckOutcome() throws {
        let m = MacUpdate.Manifest(version: "1.9.1", zip: "z.zip", sha256: String(repeating: "a", count: 64), size: nil)
        if case .available(let got) = MacUpdate.check(manifest: m, currentVersion: "1.9.0") {
            XCTAssertEqual("1.9.1", got.version)
        } else { XCTFail("应有更新") }
        if case .upToDate = MacUpdate.check(manifest: m, currentVersion: "1.9.1") {} else { XCTFail("同版本应最新") }
        if case .upToDate = MacUpdate.check(manifest: m, currentVersion: "2.0.0") {} else { XCTFail("更旧应最新") }
        if case .upToDate = MacUpdate.check(manifest: nil, currentVersion: "1.9.0") {} else { XCTFail("无清单应最新") }
    }

    func testSha256Matches() {
        let h = String(repeating: "ab", count: 32)
        XCTAssertTrue(MacUpdate.sha256Matches(h, expected: h))
        XCTAssertTrue(MacUpdate.sha256Matches(h.uppercased(), expected: h))
        XCTAssertFalse(MacUpdate.sha256Matches(String(repeating: "cd", count: 32), expected: h))
        XCTAssertFalse(MacUpdate.sha256Matches("short", expected: h))
        // 真实 sha256 样本：sha256("dsh") 的已知值（不依赖 CryptoKit，DshCore 测试须能在 Linux 运行）
        let hex = "55512bf72ce69bd61f9c8ba1821c00c6db6c02a2dc0ddfbd911f63d8a63a809e"
        XCTAssertTrue(MacUpdate.sha256Matches(hex, expected: hex))
        XCTAssertTrue(MacUpdate.sha256Matches(hex.uppercased(), expected: hex))
    }

    func testSourceValidation() {
        XCTAssertTrue(MacUpdate.sourceValid("https://updates.example.com/dsh-updates/"))
        XCTAssertTrue(MacUpdate.sourceValid("https://updates.example.com"))
        XCTAssertFalse(MacUpdate.sourceValid("http://updates.example.com"), "明文 http 拒绝")
        XCTAssertFalse(MacUpdate.sourceValid("ftp://x.com"))
        XCTAssertFalse(MacUpdate.sourceValid("https://"), "缺主机")
        XCTAssertFalse(MacUpdate.sourceValid("updates.example.com"))
    }

    func testURLJoining() {
        let m = MacUpdate.Manifest(version: "1.9.1", zip: "dsh-anywhere_1.9.1_macos_universal.zip", sha256: String(repeating: "a", count: 64), size: nil)
        XCTAssertEqual("https://x.example/dsh-updates/latest.json", MacUpdate.manifestURL(source: "https://x.example/dsh-updates/"))
        XCTAssertEqual("https://x.example/dsh-updates/latest.json", MacUpdate.manifestURL(source: "https://x.example/dsh-updates"))
        XCTAssertEqual("https://x.example/dsh-updates/dsh-anywhere_1.9.1_macos_universal.zip",
                       MacUpdate.zipURL(source: "https://x.example/dsh-updates/", manifest: m))
        XCTAssertEqual("https://x.example/dsh-updates/dsh-anywhere_1.9.1_macos_universal.zip",
                       MacUpdate.zipURL(source: "https://x.example/dsh-updates", manifest: m))
    }
}
