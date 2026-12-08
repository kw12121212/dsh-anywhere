import AppKit
import DshCore
import SwiftUI

/// 工具窗口打开中转（macos-commands-windows）：菜单命令在 Scene 层无 openWindow 环境，
/// 经通知由 ContentView（持有环境）执行 openWindow。
extension Notification.Name {
    static let openToolWindow = Notification.Name("openToolWindow")
}

/// 工具窗口聚焦载荷（macos-commands-windows）：openWindow(value:) 按 Bot/群聚焦，
/// 同值复用窗口、异值多开；Codable+Hashable 由 WindowGroup(for:) 要求。
struct ToolFocus: Codable, Hashable {
    var botId: String?
    /// 记忆窗口归属（"bot"/"room" + id）。
    var memoryOwnerScope: String?
    var memoryOwnerId: String?

    var memoryOwner: MemoryPanel.Owner? {
        switch (memoryOwnerScope, memoryOwnerId) {
        case ("bot", let id?): return .bot(id)
        case ("room", let id?): return .room(id)
        default: return nil
        }
    }

    static func bot(_ id: String) -> ToolFocus {
        ToolFocus(botId: id)
    }

    static func memory(_ owner: MemoryPanel.Owner) -> ToolFocus {
        switch owner {
        case .bot(let id): return ToolFocus(botId: id, memoryOwnerScope: "bot", memoryOwnerId: id)
        case .room(let id): return ToolFocus(botId: nil, memoryOwnerScope: "room", memoryOwnerId: id)
        }
    }
}

@main
struct DshAnywhereApp: App {
    @State private var model = AppSessionModel()

    @State private var chrome: WindowChromeModel

    init() {
        let store = WindowStateStore(directory: NativeDataDirectory.url)
        let screens = NSScreen.screens.map { screen in
            let frame = screen.visibleFrame
            return MacosScreenState(
                x: frame.origin.x, y: frame.origin.y, width: frame.width, height: frame.height
            )
        }
        _chrome = State(initialValue: WindowChromeModel(store: store, screens: screens))
    }

