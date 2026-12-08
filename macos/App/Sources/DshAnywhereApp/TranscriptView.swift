import DshCore
import SwiftUI

/// 聊天记录列表的共享引擎（macos-transcript-eager-layout）：ScrollView + 非惰性 VStack。
/// 同时渲染的全部行都参与真实布局测量（行数由模型按视口位置限制在 ChatTranscript.maxRenderedItems
/// 内），滚动位置与流式贴底不会因行高估算被修正而跳动。私聊、群聊、DSH Agent 聊天共用，
/// 各视图只提供行内容与列表尾部（发送箱、流式气泡）。
/// 贴底规则与网页端 ds-bot 一致：
/// - 贴底（离底不超过模型的阈值）时，内容变化（流式、新消息、刷新合并、渲染窗口移动）与窗口缩放
///   都跟到底；离底时不跟随，正在读的内容原地不动。
/// - 贴底与否只看用户滚出来的距离：内容刚变化那一帧长出来的距离不作数——否则一次到位的大段内容
///   会把贴底状态翻掉，视图停在半截。
/// - 「加载更早」：点按前记下当前首个可见行及其位置，行更新后把它放回原位（无动画）。
/// - 行集合变化时（渲染窗口随滚动移动、视口上方的行被增删或替换）：把原先压着视口上缘的那一行
///   放回原位——它压着上缘的那一截照旧，读到的内容纹丝不动（误差不超过四分之一个点）。
/// - 阅读中容器尺寸变化（窗口缩放、检查器开合）或上方的行变高：同样放回阅读锚点。锚点是最近一次
///   滚动决策之后量到的「压着视口上缘的行及其位置」；连续变化的逐帧动画期间它保持不变，
///   每一步都把同一行放回同一处，不逐帧累积误差。
/// - 尚未做滚动决策的那一帧（内容或容器刚变）量到的离底距离是变化本身造成的，不上报——
///   否则重排途中的一次瞬移会被当成用户滚到底。
/// - 首次呈现：恢复到 restoreRowId（滚动记忆），否则到底。
struct TranscriptView<RowContent: View, TailContent: View>: View {
    /// 行模型（含分隔行），已按渲染窗口裁好。
    let rows: [ChatTranscript.Row]
    /// 首次加载且尚无任何行。
    var loadingEmpty = false
    var loadingText = I18n.tr("载入历史…", "Loading history…")
    /// 有更早记录可加载（显示「加载更早」）。
    var canLoadEarlier = false
    var loadingEarlier = false
    /// 已到最早。
    var atEarliest = false
    /// 当前贴底（上一次渲染时的值）；实时状态经 `followingQuery` 向模型查询。
    var following = true
    /// 贴底状态的实时读取：离底与否随滚动随时变，滚动决策不能用渲染时的快照，
    /// 否则用户刚上翻、同一帧里又有新内容时会被当成仍在贴底而拽回底部。
    var followingQuery: (() -> Bool)? = nil
    /// 内容版本（流式文本长度、条目数、发送箱）：变化且贴底时滚到底。
    var contentVersion = 0
    /// 「回到最新」请求令牌：自增即滚到底（带动画）。
    var scrollToBottomToken = 0
    /// 回到最新胶囊的文案；nil 不显示。
    var jumpLabel: String? = nil
    /// 恢复位置：首次呈现时滚到该行顶部；nil 则滚到底。
    var restoreRowId: String? = nil
    /// 列表标识（滚动坐标系的命名空间）。
    var transcriptKey = ""
    /// 顶部悬浮的聊天名片高度：内容顶部留出同样的空白，滚到最顶时第一条消息不被名片盖住。
    var topInset: CGFloat = 0
    /// 当前团队主题调色板（表面色由它派生）。
    var palette: TeamPrefs.Palette

