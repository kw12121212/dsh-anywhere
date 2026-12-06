import CryptoKit
import DshCore
import Observation
import SwiftUI

// MARK: - 自更新（macos-self-update）

/// 自更新编排：检查 latest.json → 下载 zip（进度）→ sha256 校验（不符即删）→ 替换安装。
/// 替换经分离的 shell 脚本（等本进程退出 → 替换 .app → 清 quarantine → 重开）；目标不可写回退打开 dmg。
@MainActor
@Observable
final class SelfUpdateModel {
    enum Phase: Equatable {
        case idle
        case checking
        case upToDate(String)
        case available(MacUpdate.Manifest)
        case downloading(MacUpdate.Manifest, progress: Double)
        case verifying(MacUpdate.Manifest)
        case readyToInstall(MacUpdate.Manifest, appPath: String)
        case installing(MacUpdate.Manifest)
        case failed(String)
    }

    private(set) var phase: Phase = .idle
    /// 更新源（仅 https）——设备级偏好，存 UserDefaults（本机设置，不入团队 state）。
    var source: String {
        get { UserDefaults.standard.string(forKey: "selfUpdate.source") ?? "" }
        set { UserDefaults.standard.set(newValue, forKey: "selfUpdate.source") }
    }

    private var busyKey = false
    private var downloadedAppPath: String?

    private var currentVersion: String {
        Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0.0.0"
    }

