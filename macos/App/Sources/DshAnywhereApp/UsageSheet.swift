import AppKit
import Charts
import DshCore
import Observation
import SwiftUI

// MARK: - 用量 sheet（macos-im-schedules-usage）

/// 用量编排：usage 轮询（页面可见+应用活跃+在线；扫描 3 秒/平时 20 秒/失败 10 秒，离开即停）、
/// 范围状态（预设或自定义起止）、按 Bot/按模型切换与详情对象；空态/不支持/失败可重试。
@MainActor
@Observable
final class UsageModel {
    private(set) var view: Usage.View?
    private(set) var loading = true
    private(set) var failed = false
    private(set) var unsupported = false
    private(set) var error: String?

    /// 当前范围：预设 id 或自定义（from/to 生效）。
    var presetId: String? = Usage.defaultRange
    var customFrom: Date = .distantPast
    var customTo: Date = .distantPast
    var by: Usage.By = .bot
    var focus: Usage.Focus?
    /// Bot 详情进入时待聚焦的 Bot id（首次加载成功后解析成 owner key）。
    var pendingBotId: String?

    private weak var session: AppSessionModel?
    private var pollTask: Task<Void, Never>?
    private var loadInFlight = false

    init(session: AppSessionModel?) {
        self.session = session
    }

    var zone: TimeZone { TimeZone.current }

    var range: Usage.Range {
        if let presetId {
            return Usage.preset(presetId)
        }
        return Usage.span(utcDayLiteral(customFrom), utcDayLiteral(customTo))
    }

    /// DatePicker 的本地日 → Usage 的 UTC 字面量日（yyyy-MM-dd 按本地日历取分量、UTC 午夜承载）。
    func utcDayLiteral(_ localDay: Date) -> Date {
        let cal = Calendar.current
        let comps = cal.dateComponents([.year, .month, .day], from: localDay)
        var utcComps = DateComponents()
        utcComps.year = comps.year; utcComps.month = comps.month; utcComps.day = comps.day
        return Usage.utcCalendar.date(from: utcComps) ?? localDay
    }

    var shaped: Usage.Shaped? {
        view.map { Usage.shape($0, range, by, focus) }
    }

    func start() {
        guard pollTask == nil else { return }
        pollTask = Task { [weak self] in
            await self?.load()
            while !Task.isCancelled {
                guard let self else { return }
                let scanning = self.view?.scanning ?? false
                let delay = Usage.pollDelayMs(scanning: scanning, failed: self.failed)
                try? await Task.sleep(for: .milliseconds(delay))
                guard !Task.isCancelled else { return }
                // 页面可见（模型存在即 sheet 呈现中）+ 应用活跃 + 在线才继续
                if isAppActiveForUsage() && self.session?.snapshot.screen == .connected {
                    await self.load()
                }
            }
        }
    }

    func stop() {
        pollTask?.cancel()
        pollTask = nil
    }

    func retry() {
        error = nil
        failed = false
        Task { [weak self] in await self?.load() }
    }

    func dismissError() { error = nil }

    private func load() async {
        guard let session, !loadInFlight else { return }
        loadInFlight = true
        defer { loadInFlight = false }
        loading = view == nil
        let result = await session.chatAction(endpoint: "usage", payloadJson: Usage.Requests.view(zone))
        loading = false
        switch result {
        case .ok(let value):
            if let v = Usage.decode(value) {
                error = nil
                failed = false
                unsupported = false
                view = v
                if let pending = pendingBotId, focus == nil {
                    focus = v.owners.first { ($0.key == "bot-\(pending)" || $0.id == pending) && ($0.kind == "bot" || $0.kind == "agent") }
                        .map { Usage.Focus.owner($0) }
                    pendingBotId = nil
                }
                if customFrom == .distantPast {
                    let cal = Calendar.current
                    let today = cal.startOfDay(for: Date())
                    customTo = today
                    customFrom = cal.date(byAdding: .day, value: -6, to: today)!
                }
            } else {
                failed = true
                error = I18n.tr("无法解析用量数据", "Could not decode usage data")
            }
        case .botError(let code, let message):
            if code == "bot/not-found" {
                unsupported = true
            } else {
                failed = true
                error = BotManage.errorText(code: code, message: message)
            }
        case .failure:
            failed = true
            error = BotManage.errorText(code: nil, message: nil)
        }
    }