    let onLoadEarlier: () -> Void
    let onJump: () -> Void
    let onDistanceBelow: (Double) -> Void
    /// 正在读的条目下标变化（滚动记忆与渲染窗口；行模型里的完整下标）。
    let onVisibleTopChanged: (Int?) -> Void
    @ViewBuilder let rowContent: (ChatTranscript.Row) -> RowContent
    @ViewBuilder let tail: () -> TailContent

    /// 首次呈现是否已定位。
    @State private var positioned = false
    /// 滚动决策要用的布局记录。放在引用类型里原地更新：滚动中每一帧行位置都在变，
    /// 写 @State 会让整个列表每帧重新求值。
    @State private var log = TranscriptLog()

    init(
        rows: [ChatTranscript.Row],
        loadingEmpty: Bool = false,
        loadingText: String = I18n.tr("载入历史…", "Loading history…"),
        canLoadEarlier: Bool = false,
        loadingEarlier: Bool = false,
        atEarliest: Bool = false,
        following: Bool = true,
        followingQuery: (() -> Bool)? = nil,
        contentVersion: Int = 0,
        scrollToBottomToken: Int = 0,
        jumpLabel: String? = nil,
        restoreRowId: String? = nil,
        transcriptKey: String = "",
        topInset: CGFloat = 0,
        palette: TeamPrefs.Palette,
        onLoadEarlier: @escaping () -> Void,
        onJump: @escaping () -> Void,
        onDistanceBelow: @escaping (Double) -> Void,
        onVisibleTopChanged: @escaping (Int?) -> Void = { _ in },
        @ViewBuilder rowContent: @escaping (ChatTranscript.Row) -> RowContent,
        @ViewBuilder tail: @escaping () -> TailContent
    ) {
        self.rows = rows
        self.loadingEmpty = loadingEmpty
        self.loadingText = loadingText
        self.canLoadEarlier = canLoadEarlier
        self.loadingEarlier = loadingEarlier
        self.atEarliest = atEarliest
        self.following = following
        self.followingQuery = followingQuery
        self.contentVersion = contentVersion
        self.scrollToBottomToken = scrollToBottomToken
        self.jumpLabel = jumpLabel
        self.restoreRowId = restoreRowId
        self.transcriptKey = transcriptKey
        self.topInset = topInset
        self.palette = palette
        self.onLoadEarlier = onLoadEarlier
        self.onJump = onJump
        self.onDistanceBelow = onDistanceBelow
        self.onVisibleTopChanged = onVisibleTopChanged
        self.rowContent = rowContent
        self.tail = tail
    }

    /// 此刻是否贴底（优先问模型）。
    private var isFollowing: Bool { followingQuery?() ?? following }

    private var spaceName: String { "transcript-\(transcriptKey)" }
    private var bottomId: String { "transcript-bottom" }
    private var headerId: String { "transcript-header" }