    private var sourceRoot: String {
        source.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    func dismissError() {
        if case .failed = phase { phase = .idle }
    }

    /// 界面取消安装回到可用态。
    func cancelInstall() {
        if case .readyToInstall(let manifest, _) = phase {
            phase = .available(manifest)
        }
    }

    // ---- 检查 ----

    func check() {
        guard !busyKey, MacUpdate.sourceValid(sourceRoot) else { return }
        busyKey = true
        phase = .checking
        Task {
            defer { busyKey = false }
            do {
                let (data, _) = try await URLSession.shared.data(from: URL(string: MacUpdate.manifestURL(source: sourceRoot))!)
                guard let value = Json.parse(String(data: data, encoding: .utf8) ?? "") else {
                    throw UpdateError.badManifest
                }
                let manifest = MacUpdate.parseManifest(value)
                switch MacUpdate.check(manifest: manifest, currentVersion: currentVersion) {
                case .available(let m):
                    phase = .available(m)
                case .upToDate:
                    phase = .upToDate(currentVersion)
                }
            } catch {
                phase = .failed(I18n.tr("检查更新失败：", "Could not check for updates: ") + describe(error))
            }
        }
    }

    // ---- 下载与校验 ----

    func download(_ manifest: MacUpdate.Manifest) {
        guard !busyKey else { return }
        busyKey = true
        phase = .downloading(manifest, progress: 0)
        Task {
            defer { busyKey = false }
            do {
                guard let zipURL = URL(string: MacUpdate.zipURL(source: sourceRoot, manifest: manifest)) else {
                    throw UpdateError.badManifest
                }
                let (tmpURL, response) = try await URLSession.shared.download(from: zipURL, delegate: progressDelegate(manifest))
                _ = response
                phase = .verifying(manifest)
                let data = try Data(contentsOf: tmpURL)
                let hex = SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
                guard MacUpdate.sha256Matches(hex, expected: manifest.sha256) else {
                    try? FileManager.default.removeItem(at: tmpURL)
                    phase = .failed(I18n.tr("校验失败：下载的文件与清单不符，已删除。", "Checksum mismatch: the downloaded file was deleted."))
                    return
                }
                // 解压 zip 到临时目录拿 .app
                let extractDir = FileManager.default.temporaryDirectory
                    .appendingPathComponent("dsh-self-update-\(manifest.version)")
                try? FileManager.default.removeItem(at: extractDir)
                try FileManager.default.createDirectory(at: extractDir, withIntermediateDirectories: true)
                let zipCopy = extractDir.appendingPathComponent(manifest.zip)
                try FileManager.default.moveItem(at: tmpURL, to: zipCopy)
                let process = Process()
                process.executableURL = URL(fileURLWithPath: "/usr/bin/ditto")
                process.arguments = ["-x", "-k", zipCopy.path, extractDir.path]
                try process.run()
                process.waitUntilExit()
                guard process.terminationStatus == 0 else { throw UpdateError.unzip }
                try? FileManager.default.removeItem(at: zipCopy)
                let appPath = extractDir.appendingPathComponent("DSH Anywhere.app").path
                guard FileManager.default.fileExists(atPath: appPath) else { throw UpdateError.unzip }
                downloadedAppPath = appPath
                phase = .readyToInstall(manifest, appPath: appPath)
            } catch {
                phase = .failed(I18n.tr("下载失败：", "Download failed: ") + describe(error))
            }
        }
    }

    private func progressDelegate(_ manifest: MacUpdate.Manifest) -> URLSessionTaskDelegate {
        ProgressDelegate(manifest: manifest) { [weak self] fraction in
            Task { @MainActor in
                // 晚到的进度回调不打回已进入校验/失败的状态
                if case .downloading = self?.phase {
                    self?.phase = .downloading(manifest, progress: fraction)
                }
            }
        }
    }

    // ---- 安装 ----

    /// 分离脚本替换：等本进程退出 → rm 旧 .app → ditto 新 .app → xattr 清 quarantine → 重开。
    /// 目标目录不可写（非 /Applications 或权限不足）回退打开同版本 dmg（源提供时）或提示手动。
    func install(_ manifest: MacUpdate.Manifest) {
        guard let newApp = downloadedAppPath else { return }
        guard let currentBundle = Bundle.main.bundleURL as URL? else { return }
        let targetDir = currentBundle.deletingLastPathComponent()
        // 可写性探测：目标目录建删一个探测文件
        let probe = targetDir.appendingPathComponent(".dsh-update-probe")
        let writable = (try? Data("x".utf8).write(to: probe)) != nil
        if writable {
            try? FileManager.default.removeItem(at: probe)
        } else {
            phase = .failed(I18n.tr(
                I18n.tr("目标目录不可写（应用不在可写位置）。请从更新源下载 zip 解压后手动替换。", "The target directory isn't writable (the app isn't in a writable location). Download the zip from the update source, extract, and replace manually."),
                "The app folder is not writable. Download the zip from the update source and replace the app manually."))
            return
        }
        phase = .installing(manifest)
        // shell 脚本按行拼装（双引号与 $ 不经 Swift 转义）
        // 回滚语义：ditto 到 .new → 旧改 .old → 新就位；任何一步失败把旧应用放回原位并系统通知
        let scriptLines: [String] = [
            "#!/bin/bash",
            "# dsh-self-update replace helper (macos-self-update)",
            "APP_PID=\"$1\"",
            "OLD_APP=\"$2\"",
            "NEW_APP=\"$3\"",
            "NOTIFY=/usr/bin/osascript",
            "for i in {1..100}; do",
            "  kill -0 \"$APP_PID\" 2>/dev/null || break",
            "  sleep 0.1",
            "done",
            "sleep 0.5",
            "/usr/bin/ditto \"$NEW_APP\" \"$OLD_APP.new\" || { $NOTIFY -e 'display notification \"Update failed while copying\" with title \"DSH Anywhere\"'; exit 2; }",
            "mv \"$OLD_APP\" \"$OLD_APP.old\" || { rm -rf \"$OLD_APP.new\"; $NOTIFY -e 'display notification \"Update failed\" with title \"DSH Anywhere\"'; exit 3; }",
            "mv \"$OLD_APP.new\" \"$OLD_APP\" || { mv \"$OLD_APP.old\" \"$OLD_APP\"; $NOTIFY -e 'display notification \"Update failed; previous app restored\" with title \"DSH Anywhere\"'; exit 4; }",
            "rm -rf \"$OLD_APP.old\"",
            "/usr/bin/xattr -dr com.apple.quarantine \"$OLD_APP\" 2>/dev/null",
            "open \"$OLD_APP\""
        ]
        let script = scriptLines.joined(separator: "\n")
        let scriptURL = FileManager.default.temporaryDirectory.appendingPathComponent("dsh-replace-\(manifest.version).sh")
        do {
            try script.write(to: scriptURL, atomically: true, encoding: .utf8)
            let process = Process()
            process.executableURL = URL(fileURLWithPath: "/bin/bash")
            process.arguments = [scriptURL.path, String(ProcessInfo.processInfo.processIdentifier), currentBundle.path, newApp]
            process.qualityOfService = .utility
            try process.run()
            // 退出主进程，让脚本接管替换
            NSApplication.shared.terminate(nil)
        } catch {
            phase = .failed(I18n.tr("启动安装脚本失败：", "Could not start the installer: ") + describe(error))
        }
    }

    enum UpdateError: LocalizedError {
        case badManifest
        case unzip
        var errorDescription: String? {
            switch self {
            case .badManifest: return I18n.tr("更新清单格式不符", "The update manifest is not valid")
            case .unzip: return I18n.tr("解压安装包失败", "Could not unzip the update")
            }
        }
    }

    private func describe(_ error: Error) -> String {
        error.localizedDescription
    }
}

/// 下载进度桥：URLSession download delegate 回调投回 MainActor 更新 phase。
private final class ProgressDelegate: NSObject, URLSessionDownloadDelegate, @unchecked Sendable {
    let manifest: MacUpdate.Manifest
    let onFraction: (Double) -> Void

