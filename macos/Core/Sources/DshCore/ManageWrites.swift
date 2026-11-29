import Foundation

/// Bot/群管理写端点的乐观叠加（macos-bot-group-manage，tech/macos-client 的
/// macos-manage-optimistic-writes）：字段级写（update-bot/set-main/set-flags/update-room
/// 及后续同族）在发出前生成补丁，每份新 state 到达时对全部在途补丁重新叠加产出展示态；
/// 补丁只存在于装饰层——`overlay` 不修改入参，调用方（控制器）的 lastState 恒为服务端原文。
/// 写成功后补拉 state 再移除补丁；失败丢弃补丁即回到真实服务端态。
public enum ManageWrites: Sendable {
    /// 一个在途写的乐观效果。
    public enum Effect: Equatable, Sendable {
        /// state.<kind>[] 里 id 对象的字段补丁（`.null` 值 = 清除该键）；对象不存在时不生效。
        case fields(kind: String, id: String, fields: JsonObject)
        /// 整对象插入或按字段合并（create-bot/duplicate-bot/create-room 的应答对象；id 相同则合并）。
        case insert(kind: String, object: JsonObject)
        /// set-main：把 id 加入（末尾，并清掉该 Bot 的 hidden）或移出 mainBotIds。
        case mainBot(id: String, main: Bool)
    }

    /// 在途补丁：key 为防重入在途键（同一键只保留最新效果）。
    public struct Patch: Equatable, Sendable {
        public let key: String
        public let effect: Effect

        public init(key: String, effect: Effect) {
            self.key = key
            self.effect = effect
        }
    }

    /// bots/rooms 条目在数组中的下标（按 id）。
    static func indexOfEntry(_ id: String, in array: [JsonValue]) -> Int? {
        array.firstIndex { $0.objectValue?.string("id") == id }
    }

    /// 把一个对象的效果应用到一个条目对象上（fields 的 .null 清除键；insert 合并全部键）。
    static func applying(fields: JsonObject, to entry: JsonObject) -> JsonObject {
        var merged = entry
        for (key, value) in fields.entries {
            if case .null = value {
                merged[key] = nil
            } else {
                merged.set(key, value)
            }
        }
        return merged
    }

    /// 把补丁列表叠加到 state 原文，产出展示态（不修改入参；state 缺对应数组时按需创建）。
    public static func overlay(_ state: JsonObject, patches: [Patch]) -> JsonObject {
        guard !patches.isEmpty else { return state }
        var out = state
        for patch in patches {
            switch patch.effect {
            case let .fields(kind, id, fields):
                guard var array = out.array(kind) else { continue }
                guard let index = indexOfEntry(id, in: array), var entry = array[index].objectValue else { continue }
                entry = applying(fields: fields, to: entry)
                array[index] = .object(entry)
                out.set(kind, .array(array))
            case let .insert(kind, object):
                guard let id = object.string("id") else { continue }
                var array = out.array(kind) ?? []
                if let index = indexOfEntry(id, in: array), var entry = array[index].objectValue {
                    entry = applying(fields: object, to: entry)
                    array[index] = .object(entry)
                } else {
                    array.append(.object(object))
                }
                out.set(kind, .array(array))
            case let .mainBot(id, main):
                var mains = out.stringList("mainBotIds")
                if main {
                    if !mains.contains(id) { mains.append(id) }
                } else {
                    mains.removeAll { $0 == id }
                }
                out.set("mainBotIds", .array(mains.map { .string($0) }))
                if main {
                    // 服务端把 Bot 设为 Main 时会同时清掉 hidden（roster.js setMain）。
                    if var array = out.array("bots"), let index = indexOfEntry(id, in: array),
                       var entry = array[index].objectValue {
                        entry["hidden"] = nil
                        array[index] = .object(entry)
                        out.set("bots", .array(array))
                    }
                }
            }
        }
        return out
    }
}