    var body: some View {
        // 外层量取滚动容器的高度与宽度：离底距离 = 内容底边在滚动容器坐标系里的 y − 容器高度。
        GeometryReader { outer in
            let signal = TranscriptSignal(
                rowIds: rows.map(\.id),
                version: contentVersion,
                token: scrollToBottomToken,
                size: [outer.size.width, outer.size.height]
            )
            ScrollViewReader { proxy in
                ScrollView {
                    TranscriptContent(
                        header: TranscriptHeader(
                            loadingEmpty: loadingEmpty,
                            loadingText: loadingText,
                            loadingEarlier: loadingEarlier,
                            canLoadEarlier: canLoadEarlier,
                            atEarliest: atEarliest,
                            palette: palette,
                            onLoadEarlier: { anchorThen { onLoadEarlier() } }
                        ),
                        rows: rows,
                        topInset: topInset,
                        spaceName: spaceName,
                        bottomId: bottomId,
                        headerId: headerId,
                        rowContent: rowContent,
                        tail: tail
                    )
                }
                .coordinateSpace(name: spaceName)
                .onPreferenceChange(TranscriptBottomEdgeKey.self) { edge in
                    let height = outer.size.height
                    guard height > 0 else { return }
                    let distance = Double(edge - height)
                    log.lastDistance = distance
                    // 内容或容器刚变化、滚动决策还没做：这一帧的离底距离是变化本身长出来的（贴底时
                    // 长出来的一截，或重排途中的瞬移），不作数。决策后没引起任何滚动的，由决策按实际
                    // 回报（settle）；引起了的，复位落地那一帧会重新量。
                    if signal != log.settledSignal {
                        log.pendingDistance = distance
                        return
                    }
                    onDistanceBelow(distance)
                }
                .onPreferenceChange(TranscriptRowFramesKey.self) { frames in
                    recordLayout(frames, signal: signal)
                }
                .onChange(of: signal) { old, new in
                    settle(old: old, new: new, proxy: proxy, container: outer.size.height)
                }
                .onAppear {
                    guard !positioned, !rows.isEmpty else { return }
                    positioned = true
                    placeInitially(new: signal, proxy: proxy)
                }
                .overlay(alignment: .bottom) {
                    if let jumpLabel {
                        jumpPill(label: jumpLabel)
                            .padding(.bottom, Metrics.spaceSM)
                    }
                }
            }
        }
    }