    init(manifest: MacUpdate.Manifest, onFraction: @escaping (Double) -> Void) {
        self.manifest = manifest
        self.onFraction = onFraction
    }

    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didWriteData bytesWritten: Int64, totalBytesWritten: Int64, totalBytesExpectedToWrite: Int64) {
        guard totalBytesExpectedToWrite > 0 else { return }
        onFraction(Double(totalBytesWritten) / Double(totalBytesExpectedToWrite))
    }

    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didFinishDownloadingTo location: URL) {
        // download(with:delegate:) 已自管落地；此协议方法为必需实现，无需处理
    }
}

/// 设置窗口「更新」区：源地址（仅 https）、检查、下载进度、安装（二次说明与确认）。
struct SelfUpdateSection: View {
    @State private var model = SelfUpdateModel()

    var body: some View {
        Section(I18n.tr("更新", "Updates")) {
            TextField(I18n.tr("自托管更新源（https）", "Self-hosted update source (https)"), text: $model.source)
                .textFieldStyle(.roundedBorder)
            if !model.source.isEmpty && !MacUpdate.sourceValid(model.source) {
                Text(I18n.tr("更新源必须是 https 地址。", "The update source must be an https address."))
                    .font(.caption).foregroundStyle(.red)
            }
            switch model.phase {
            case .idle:
                Button(I18n.tr("检查更新", "Check for updates")) { model.check() }
                    .disabled(!MacUpdate.sourceValid(model.source))
            case .checking:
                HStack(spacing: 6) { ProgressView().controlSize(.mini); Text(I18n.tr("检查中…", "Checking…")).font(.caption) }
            case .upToDate(let version):
                Text(I18n.tr("已是最新（\(version)）。", "Up to date (\(version)).")).font(.caption).foregroundStyle(.secondary)
            case .available(let manifest):
                VStack(alignment: .leading, spacing: 4) {
                    Text(I18n.tr("新版本 \(manifest.version) 可用", "Version \(manifest.version) is available"))
                        .font(.callout.weight(.medium))
                    Button(I18n.tr("下载更新", "Download update")) { model.download(manifest) }
                }
            case .downloading(let manifest, let progress):
                VStack(alignment: .leading, spacing: 4) {
                    Text(I18n.tr("下载 \(manifest.version)… \(Int(progress * 100))%", "Downloading \(manifest.version)… \(Int(progress * 100))%"))
                        .font(.caption)
                    ProgressView(value: progress)
                }
            case .verifying:
                HStack(spacing: 6) { ProgressView().controlSize(.mini); Text(I18n.tr("校验中…", "Verifying…")).font(.caption) }
            case .readyToInstall(let manifest, _):
                ManageInlineConfirm(
                    title: I18n.tr("安装 \(manifest.version)？", "Install \(manifest.version)?"),
                    text: I18n.tr("应用会退出并自动重启，未保存的输入会丢失。", "The app quits and restarts; unsaved input is lost."),
                    confirmLabel: I18n.tr("安装并重启", "Install and restart"),
                    onConfirm: { model.install(manifest) },
                    onCancel: { model.cancelInstall() }
                )
            case .installing:
                Text(I18n.tr("正在安装，应用即将退出…", "Installing; the app is about to quit…")).font(.caption)
            case .failed(let text):
                VStack(alignment: .leading, spacing: 4) {
                    Text(text).font(.caption).foregroundStyle(.red)
                    Button(I18n.tr("知道了", "OK")) { model.dismissError() }
                }
            }
        }
    }
}