    /// 选预设范围。
    func pick(preset id: String) {
        presetId = id
        focus = nil
    }

    /// 应用自定义起止。
    func pickCustom() {
        presetId = nil
        focus = nil
    }
}

/// 应用是否活跃（主窗口未最小化）。
func isAppActiveForUsage() -> Bool {
    NSApp.isActive && NSApp.keyWindow?.isMiniaturized != true && NSApp.mainWindow?.isMiniaturized != true
}

/// 用量 sheet：范围切换（预设 + 起止选日）、统计卡、按 Bot/按模型堆叠柱状图与柱段明细、
/// Bot/模型排行、近一年热力图；点排行进入详情（占比/同套图表/用途分布）。
struct UsageSheet: View {
    @Bindable var model: AppSessionModel
    /// Bot 详情进入时直接聚焦该 Bot（bot id，加载后解析 owner key）。
    var focusBotId: String?
    @Environment(\.dismiss) private var dismiss

    @State private var usage: UsageModel?

    private var state: JsonObject? { model.snapshot.stateRaw }

    var body: some View {
        VStack(spacing: 0) {
            header
            Divider()
            if let error = usage?.error {
                ManageNoticeLine(text: error) { usage?.dismissError() }
                    .padding(.horizontal, 12)
                    .padding(.vertical, 6)
            }
            if let usage {
                UsageSheetBody(usage: usage, state: state)
            }
        }
        .frame(minWidth: 680, minHeight: 620)
        .onAppear {
            if usage == nil {
                usage = UsageModel(session: model)
                usage?.pendingBotId = focusBotId
            }
            usage?.start()
        }
        .onDisappear { usage?.stop() }
    }

    private var header: some View {
        HStack(spacing: 8) {
            Text(I18n.tr("用量", "Usage")).font(.headline)
            Spacer()
            Button(I18n.tr("完成", "Done")) { dismiss() }
                .keyboardShortcut(.defaultAction)
        }
        .padding(12)
    }
}

/// 内容区（usage 已解包；@Bindable 提供范围与切换绑定）。
private struct UsageSheetBody: View {
    @Bindable var usage: UsageModel
    let state: JsonObject?
    @State private var pickedColumn: Int?