    private func jumpPill(label: String) -> some View {
        Button {
            onJump()
        } label: {
            HStack(spacing: 6) {
                Image(systemName: "arrow.down")
                Text(label)
            }
            .font(TypeScale.captionStrong)
            .foregroundStyle(Surface.userInk(palette))
            .padding(.horizontal, Metrics.spaceMD)
            .padding(.vertical, Metrics.spaceSM - 2)
            .background(Capsule().fill(Surface.userBubble(palette)))
            .overlay(Capsule().strokeBorder(Surface.ink(palette).opacity(0.08), lineWidth: 1))
            .shadow(color: .black.opacity(0.12), radius: 8, y: 2)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
    }

    // MARK: - 滚动决策

    /// 记下锚点再触发加载：行更新后把「当前首个完整可见行」放回原位。停在最顶（首行可见）时
    /// 改以列表头部为锚点——加载后从新载入的这一段开头看起。
    private func anchorThen(_ action: () -> Void) {
        if let visible = Self.firstVisible(log.stableFrames), visible.key != rows.first?.id {
            log.pendingAnchorId = visible.key
            log.pendingAnchorTop = visible.frame.top
        } else {
            log.pendingAnchorId = headerId
        }
        action()
    }

    /// 各行位置里首个完整可见的行（顶边不低于视口顶的行里最靠上的）；没有则取最靠近视口顶的那一行。
    private static func firstVisible(_ frames: [String: RowFrame]) -> (key: String, frame: RowFrame)? {
        var found: (key: String, frame: RowFrame)?
        for (key, frame) in frames where frame.top >= -0.5 {
            if found == nil || frame.top < found!.frame.top { found = (key, frame) }
        }
        if let found { return found }
        return frames.max { $0.value.top < $1.value.top }.map { ($0.key, $0.value) }
    }

    /// 压着视口上缘的行：顶边不高于上缘的行里最靠下的那一行（它露在视口里的只有下半截）。
    private static func topEdgeRow(_ frames: [String: RowFrame]) -> (key: String, frame: RowFrame)? {
        frames.filter { $0.value.top <= 0.5 }.max { $0.value.top < $1.value.top }.map { ($0.key, $0.value) }
    }

    /// 行位置变化：把这一帧记为「最近一次布局」；行集合或变化信号头一回落地时，先把上一帧留作
    /// 「变化前的那一次」（复位阅读位置要的是它）；再把首个完整可见的条目回报给模型。
    /// 新布局的行位置回调先于 onChange 到达，所以不能等滚动决策时再去找变化前的位置。
    private func recordLayout(_ frames: [String: RowFrame], signal: TranscriptSignal) {
        let ids = rows.map(\.id)
        guard frames.count == ids.count, ids.allSatisfy({ frames[$0] != nil }) else { return }
        let changed = log.stableRows != ids
        if changed || log.recordedSignal != signal {
            if !log.stableRows.isEmpty {
                log.previousRows = log.stableRows
                log.previousFrames = log.stableFrames
            }
            log.recordedSignal = signal
        }
        log.stableRows = ids
        log.stableFrames = frames
        if log.compensating {
            // 复位刚发出：落地这一帧的可见位置不作数，阅读锚点也照旧用复位前的那个——逐帧动画里
            // 这一面旗子可能被下一步的过渡帧吃掉，落地帧若按实测改锚点会被带偏、逐步累积。
            log.compensating = false
            return
        }
        guard positioned else { return }
        if signal == log.settledSignal {
            // 决策之后量到的才是用户真实看到的位置；停在最顶（列表头部压着上缘）时没有锚点行。
            log.readAnchor = Self.topEdgeRow(frames).map { (key: $0.key, top: $0.frame.top) }
        }
        if changed, !isFollowing, let edge = Self.topEdgeRow(log.previousFrames), ids.contains(edge.key) {
            // 行集合刚变、阅读位置还没复位：这一帧的可见位置不作数，等复位后的布局再回报。
            return
        }
        // 阅读中、这一帧的变化还没决策：可见位置是过渡态（复位前），不回报给模型；
        // 决策后没引起滚动的，由决策按这一帧的实际位置补报（settle）。
        if signal != log.settledSignal, !isFollowing { return }
        reportVisible(frames)
    }

    /// 把首个完整可见的条目回报给模型（滚动记忆与渲染窗口）；与上次相同则不打扰。
    private func reportVisible(_ frames: [String: RowFrame]) {
        guard !rows.isEmpty, let visible = Self.firstVisible(frames), visible.frame.top >= -0.5,
              let at = rows.firstIndex(where: { $0.id == visible.key }) else { return }
        // 顶上是分隔行时记其后的第一条条目。
        let index = rows[at...].first { $0.index != nil }?.index
        if index != log.reportedTopIndex {
            log.reportedTopIndex = index
            onVisibleTopChanged(index)
        }
    }

    /// 变化后的滚动决策。贴底与否一律问模型的实时状态（贴底标记只在按实际距离回报时才变，
    /// 所以这里读到的就是变化前的贴底状态）。
    private func settle(old: TranscriptSignal, new: TranscriptSignal, proxy: ScrollViewProxy, container: CGFloat) {
        var acted = false
        defer {
            log.settledSignal = new
            // 这次变化没引起任何滚动（离底时末尾追加、窗口变高后仍然离底……）：这一帧的离底距离与
            // 可见位置都是实际的，按实回报——窗口变高后已经贴近底部的话要恢复贴底；一口气滚到
            // 渲染窗口边上之后不再有后续帧，可见位置得在这里报出去，窗口才会跟着移动。
            if !acted, !new.rowIds.isEmpty {
                if let distance = log.pendingDistance {
                    onDistanceBelow(distance)
                }
                if log.recordedSignal == new {
                    reportVisible(log.stableFrames)
                }
            }
            log.pendingDistance = nil
        }
        if !positioned {
            // 首次呈现时还没有行：行一到就定位。
            guard !new.rowIds.isEmpty else { return }
            positioned = true
            if new.token == old.token {
                acted = true
                placeInitially(new: new, proxy: proxy)
                return
            }
        }
        if new.token != old.token {
            acted = true
            withAnimation(.easeOut(duration: 0.25)) {
                proxy.scrollTo(bottomId, anchor: .bottom)
            }
            // 点按「回到最新」、新分段首页落地都走这里：先按贴底算，动画途中不弹胶囊。
            // 动画走完后核对一次：其间内容还在长的话动画的终点会过时；用户已经上翻则作罢。
            onDistanceBelow(0)
            log.wantBottom = true
            let log = self.log
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) {
                guard log.wantBottom else { return }
                log.wantBottom = false
                if isFollowing, log.lastDistance > 1 {
                    jump(proxy, to: bottomId, anchor: .bottom)
                }
            }
            return
        }
        if let anchor = log.pendingAnchorId {
            acted = true
            log.pendingAnchorId = nil
            if anchor == headerId {
                jump(proxy, to: anchor, anchor: .top)
            } else if new.rowIds.contains(anchor) {
                putBack(anchor, top: log.pendingAnchorTop, rows: new.rowIds, proxy: proxy, container: container)
            }
            return
        }
        let contentChanged = new.rowIds != old.rowIds || new.version != old.version
        if contentChanged, isFollowing {
            // 贴底时内容变化（流式、新消息、刷新合并、渲染窗口移动）：跟到底。
            acted = true
            jump(proxy, to: bottomId, anchor: .bottom)
            return
        }
        if new.size != old.size {
            // 窗口缩放、检查器开合：贴底则跟到底；阅读中把阅读锚点放回原位。停在最顶（列表头部
            // 压着上缘，没有锚点行）时不动——照旧从开头看起。
            if isFollowing {
                acted = true
                jump(proxy, to: bottomId, anchor: .bottom)
            } else if let anchor = log.readAnchor, new.rowIds.contains(anchor.key) {
                acted = true
                log.compensating = true
                putBack(anchor.key, top: anchor.top, rows: new.rowIds, proxy: proxy, container: container)
            }
            return
        }
        // 行集合或内容变了、正在读：视口上缘那一行及其上方的行有增删替换、或上方内容变了（行高
        // 可能变）时，把它放回原位。此时新布局已经完成（行位置回调先到），按 id 滚动用的就是新几何。
        let before = log.recordedSignal == new
            ? (rows: log.previousRows, frames: log.previousFrames)
            : (rows: log.stableRows, frames: log.stableFrames)
        guard !before.rows.isEmpty, contentChanged else { return }
        let anchor: (key: String, top: CGFloat)?
        if let reading = log.readAnchor, before.rows.contains(reading.key), new.rowIds.contains(reading.key) {
            anchor = reading
        } else {
            anchor = Self.topEdgeRow(before.frames).flatMap { edge in
                new.rowIds.contains(edge.key) ? (key: edge.key, top: edge.frame.top) : nil
            }
        }
        guard let anchor else { return }
        if before.rows != new.rowIds,
           let anchorBefore = before.rows.firstIndex(of: anchor.key),
           let anchorAfter = new.rowIds.firstIndex(of: anchor.key),
           before.rows[...anchorBefore] == new.rowIds[...anchorAfter] {
            // 锚点上方的行没变（只在末尾追加）：位置本来就是对的。
            return
        }
        acted = true
        log.compensating = true
        putBack(anchor.key, top: anchor.top, rows: new.rowIds, proxy: proxy, container: container)
    }

