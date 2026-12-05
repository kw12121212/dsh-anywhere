import Foundation

/// SSE 帧增量解析器（与 `SseParser.kt` 对齐）：支持任意切分喂入、`\r\n`/`\n`、`:` 注释保活与多行 `data:` 拼接。
///
/// DS-Bot 0.4.3 起每帧带 `id: <boot>:<seq>`，连接约 6 秒后由服务端轮换关闭（队列空时先写
/// `: rotate` 注释），重连以 Last-Event-ID 续传（tech/dsbot-api 的 feed-rotation-resume-043）：
/// `lastEventId` 按 SSE 规范只在帧派发时更新（id 行之后、帧尾之前断开的半帧不得推进续传游标，
/// 否则该帧永久丢失），`rotated` 记录是否收到轮换注释。
public final class SseParser {
    public struct Frame: Equatable, Sendable {
        public let event: String
        public let data: String
        /// 本帧 `id:` 行的值（0.3.10 无 id 行时为 nil）。
        public let id: String?

        public init(event: String, data: String, id: String? = nil) {
            self.event = event
            self.data = data
            self.id = id
        }
    }

    private var buffer: String = ""
    private var eventName: String?
    private var dataLines: [String] = []
    private var frameId: String?
    private var sawId = false

    /// 最近收到的事件 id（0.3.10 无 id 行时保持 nil）；只在帧派发时更新。
    public private(set) var lastEventId: String?

    /// 是否收到服务端轮换注释 `: rotate`。
    public private(set) var rotated: Bool = false

    public init() {}

    public func feed(_ chunk: String) -> [Frame] {
        var out: [Frame] = []
        buffer += chunk
        while let nl = buffer.utf8.firstIndex(of: 0x0A) {
            var line = String(decoding: buffer.utf8[..<nl], as: UTF8.self)
            let afterNl = buffer.utf8.index(after: nl)
            buffer.removeSubrange(..<afterNl)
            if line.hasSuffix("\r") {
                line.removeLast()
            }
            if line.hasPrefix(":") {
                // 注释/保活行；`: rotate` 标记服务端轮换
                if line.dropFirst().trimmingCharacters(in: .whitespacesAndNewlines) == "rotate" {
                    rotated = true
                }
            } else if line.hasPrefix("event:") {
                let after = line.dropFirst("event:".count)
                eventName = after.trimmingCharacters(in: .whitespacesAndNewlines)
            } else if line.hasPrefix("data:") {
                let after = line.dropFirst("data:".count)
                dataLines.append(after.trimmingCharacters(in: .whitespacesAndNewlines))
            } else if line == "id" || line.hasPrefix("id:") {
                // SSE 规范：含 NUL 的 id 忽略（保持上一个）；空 id 清空本帧 id
                let id = (line.count > 2 ? String(line.dropFirst(3)) : "")
                    .trimmingCharacters(in: .whitespacesAndNewlines)
                if !id.unicodeScalars.contains(where: { $0.value == 0 }) {
                    frameId = id.isEmpty ? nil : id
                    sawId = true
                }
            } else if line.isEmpty {
                if !dataLines.isEmpty {
                    out.append(Frame(event: eventName ?? "message", data: dataLines.joined(separator: "\n"), id: frameId))
                    // 「最近事件 id」在帧派发时才更新——id 行后、帧尾前断开的半帧不得推进续传游标
                    if sawId {
                        lastEventId = frameId
                    }
                }
                eventName = nil
                dataLines.removeAll(keepingCapacity: true)
                frameId = nil
                sawId = false
            }
        }
        return out
    }

    /// 流结束时冲刷缓冲中残留的数据行。
    ///
    /// 注意（经验教训 sse-afbe33）：feed 订阅循环在连接 EOF 时不应调用本方法——无空行结尾的
    /// 半帧不应派发，否则游标会越过服务端未确认的帧。仅供确实需要宽容冲刷的调用方使用。
    public func finish() -> [Frame] {
        var out: [Frame] = []
        if !buffer.isEmpty {
            out.append(contentsOf: feed("\n"))
        }
        if !dataLines.isEmpty {
            out.append(Frame(event: eventName ?? "message", data: dataLines.joined(separator: "\n"), id: frameId))
            if sawId {
                lastEventId = frameId
            }
            eventName = nil
            dataLines.removeAll(keepingCapacity: true)
            frameId = nil
            sawId = false
        }
        return out
    }
}