    var body: some Scene {
        // 单主窗口（macos-shell-window）：真机实测 `Window` 场景关闭窗口即退出应用
        //（单窗口工具语义，违背「关窗常驻」规格），故按 design 登记的回退方案用
        // WindowGroup 保证启动显示与关窗常驻、Dock 点击重开，并移除「新建窗口」
        // 入口维持单主窗口；单实例由 LaunchServices 对同 bundle id 的默认行为承担。
        WindowGroup(AppIdentity.displayName) {
            ContentView(model: model, chrome: chrome)
        }
        .defaultSize(width: MacosWindowState.defaultWidth, height: MacosWindowState.defaultHeight)
        .commands {
            // 文件菜单（macos-commands-windows）：接管「新建」占位——新建 Bot ⌘N / 新建群 ⇧⌘N
            //（单主窗口语义不变，不触发系统新建窗口）。
            CommandGroup(replacing: .newItem) {
                Button(I18n.tr("新建 Bot…", "New Bot…")) {
                    model.manage.sheet = .newBot
                }
                .keyboardShortcut("n", modifiers: .command)
                Button(I18n.tr("新建群聊…", "New Group Chat…")) {
                    model.manage.sheet = .newRoom
                }
                .keyboardShortcut("n", modifiers: [.command, .shift])
            }
            // 应用菜单：固定中文标签的关于入口（标准关于面板，版本来自 Info.plist）。
            CommandGroup(replacing: .appInfo) {
                Button(I18n.tr("关于 \(AppIdentity.displayName)", "About \(AppIdentity.displayName)")) {
                    NSApplication.shared.orderFrontStandardAboutPanel(nil)
                }
            }
            // 聊天菜单（macos-commands-windows）：停止当前工作与聊天切换。
            CommandMenu(I18n.tr("聊天", "Chat")) {
                Button(I18n.tr("停止当前工作", "Stop Current Work")) {
                    model.stopCurrentSelection()
                }
                .keyboardShortcut(".", modifiers: .command)
                .disabled(!model.canStopCurrentSelection)

                Divider()

                Button(I18n.tr("上一个聊天", "Previous Chat")) {
                    model.selectAdjacentChat(-1)
                }
                .keyboardShortcut(.upArrow, modifiers: [.control, .command])
                Button(I18n.tr("下一个聊天", "Next Chat")) {
                    model.selectAdjacentChat(1)
                }
                .keyboardShortcut(.downArrow, modifiers: [.control, .command])
            }
            // 工具菜单（macos-commands-windows）：用量 ⌥⌘U 与定时任务 ⌥⌘S 独立窗口。
            // openWindow 是视图环境动作：经通知中转到持有该环境的 ContentView 打开。
            CommandMenu(I18n.tr("工具", "Tools")) {
                Button(I18n.tr("用量", "Usage")) {
                    NotificationCenter.default.post(name: .openToolWindow, object: "tool-usage")
                }
                .keyboardShortcut("u", modifiers: [.command, .option])
                Button(I18n.tr("定时任务", "Scheduled Tasks")) {
                    NotificationCenter.default.post(name: .openToolWindow, object: "tool-schedules")
                }
                .keyboardShortcut("s", modifiers: [.command, .option])
            }
            // 视图菜单（macos-app 规格 macos-app-menus-and-shortcuts）：重新加载复用
            // 既有重连编排（重新探测、重取 state 并重订阅 feed）；侧栏与检查器开合与
            // 界面共用同一绑定，菜单项状态始终与界面一致；检查器快捷键 ⌥⌘I。
            CommandMenu(I18n.tr("视图", "View")) {
                Button(I18n.tr("重新加载", "Reload")) {
                    model.retry()
                }
                .keyboardShortcut("r", modifiers: .command)
                .disabled(model.snapshot.isSubmitting)

                Divider()

                // 团队侧栏搜索（macos-team-sidebar）：⌘K 聚焦侧栏搜索框。
                Button(I18n.tr("搜索聊天", "Search Chats")) {
                    model.requestSidebarSearchFocus()
                }
                .keyboardShortcut("k", modifiers: .command)

                Button(chrome.sidebarVisibility == .detailOnly ? I18n.tr("显示侧栏", "Show Sidebar") : I18n.tr("隐藏侧栏", "Hide Sidebar")) {
                    chrome.sidebarVisibility = chrome.sidebarVisibility == .detailOnly ? .all : .detailOnly
                }
                Button(chrome.inspectorVisible ? I18n.tr("隐藏检查器", "Hide Inspector") : I18n.tr("显示检查器", "Show Inspector")) {
                    chrome.inspectorVisible.toggle()
                }
                .keyboardShortcut("i", modifiers: [.command, .option])
            }
        }

        // 工具独立窗口（macos-commands-windows）：可多开、按 Bot/群聚焦（intake macos-tool-windows 决议）。
        WindowGroup(id: "tool-usage", for: ToolFocus.self) { $focus in
            // 独立工具窗口默认字号 14 点（macos-web-typography）：未显式指定字号的文字不小于 14 点。
            UsageSheet(model: model, focusBotId: focus?.botId)
                .environment(\.font, TypeScale.windowBody)
        }
        .defaultSize(width: 880, height: 640)
        .windowResizability(.contentMinSize)

        WindowGroup(id: "tool-memory", for: ToolFocus.self) { $focus in
            // 独立工具窗口默认字号 14 点（macos-web-typography）。
            Group {
                if let owner = focus?.memoryOwner {
                    MemorySheet(model: model, owner: owner)
                } else {
                    MemorySheet(model: model, owner: .bot(focus?.botId ?? ""))
                }
            }
            .environment(\.font, TypeScale.windowBody)
        }
        .defaultSize(width: 640, height: 620)
        .windowResizability(.contentMinSize)

        WindowGroup(id: "tool-schedules", for: ToolFocus.self) { $focus in
            // 独立工具窗口默认字号 14 点（macos-web-typography）。
            SchedulesSheet(model: model, focusBotId: focus?.botId)
                .environment(\.font, TypeScale.windowBody)
        }
        .defaultSize(width: 760, height: 620)
        .windowResizability(.contentMinSize)

        WindowGroup(id: "tool-browser", for: ToolFocus.self) { $focus in
            // 独立工具窗口默认字号 14 点（macos-web-typography）。
            BotBrowserSheet(model: model, botId: focus?.botId ?? "")
                .environment(\.font, TypeScale.windowBody)
        }
        .defaultSize(width: 820, height: 640)
        .windowResizability(.contentMinSize)

        Settings {
            // 设置窗口默认字号 14 点（macos-web-typography）：未显式指定字号的文字不小于 14 点。
            SettingsView(model: model)
                .environment(\.font, TypeScale.windowBody)
        }
    }
}