    /// 首次定位：恢复到滚动记忆的那一行，否则到底。模型里的贴底状态可能是上一个对话留下的，
    /// 到底之前先把它归位，免得离底期间的那套复位逻辑来插手。
    private func placeInitially(new: TranscriptSignal, proxy: ScrollViewProxy) {
        log.settledSignal = new
        if let restoreRowId, new.rowIds.contains(restoreRowId) {
            jump(proxy, to: restoreRowId, anchor: .top)
        } else {
            onDistanceBelow(0)
            jump(proxy, to: bottomId, anchor: .bottom)
        }
    }

    /// 把 `id` 这一行放回变化前的位置（顶边在滚动坐标系里的 `top`）。
    /// `scrollTo` 的分数锚点把行顶对到 `y × (容器高 − 该行占的高度)` 处（实测：高度含行距，
    /// 负值与大于 1 都不裁剪，结果取整到半点）。高度还量不到、或与容器高相同时锚点无从表达，
    /// 退回把它对到视口顶部。
    private func putBack(_ id: String, top: CGFloat, rows: [String], proxy: ScrollViewProxy, container: CGFloat) {
        if abs(top) <= 0.5 {
            jump(proxy, to: id, anchor: .top)
            return
        }
        if container > 0, log.stableRows == rows, let frame = log.stableFrames[id] {
            let span = container - frame.height
            if abs(span) > 0.5 {
                jump(proxy, to: id, anchor: UnitPoint(x: 0, y: top / span))
                return
            }
        }
        if log.readAnchor?.key == id {
            // 退回对顶时意图随之改成对顶，阅读锚点才与实际位置一致。
            log.readAnchor = (id, 0)
        }
        jump(proxy, to: id, anchor: .top)
    }