    var body: some View {
        if usage.unsupported {
            VStack(spacing: 10) {
                Text(I18n.tr("远端不支持用量", "Usage is not available on this host"))
                    .font(.headline)
                Text(I18n.tr("请更新远端的 DS-Bot 后再试。", "Update DS-Bot on the host and try again."))
                    .font(.callout)
                    .foregroundStyle(.secondary)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        } else if usage.loading {
            ProgressView()
                .frame(maxWidth: .infinity, maxHeight: .infinity)
        } else if usage.failed && usage.view == nil {
            VStack(spacing: 10) {
                Text(I18n.tr("读取用量失败", "Could not load usage"))
                    .font(.headline)
                Button(I18n.tr("重试", "Retry")) { usage.retry() }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        } else if let view = usage.view, view.rows.isEmpty {
            VStack(spacing: 8) {
                Text(I18n.tr("还没有用量", "No usage yet"))
                    .font(.headline)
                Text(I18n.tr("Bot 开始工作后这里会出现记录。", "Records appear once the Bots start working."))
                    .font(.callout)
                    .foregroundStyle(.secondary)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        } else if let view = usage.view {
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    headerBar
                    statsCards
                    let shaped = usage.shaped
                    chartSection
                    rankings(view)
                    focusExtraSections(view)
                    if let shaped {
                        heatSection(view, shaped: shaped)
                    }
                }
                .padding(12)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
    }

    // MARK: - 范围与比较说明

    private var headerBar: some View {
        HStack(spacing: 8) {
            if usage.focus != nil {
                Button(I18n.tr("返回总览", "Back to overview")) {
                    usage.focus = nil
                    pickedColumn = nil
                }
            }
            Picker("", selection: Binding(
                get: { usage.presetId ?? "custom" },
                set: { id in
                    if id == "custom" { usage.pickCustom() } else { usage.pick(preset: id) }
                    pickedColumn = nil
                }
            )) {
                ForEach(["24h", "7d", "30d", "12w", "12m"], id: \.self) { id in
                    Text(Usage.rangeLabel(id)).tag(id)
                }
                Text(Usage.rangeLabel("custom")).tag("custom")
            }
            .frame(width: 150)
            Spacer()
            Text(Usage.compareText(usage.range)).font(.caption).foregroundStyle(.secondary)
        }
    }

    @ViewBuilder
    private var customRangeBar: some View {
        if let view = usage.view, usage.presetId == nil {
            HStack {
                DatePicker(I18n.tr("从", "From"), selection: $usage.customFrom,
                           in: Usage.oldest(view)...Usage.today(view), displayedComponents: .date)
                DatePicker(I18n.tr("到", "To"), selection: $usage.customTo,
                           in: Usage.oldest(view)...Usage.today(view), displayedComponents: .date)
            }
        }
    }

    // MARK: - 统计卡

    private var statsCards: some View {
        let s = usage.shaped
        let sum = s?.part.total ?? Usage.Sum()
        let change = s?.part.change
        return VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .firstTextBaseline, spacing: 10) {
                Text(Usage.lastText(usage.range)).font(.headline)
                if usage.view?.scanning == true {
                    Text(I18n.tr("仍在读取旧会话，总数可能增长", "Still scanning old chats; totals may grow"))
                        .font(.caption2)
                        .foregroundStyle(.orange)
                }
                Spacer()
            }
            if usage.presetId == nil {
                customRangeBar
            }
            HStack(spacing: 18) {
                statCard(I18n.tr("总 token", "Total tokens"), Usage.compact(sum.total), full: Usage.full(sum.total))
                statCard(I18n.tr("升降", "Change"), change.map(Usage.changeText) ?? "—",
                         full: change != nil ? Usage.compareText(usage.range) : nil)
                statCard(I18n.tr("缓存命中", "Cache hit"), Usage.hitRate(sum))
                statCard(I18n.tr("输出", "Output"), Usage.compact(sum.output))
                statCard(I18n.tr("调用次数", "Calls"), Usage.compact(sum.calls))
            }
        }
    }

    private func statCard(_ title: String, _ value: String, full: String? = nil) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(title).font(.caption).foregroundStyle(.secondary)
            Text(value).font(.title3.weight(.semibold)).help(full ?? value)
        }
    }

    // MARK: - 图表与柱段明细

    private var chartSection: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text(Usage.unitLabel(usage.range.unit)).font(.subheadline.weight(.medium))
                Spacer()
                if usage.focus == nil {
                    Picker("", selection: $usage.by) {
                        Text(I18n.tr("按 Bot", "By bot")).tag(Usage.By.bot)
                        Text(I18n.tr("按模型", "By model")).tag(Usage.By.model)
                    }
                    .pickerStyle(.segmented)
                    .frame(width: 180)
                } else if let s = usage.shaped, s.focused {
                    Text(Usage.shareText(s.share, usage.range)).font(.caption).foregroundStyle(.secondary)
                }
            }
            if let s = usage.shaped {
                chart(s)
                columnDetail(s)
                legend(s)
            }
        }
    }

    /// 堆叠柱状图：系列按 position(by:) 堆叠、名次调色板着色，纵轴上限 niceTop。
    private func chart(_ s: Usage.Shaped) -> some View {
        let top = Usage.niceTop(max(s.columns.map(\.total).max() ?? 1, 1))
        return Chart(Array(s.columns.enumerated()), id: \.offset) { at, c in
            ForEach(c.parts, id: \.0) { part in
                BarMark(
                    x: .value("at", Double(at)),
                    y: .value("tokens", Double(part.1))
                )
                .foregroundStyle(by: .value("series", part.0))
            }
        }
        .chartForegroundStyleScale(domain: s.series.map(\.key), range: seriesScalePairs(s).map(\.1))
        .chartYScale(domain: 0...Double(top))
        .chartLegend(.hidden)
        .frame(height: 220)
    }

    /// 图表系列 → 调色板映射（与图例一致，按键值对数组传入 chart scale）。
    private func seriesScalePairs(_ s: Usage.Shaped) -> [(String, Color)] {
        let ranks = seriesRanks(s)
        return s.series.enumerated().map { i, series in
            (series.key, UsagePalette.color(ranks[series.key] ?? i))
        }
    }

    /// 柱段点按明细：柱列表（刻度 + 总数）选段后显示该时段各系列值（详情页为输出/输入/缓存命中）。
    @ViewBuilder
    private func columnDetail(_ s: Usage.Shaped) -> some View {
        let names = seriesNames(s)
        if let at = pickedColumn, at >= 0, at < s.columns.count {
            let c = s.columns[at]
            VStack(alignment: .leading, spacing: 4) {
                Text(c.title).font(.callout.weight(.medium))
                ForEach(c.tip, id: \.0) { tip in
                    HStack {
                        Text(names[tip.0] ?? Usage.partLabel(tip.0))
                        Spacer()
                        Text(Usage.full(tip.1)).monospacedDigit()
                    }
                    .font(.caption)
                }
            }
            .padding(8)
            .background(Color(nsColor: .controlBackgroundColor), in: RoundedRectangle(cornerRadius: Metrics.radiusMD))
        }
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 4) {
                ForEach(Array(s.columns.enumerated()), id: \.offset) { at, c in
                    Button {
                        pickedColumn = at
                    } label: {
                        VStack(spacing: 2) {
                            Text(c.tick).font(.caption2).monospacedDigit()
                            Text(Usage.compact(c.total)).font(.caption.weight(.medium)).monospacedDigit()
                        }
                        .padding(.horizontal, 6)
                        .padding(.vertical, 3)
                        .background(pickedColumn == at ? Color.accentColor.opacity(0.18) : Color.clear, in: RoundedRectangle(cornerRadius: Metrics.radiusSM))
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("\(c.title), \(Usage.full(c.total))")
                }
            }
        }
    }

    private func seriesNames(_ s: Usage.Shaped) -> [String: String] {
        guard let view = usage.view else { return [:] }
        var out: [String: String] = [
            "more": I18n.tr("其余", "More"),
            "rest": I18n.tr("群聊与其他", "Groups and others"),
            "all": I18n.tr("全部", "All"),
        ]
        let roster = Usage.roster(state)
        for series in s.series {
            if let at = series.ownerAt, at >= 0, at < view.owners.count {
                let o = view.owners[at]
                out[series.key] = Usage.ownerName(o, roster[o.id ?? ""]?.name)
            } else if let at = series.modelAt, at >= 0, at < view.models.count {
                out[series.key] = Usage.modelName(view.models[at])
            }
        }
        return out
    }

    private func legend(_ s: Usage.Shaped) -> some View {
        let names = seriesNames(s)
        let all = s.part.total.total
        let ranks = seriesRanks(s)
        return ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 10) {
                ForEach(Array(s.series.enumerated()), id: \.offset) { i, series in
                    HStack(spacing: 4) {
                        Circle()
                            .fill(UsagePalette.color(ranks[series.key] ?? i))
                            .frame(width: 8, height: 8)
                        Text("\(names[series.key] ?? series.key) \(percentOf(seriesTotal(s, series.key), all))%")
                            .font(.caption2)
                            .foregroundStyle(.secondary)
                    }
                }
            }
        }
    }

    private func seriesRanks(_ s: Usage.Shaped) -> [String: Int] {
        var out: [String: Int] = [:]
        for (i, series) in s.series.enumerated() where series.key != "more" && series.key != "rest" {
            out[series.key] = i
        }
        return out
    }

    private func seriesTotal(_ s: Usage.Shaped, _ key: String) -> Int64 {
        s.columns.reduce(Int64(0)) { $0 + ($1.parts.first { $0.0 == key }?.1 ?? 0) }
    }

    private func percentOf(_ part: Int64, _ whole: Int64) -> String {
        Usage.percent(Double(part), Double(whole))
    }

    // MARK: - 排行

    private func rankings(_ view: Usage.View) -> some View {
        let s = usage.shaped
        let all = s?.all
        let roster = Usage.roster(state)
        return VStack(alignment: .leading, spacing: 8) {
            if let all, usage.focus == nil || (s?.ownerAt ?? -1) >= 0 {
                let ranked = Usage.ranked(all.owners)
                let bots = ranked.filter { Usage.isBot(view, $0.0) }
                let others = ranked.filter { !Usage.isBot(view, $0.0) }
                if !bots.isEmpty {
                    ManageSectionTitle(text: I18n.tr("Bot 排行", "Bots"))
                    rankRows(bots + others, view, roster: roster, total: all.total.total, kind: "owner")
                }
            }
            if let all, usage.focus == nil || (s?.modelAt ?? -1) >= 0 {
                let ranked = Usage.ranked(all.models)
                if !ranked.isEmpty {
                    ManageSectionTitle(text: I18n.tr("模型排行", "Models"))
                    rankRows(ranked, view, roster: [:], total: all.total.total, kind: "model")
                }
            }
        }
    }

    @ViewBuilder
    private func rankRows(_ ranked: [(Int, Usage.Sum)], _ view: Usage.View, roster: [String: Usage.RosterBot], total: Int64, kind: String) -> some View {
        VStack(spacing: 0) {
            ForEach(Array(ranked.enumerated()), id: \.element.0) { _, entry in
                let (at, sum) = entry
                Button {
                    if kind == "owner" {
                        usage.focus = Usage.Focus.owner(view.owners[at])
                    } else {
                        usage.focus = Usage.Focus.model(view.models[at])
                    }
                    pickedColumn = nil
                } label: {
                    HStack(spacing: 8) {
                        if kind == "owner" {
                            ownerRankLabel(view.owners[at], roster)
                        } else {
                            modelRankLabel(view.models[at])
                        }
                        Spacer()
                        Text(Usage.compact(sum.total)).monospacedDigit()
                        Text(percentOf(sum.total, total) + "%").foregroundStyle(.secondary).monospacedDigit()
                    }
                    .padding(.vertical, 4)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                Divider()
            }
        }
    }

    private func ownerRankLabel(_ o: Usage.Owner, _ roster: [String: Usage.RosterBot]) -> some View {
        let name = Usage.ownerName(o, roster[o.id ?? ""]?.name)
        return VStack(alignment: .leading, spacing: 1) {
            Text(name).font(.callout)
            Text(Usage.ownerSub(o, name, roster[o.id ?? ""]?.role))
                .font(.caption2)
                .foregroundStyle(.secondary)
        }
    }

    private func modelRankLabel(_ m: Usage.Model) -> some View {
        VStack(alignment: .leading, spacing: 1) {
            Text(Usage.modelName(m)).font(.callout)
            Text(Usage.modelSub(m)).font(.caption2).foregroundStyle(.secondary)
        }
    }

    // MARK: - 详情补充：用过的模型 / 使用者 / 用途分布

    @ViewBuilder
    private func focusExtraSections(_ view: Usage.View) -> some View {
        if let s = usage.shaped, s.focused {
            if s.ownerAt >= 0 {
                let models = Usage.ranked(s.part.models)
                if !models.isEmpty {
                    ManageSectionTitle(text: I18n.tr("用过的模型", "Models used"))
                    VStack(spacing: 0) {
                        ForEach(models, id: \.0) { at, sum in
                            HStack {
                                Text(Usage.modelName(view.models[at])).font(.callout)
                                Spacer()
                                Text(Usage.compact(sum.total)).monospacedDigit()
                                Text(percentOf(sum.total, s.part.total.total) + "%").foregroundStyle(.secondary).monospacedDigit()
                            }
                            .padding(.vertical, 3)
                            Divider()
                        }
                    }
                }
            }
            if s.modelAt >= 0 {
                let owners = Usage.ranked(s.part.owners)
                if !owners.isEmpty {
                    ManageSectionTitle(text: I18n.tr("谁在用", "Who uses it"))
                    VStack(spacing: 0) {
                        ForEach(owners, id: \.0) { at, sum in
                            HStack {
                                Text(Usage.ownerName(view.owners[at], Usage.roster(state)[view.owners[at].id ?? ""]?.name)).font(.callout)
                                Spacer()
                                Text(Usage.compact(sum.total)).monospacedDigit()
                                Text(percentOf(sum.total, s.part.total.total) + "%").foregroundStyle(.secondary).monospacedDigit()
                            }
                            .padding(.vertical, 3)
                            Divider()
                        }
                    }
                }
            }
            let kinds = Usage.ranked(s.part.kinds)
            if !kinds.isEmpty {
                ManageSectionTitle(text: I18n.tr("按用途", "By purpose"))
                VStack(spacing: 0) {
                    ForEach(kinds, id: \.0) { at, sum in
                        HStack {
                            Text(Usage.kindLabel(view.kinds[at], botFocus: s.ownerAt >= 0)).font(.callout)
                            Spacer()
                            Text(Usage.compact(sum.total)).monospacedDigit()
                            Text(percentOf(sum.total, s.part.total.total) + "%").foregroundStyle(.secondary).monospacedDigit()
                        }
                        .padding(.vertical, 3)
                        Divider()
                    }
                }
            }
        }
    }

    // MARK: - 热力图

    private func heatSection(_ view: Usage.View, shaped s: Usage.Shaped) -> some View {
        let heat = Usage.heat(view, keep: s.keep)
        return VStack(alignment: .leading, spacing: 4) {
            ManageSectionTitle(text: I18n.tr("近一年每日用量", "Daily usage, last year"))
            Text(Usage.activeText(heat.active)).font(.caption).foregroundStyle(.secondary)
            HeatGrid(heat: heat)
        }
    }
}