    /// 无动画滚动（流式贴底、锚点复位、首次定位都不播动画，避免过渡期间的画面跳动）。
    private func jump(_ proxy: ScrollViewProxy, to id: String, anchor: UnitPoint) {
        var transaction = Transaction()
        transaction.disablesAnimations = true
        withTransaction(transaction) {
            proxy.scrollTo(id, anchor: anchor)
        }
    }
}

/// 滚动决策用的布局记录（见 TranscriptView；引用类型，原地更新不触发视图刷新）。
@MainActor
final class TranscriptLog {
    /// 「加载更早」点按后等待复位的锚点行及其顶边位置。
    var pendingAnchorId: String?
    var pendingAnchorTop: CGFloat = 0
    /// 上次上报的首个可见条目下标（去重）。
    var reportedTopIndex: Int?
    /// 最近一次布局：各行 id 与各自在视口坐标系里的位置。
    var stableRows: [String] = []
    var stableFrames: [String: RowFrame] = [:]
    /// 行集合或变化信号落地前的那一次布局。
    var previousRows: [String] = []
    var previousFrames: [String: RowFrame] = [:]
    /// 阅读锚点：最近一次滚动决策之后量到的、压着视口上缘的行及其顶边位置。
    var readAnchor: (key: String, top: CGFloat)?
    /// 滚动决策还没做的那一帧量到的离底距离（决策后按需回报）。
    var pendingDistance: Double?
    /// 上一次做完滚动决策的信号：其后头几帧若贴底，量到的离底距离不作数。
    var settledSignal: TranscriptSignal?
    /// 上一次留住「变化前布局」时的信号。
    var recordedSignal: TranscriptSignal?
    /// 复位已发出、落地那一帧的可见位置不作数。
    var compensating = false
    /// 最近一次量到的离底距离，以及「回到最新」的动画跳转是否还待核对。
    var lastDistance: Double = 0
    var wantBottom = false
}

/// 变化信号：行集合、内容版本、回底令牌、滚动容器尺寸任一变化都会触发一次滚动决策。
struct TranscriptSignal: Equatable {
    let rowIds: [String]
    let version: Int
    let token: Int
    /// 滚动容器的宽高：窗口缩放时行会重排，贴底与阅读位置都要跟着复位。
    let size: [CGFloat]
}

extension Range<Int> {
    /// 夹到 `0..<count` 内：渲染窗口与条目数组短暂不同步时也不越界。
    func clipped(to count: Int) -> Range<Int> {
        let lower = min(max(0, lowerBound), count)
        return lower..<max(lower, min(upperBound, count))
    }
}

/// 滚动内容本体：头部（加载入口）、各行、尾部与底缘探针。与滚动容器分开，离屏渲染工具可直接画它。
struct TranscriptContent<RowContent: View, TailContent: View>: View {
    let header: TranscriptHeader
    let rows: [ChatTranscript.Row]
    let topInset: CGFloat
    let spaceName: String
    let bottomId: String
    let headerId: String
    @ViewBuilder let rowContent: (ChatTranscript.Row) -> RowContent
    @ViewBuilder let tail: () -> TailContent

    var body: some View {
        // 内容列居中限宽（网页端 --bt-chat-w: min(960px, 100%)）。
        VStack(alignment: .leading, spacing: 0) {
            header.id(headerId)
            ForEach(rows) { row in
                // 探针量的是这一行在列表里占的框（内容 + 行距）——与 scrollTo 锚点用的是同一个框。
                rowContent(row)
                    .padding(.bottom, Metrics.transcriptRowGap)
                    .background(RowTopProbe(rowId: row.id, space: spaceName))
                    .id(row.id)
            }
            tail()
            Color.clear.frame(height: 1).id(bottomId)
            // 末项底缘探针：内容底边在滚动容器坐标系里的 y（换算离底距离用）。
            GeometryReader { geo in
                Color.clear.preference(
                    key: TranscriptBottomEdgeKey.self,
                    value: geo.frame(in: .named(spaceName)).maxY
                )
            }
            .frame(height: 0)
        }
        .padding(.horizontal, Metrics.spaceMD)
        .padding(.top, topInset + Metrics.spaceSM)
        .padding(.bottom, Metrics.spaceXS)
        .frame(maxWidth: Metrics.chatColumnWidth)
        .frame(maxWidth: .infinity)
    }
}

/// 列表头部：首次加载提示 / 「加载更早」/ 已到最早。
struct TranscriptHeader: View {
    var loadingEmpty = false
    var loadingText = I18n.tr("载入历史…", "Loading history…")
    var loadingEarlier = false
    var canLoadEarlier = false
    var atEarliest = false
    let palette: TeamPrefs.Palette
    let onLoadEarlier: () -> Void

    var body: some View {
        VStack(spacing: Metrics.spaceXS) {
            if loadingEmpty {
                ProgressView(loadingText)
                    .font(TypeScale.secondary)
                    .padding(.top, 32)
            } else if loadingEarlier {
                ProgressView()
            } else if canLoadEarlier {
                topButton(I18n.tr("加载更早", "Load earlier"), action: onLoadEarlier)
            } else if atEarliest {
                Text(I18n.tr("已到最早", "Beginning of the session"))
                    .font(TypeScale.caption)
                    .foregroundStyle(Surface.inkTertiary(palette))
            }
        }
        .frame(maxWidth: .infinity)
        .padding(.bottom, Metrics.spaceSM)
    }

    private func topButton(_ title: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(title)
                .font(TypeScale.captionStrong)
                .foregroundStyle(Surface.inkSecondary(palette))
                .padding(.horizontal, Metrics.spaceMD)
                .padding(.vertical, Metrics.spaceXS + 1)
                .background(Capsule().fill(Surface.hoverFill(palette)))
        }
        .buttonStyle(.plain)
    }
}

/// 列表末项底边在滚动容器坐标系里的 y。
private struct TranscriptBottomEdgeKey: PreferenceKey {
    static let defaultValue: CGFloat = 0
    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) { value = nextValue() }
}


/// 一行在滚动坐标系里的位置：顶边与它在列表里占的高度（含行距）。
struct RowFrame: Equatable {
    var top: CGFloat
    var height: CGFloat
}

/// 各行在滚动坐标系里的位置（找首个可见行、复位阅读位置用）。
private struct TranscriptRowFramesKey: PreferenceKey {
    static let defaultValue: [String: RowFrame] = [:]
    static func reduce(value: inout [String: RowFrame], nextValue: () -> [String: RowFrame]) {
        value.merge(nextValue()) { _, new in new }
    }
}

/// 行位置探针。
private struct RowTopProbe: View {
    let rowId: String
    let space: String

    var body: some View {
        GeometryReader { geo in
            let frame = geo.frame(in: .named(space))
            Color.clear.preference(
                key: TranscriptRowFramesKey.self,
                value: [rowId: RowFrame(top: frame.minY, height: frame.height)]
            )
        }
    }
}