// MARK: - 热力图网格

/// 热力图 53×7 网格：点击格子显示日期与 token。
struct HeatGrid: View {
    let heat: Usage.Heat
    @State private var picked: Date?

    private let cell = 9.0

    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(alignment: .bottom, spacing: 2) {
                    ForEach(0..<Usage.heatWeeks, id: \.self) { week in
                        VStack(alignment: .leading, spacing: 2) {
                            if let label = heat.monthLabels.first(where: { $0.0 == week }) {
                                Text(Usage.monthLabel(label.1))
                                    .font(.system(size: 8))
                                    .foregroundStyle(.secondary)
                            } else {
                                Text(" ").font(.system(size: 8))
                            }
                            HStack(spacing: 2) {
                                ForEach(heat.cells.filter { $0.week == week }, id: \.date) { c in
                                    Rectangle()
                                        .fill(cellColor(c))
                                        .frame(width: cell, height: cell)
                                        .cornerRadius(1.5)
                                        .onTapGesture { picked = c.date }
                                }
                            }
                        }
                    }
                }
            }
            if let picked, let cell = heat.cells.first(where: { $0.date == picked }) {
                Text("\(Usage.dayTitle(cell.date)) · \(Usage.full(cell.tokens))")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
        }
    }

    private func cellColor(_ c: Usage.HeatCell) -> Color {
        if c.future { return Color(nsColor: .quaternaryLabelColor) }
        switch c.level {
        case 0: return Color(nsColor: .quaternaryLabelColor)
        case 1: return Color.green.opacity(0.3)
        case 2: return Color.green.opacity(0.5)
        case 3: return Color.green.opacity(0.75)
        default: return Color.green
        }
    }
}

/// 系列调色板（按名次取色，与图例一致）。
enum UsagePalette {
    static let colors: [Color] = [
        .blue, .orange, .green, .purple, .teal, .indigo, .pink, .brown, .cyan, .mint,
    ]

    static func color(_ rank: Int) -> Color {
        colors[rank % colors.count]
    }
}
