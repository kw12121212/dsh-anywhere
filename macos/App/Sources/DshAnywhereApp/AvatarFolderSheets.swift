import AppKit
import DshCore
import SwiftUI

// MARK: - 头像库 sheet（macos-avatars-folders）

/// 头像库（从 Bot 设置「从头像库选择」进入）：分页网格（最新在前）、导入（打开面板/Finder 拖入→
/// 逐张方形裁剪→队列清空后一次 avatar-import→结果摘要）、点选即设头像（乐观写）、
/// 删除行内二次确认并显示服务端结果；关闭时回到 Bot 设置。
struct AvatarLibrarySheet: View {
    @Bindable var model: AppSessionModel
    let botId: String
    @Environment(\.dismiss) private var dismiss

    private var manage: ManageModel { model.manage }
    private var state: JsonObject? { model.snapshot.stateRaw }
    private var profile: BotManage.Profile? { BotManage.profileOf(state, botId) }

    @State private var items: [AvatarLibrary.Item] = []
    @State private var total = 0
    @State private var next = 0
    @State private var loading = true
    @State private var importing = false
    @State private var info: String?
    @State private var error: String?
    @State private var resultLine: String?
    /// 待裁剪队列（上限 10 张一批，同 Android take(10)）；拖入追加不替换。
    @State private var pending: [PendingImage] = []
    @State private var cropping: CroppingImage?
    /// 已编码待提交（队列清空后一次 avatar-import）。
    @State private var ready: [(name: String, url: String)] = []
    @State private var confirmingDelete: AvatarLibrary.Item?
    /// 读取代次号（offset==0 自增，丢弃过期首页应答）。
    @State private var generation = 0

    static let batchMax = 10

    struct PendingImage: Identifiable, Equatable {
        let id = UUID()
        let name: String
        let bytes: [UInt8]
    }

    struct CroppingImage: Equatable {
        let pending: PendingImage
        let width: Int
        let height: Int
    }

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Text(I18n.tr("头像库", "Avatar Library")).font(.headline)
                Spacer()
                Button(I18n.tr("导入…", "Import…")) { pickFiles() }
                    .disabled(!pending.isEmpty || cropping != nil || importing)
                Button(I18n.tr("完成", "Done")) { close() }
                    .keyboardShortcut(.defaultAction)
            }
            .padding(12)
            Divider()
            if let info {
                ManageNoticeLine(text: info) { self.info = nil }
                    .padding(8)
            }
            if let error {
                ManageNoticeLine(text: error) { self.error = nil }
                    .padding(8)
            }
            if let resultLine {
                Text(resultLine)
                    .font(.callout)
                    .padding(.horizontal, 12)
            }
            content
        }
        .frame(minWidth: 480, minHeight: 460)
        .onAppear(perform: loadFirst)
        .onDrop(of: [.fileURL], isTargeted: nil) { providers in
            handleDrop(providers)
        }
        .sheet(item: Binding(
            get: { cropping.map { CroppingShown(image: $0) } },
            set: { shown in
                // 系统手势/Esc 关掉裁剪 sheet 时同步清状态（避免卡在「正在裁剪」）
                if shown == nil {
                    cropping = nil
                    pending = []
                    ready = []
                }
            }
        )) { shown in
            CropSheet(image: shown.image,
                      onConfirm: { square in confirmCrop(shown.image, square: square) },
                      onSkip: { skipCrop() },
                      onCancel: { cancelCrop() })
        }
    }

    private struct CroppingShown: Identifiable {
        let image: CroppingImage
        var id: UUID { image.pending.id }
    }

    /// 关闭：回到 Bot 设置（set-photo 场景要求「返回 A 的设置」）。
    private func close() {
        manage.sheet = .botSettings(botId)
    }

    @ViewBuilder
    private var content: some View {
        if let cropping {
            Text(I18n.tr("正在裁剪（队列还有 \(pending.count) 张）…", "Cropping (\(pending.count) more in queue)…"))
                .font(.callout)
                .foregroundStyle(.secondary)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
        } else if importing {
            VStack(spacing: 8) {
                ProgressView()
                Text(I18n.tr("正在导入…", "Importing…"))
                    .font(.callout)
                    .foregroundStyle(.secondary)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        } else if items.isEmpty && loading {
            ProgressView(I18n.tr("正在读取头像库…", "Loading the library…"))
                .frame(maxWidth: .infinity, maxHeight: .infinity)
        } else if items.isEmpty {
            VStack(spacing: 10) {
                Text(I18n.tr("头像库还是空的", "The library is empty"))
                    .foregroundStyle(.secondary)
                Text(I18n.tr("点「导入…」或把图片拖到这里", "Use Import… or drop images here"))
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        } else {
            ScrollView {
                LazyVGrid(columns: Array(repeating: GridItem(.adaptive(minimum: 96), spacing: 10), count: 4), spacing: 10) {
                    ForEach(items) { item in
                        AvatarCell(item: item, selected: profile?.photo == item.image) {
                            pick(item)
                        } onDelete: {
                            confirmingDelete = item
                        }
                        .overlay {
                            if confirmingDelete?.id == item.id {
                                ManageInlineConfirm(
                                    title: I18n.tr("删除这张照片？", "Delete this photo?"),
                                    text: I18n.tr("正在使用它的 Bot 仍保留头像。", "Bots using it keep their avatar."),
                                    confirmLabel: I18n.tr("删除", "Delete"),
                                    onConfirm: {
                                        confirmingDelete = nil
                                        delete(item)
                                    },
                                    onCancel: { confirmingDelete = nil }
                                )
                                .padding(4)
                                .background(.thinMaterial, in: RoundedRectangle(cornerRadius: Metrics.radiusMD))
                            }
                        }
                    }
                    if next < total {
                        Button(I18n.tr("加载更多（\(next)/\(total)）", "Load more (\(next)/\(total))")) {
                            loadMore()
                        }
                        .buttonStyle(.link)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .gridCellColumns(4)
                    }
                }
                .padding(12)
            }
        }
    }

    // MARK: - 读取（代次号 + id 去重）

    private func loadFirst() {
        generation += 1
        load(offset: 0)
    }

    private func loadMore() {
        load(offset: next)
    }

    private func load(offset: Int) {
        let gen = generation
        Task { [weak model] in
            guard let model else { return }
            let result = await model.chatAction(endpoint: "avatar-library", payloadJson: AvatarLibrary.Requests.library(offset: offset))
            await MainActor.run { [self] in
                // 过期的首页应答（导入后又触发 loadFirst 等）丢弃
                guard offset != 0 || gen == generation else { return }
                switch result {
                case .ok(let value):
                    let page = AvatarLibrary.decodePage(value)
                    if offset == 0 {
                        items = page.items
                    } else {
                        // id 去重（刷新与加载更多交错时）
                        let known = Set(items.map(\.id))
                        items += page.items.filter { !known.contains($0.id) }
                    }
                    total = page.total
                    next = page.next
                    loading = false
                case .botError(let code, let message):
                    loading = false
                    error = BotManage.errorText(code: code, message: message)
                case .failure:
                    loading = false
                    error = BotManage.errorText(code: nil, message: nil)
                }
            }
        }
    }

    // MARK: - 导入（面板/拖入 → 逐张裁剪 → 队列清空后一次提交）

    private func pickFiles() {
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = true
        panel.canChooseDirectories = false
        panel.canChooseFiles = true
        panel.allowedContentTypes = [.png, .jpeg, .gif, .webP]
        if panel.runModal() == .OK {
            enqueue(urls: panel.urls)
        }
    }

    private func handleDrop(_ providers: [NSItemProvider]) -> Bool {
        Task { [self] in
            // 串行 await（避免并发回调共写数组的数据竞争）
            var urls: [URL] = []
            for provider in providers {
                let url: URL? = await withCheckedContinuation { continuation in
                    _ = provider.loadObject(ofClass: URL.self) { url, _ in
                        continuation.resume(returning: url)
                    }
                }
                if let url { urls.append(url) }
            }
            enqueue(urls: urls)
        }
        return true
    }

    private func enqueue(urls: [URL]) {
        guard !urls.isEmpty else { return }
        var queue = pending
        var skipped = 0
        var accepted = 0
        for url in urls {
            guard accepted < Self.batchMax else { break }
            guard let bytes = AvatarImage.readBytes(url: url) else {
                skipped += 1
                continue
            }
            queue.append(PendingImage(name: url.lastPathComponent, bytes: bytes))
            accepted += 1
        }
        if skipped > 0 {
            info = I18n.tr("有 \(skipped) 个文件无法读取，已跳过", "\(skipped) file(s) could not be read and were skipped")
        }
        pending = queue
        startNextCrop()
    }

    private func startNextCrop() {
        guard cropping == nil, !pending.isEmpty else {
            // 队列清空且有待提交：一次导入
            if pending.isEmpty, !ready.isEmpty {
                submitBatch()
            }
            return
        }
        let nextItem = pending.removeFirst()
        if let size = AvatarImage.imageSize(bytes: nextItem.bytes) {
            cropping = CroppingImage(pending: nextItem, width: size.width, height: size.height)
        } else {
            info = AvatarLibrary.problemText(.notImage) + "（\(nextItem.name)）"
            startNextCrop()
        }
    }

    private func confirmCrop(_ image: CroppingImage, square: AvatarLibrary.Square) {
        cropping = nil
        let name = image.pending.name
        let bytes = image.pending.bytes
        Task { [self] in
            let encoded = await AvatarImage.encode(bytes: bytes, square: square)
            switch encoded {
            case .ok(let url, _):
                ready.append((name, url))
            case .bad(let problem):
                info = AvatarLibrary.problemText(problem) + "（\(name)）"
            }
            startNextCrop()
        }
    }

    private func skipCrop() {
        cropping = nil
        startNextCrop()
    }

    private func cancelCrop() {
        cropping = nil
        pending = []
        ready = []
    }

    /// 一次提交整批（队列清空后调用）。
    private func submitBatch() {
        let batch = ready
        ready = []
        guard !batch.isEmpty else { return }
        importing = true
        Task { [weak model, self] in
            guard let model else { return }
            let result = await model.chatAction(endpoint: "avatar-import", payloadJson: AvatarLibrary.Requests.import(items: batch))
            importing = false
            switch result {
            case .ok(let value):
                let decoded = AvatarLibrary.decodeImport(value)
                resultLine = AvatarLibrary.importSummary(decoded)
                if !decoded.failed.isEmpty {
                    info = decoded.failed.map { "\($0.name)：\($0.message)" }.joined(separator: "；")
                }
            case .botError(let code, let message):
                error = BotManage.errorText(code: code, message: message)
            case .failure:
                error = BotManage.errorText(code: nil, message: nil)
            }
            loadFirst()
        }
    }

    // MARK: - 设头像与删除

    /// 点选设头像：乐观写（与设置面板「移除照片」共用在途键），失败显示在 sheet 内。
    private func pick(_ item: AvatarLibrary.Item) {
        let shape = profile?.shape
        var avatarFields = jfields(("image", .string(item.image)))
        if let shape {
            avatarFields.set("shape", .string(shape))
        }
        manage.write(
            key: "\(botId):photo",
            endpoint: "update-bot",
            payloadJson: BotManage.Requests.updatePhoto(botId, shape, item.image),
            effect: .fields(kind: "bots", id: botId, fields: jfields(("avatar", .object(avatarFields))))
        ) { [manage] _ in
            manage.sheet = .botSettings(botId)
        } onFailure: { text in
            error = text
        }
    }

    private func delete(_ item: AvatarLibrary.Item) {
        Task { [weak model] in
            guard let model else { return }
            let result = await model.chatAction(endpoint: "avatar-delete", payloadJson: AvatarLibrary.Requests.delete(id: item.id))
            await MainActor.run { [self] in
                switch result {
                case .ok(let value):
                    // 服务端结果（应答为布尔：true=已删除，false=已不在库中）
                    if value.boolValue == false {
                        info = I18n.tr("这张照片已不在头像库中", "This photo is no longer in the library")
                    } else {
                        info = I18n.tr("已从头像库删除", "Deleted from the library")
                    }
                    loadFirst()
                case .botError(let code, let message):
                    error = BotManage.errorText(code: code, message: message)
                case .failure:
                    error = BotManage.errorText(code: nil, message: nil)
                }
            }
        }
    }
}

/// 头像缩略图单元（NSImage 后台解码；点选设头像、右键删除；当前头像高亮）。
struct AvatarCell: View {
    let item: AvatarLibrary.Item
    let selected: Bool
    let onPick: () -> Void
    let onDelete: () -> Void

    @State private var image: NSImage?

    var body: some View {
        Button(action: onPick) {
            VStack(spacing: 4) {
                Group {
                    if let image {
                        Image(nsImage: image)
                            .resizable()
                            .scaledToFill()
                    } else {
                        Color.secondary.opacity(0.15)
                    }
                }
                .frame(width: 88, height: 88)
                .clipShape(RoundedRectangle(cornerRadius: Metrics.radiusLG))
                .overlay(
                    RoundedRectangle(cornerRadius: Metrics.radiusLG)
                        .strokeBorder(selected ? Color.accentColor : Color.clear, lineWidth: 3)
                )
                Text(item.name.isEmpty ? I18n.tr("照片", "Photo") : item.name)
                    .font(.caption2)
                    .lineLimit(1)
            }
        }
        .buttonStyle(.plain)
        .contextMenu {
            Button(I18n.tr("删除…", "Delete…"), role: .destructive, action: onDelete)
        }
        .task(id: item.id) {
            image = await AvatarImage.thumbnailAsync(url: item.image)
        }
    }
}

/// 方形裁剪 sheet：拖动定位（向右拖看更左的内容，同 Android）+ 缩放滑杆；确认/跳过/取消全部。
struct CropSheet: View {
    let image: AvatarLibrarySheet.CroppingImage
    let onConfirm: (AvatarLibrary.Square) -> Void
    let onSkip: () -> Void
    let onCancel: () -> Void

    @State private var zoom: Double = 1
    @State private var cx: Double = 0.5
    @State private var cy: Double = 0.5
    @State private var nsImage: NSImage?
    @State private var dragStart: (cx: Double, cy: Double) = (0.5, 0.5)
    @State private var displaySize: CGSize = CGSize(width: 1, height: 1)

    var body: some View {
        VStack(spacing: 12) {
            HStack {
                Text(image.pending.name).font(.headline).lineLimit(1)
                Spacer()
                Button(I18n.tr("跳过这张", "Skip"), action: onSkip)
                Button(I18n.tr("取消全部", "Cancel all"), role: .destructive, action: onCancel)
                Button(I18n.tr("确认导入", "Confirm"), action: confirm)
                    .buttonStyle(.borderedProminent)
                    .keyboardShortcut(.defaultAction)
            }
            .padding(12)
            Divider()
            if let nsImage {
                GeometryReader { geo in
                    ZStack {
                        Image(nsImage: nsImage)
                            .resizable()
                            .scaledToFit()
                        CropOverlay(zoom: zoom, cx: cx, cy: cy)
                    }
                    .frame(width: geo.size.width, height: geo.size.height)
                    .contentShape(Rectangle())
                    .background(
                        GeometryReader { g in
                            Color.clear.onAppear { displaySize = g.size }
                                .onChange(of: g.size) { _, new in displaySize = new }
                        }
                    )
                    .gesture(
                        DragGesture(minimumDistance: 2)
                            .onChanged { value in
                                // 除以显示尺寸（像素尺寸会让大图拖动迟钝）；方向与 Android 一致：
                                // 向右拖看到更左边的内容（框相对左移）。
                                let dx = -value.translation.width / max(displaySize.width, 1)
                                let dy = -value.translation.height / max(displaySize.height, 1)
                                cx = min(max(dragStart.cx + dx, 0), 1)
                                cy = min(max(dragStart.cy + dy, 0), 1)
                            }
                            .onEnded { _ in
                                // 锚点回写（下次拖动从当前框位置继续）
                                dragStart = (cx, cy)
                            }
                    )
                }
                .frame(maxWidth: 420, maxHeight: 340)
            } else {
                ProgressView().frame(maxWidth: .infinity, minHeight: 200)
            }
            HStack {
                Text(I18n.tr("缩放", "Zoom"))
                Slider(value: $zoom, in: 1...4)
                    .frame(maxWidth: 280)
            }
            .padding(.bottom, 12)
        }
        .frame(minWidth: 480, minHeight: 460)
        .task {
            // 按字节直接解码（不走 data URL，避免 mime 前缀不匹配）
            nsImage = await AvatarImage.thumbnailAsync(bytes: image.pending.bytes)
        }
    }

    private func confirm() {
        guard let square = AvatarLibrary.cropSquare(width: image.width, height: image.height, zoom: zoom, cx: cx, cy: cy) else {
            return
        }
        onConfirm(square)
    }
}

/// 裁剪框叠加层（边框；实际区域经 cropSquare 计算）。
struct CropOverlay: View {
    let zoom: Double
    let cx: Double
    let cy: Double

    var body: some View {
        GeometryReader { geo in
            let side = min(geo.size.width, geo.size.height) / CGFloat(zoom)
            let x = min(max(CGFloat(cx) * geo.size.width - side / 2, 0), geo.size.width - side)
            let y = min(max(CGFloat(cy) * geo.size.height - side / 2, 0), geo.size.height - side)
            ZStack {
                Color.black.opacity(0.25)
                    .reverseMask {
                        RoundedRectangle(cornerRadius: Metrics.radiusSM)
                            .frame(width: side, height: side)
                            .offset(x: x, y: y)
                    }
                RoundedRectangle(cornerRadius: Metrics.radiusSM)
                    .strokeBorder(Color.white, lineWidth: 2)
                    .frame(width: side, height: side)
                    .offset(x: x, y: y)
            }
        }
        .allowsHitTesting(false)
    }
}

extension View {
    /// 挖洞遮罩（裁剪框外变暗）。
    @ViewBuilder
    func reverseMask<Mask: View>(@ViewBuilder _ mask: () -> Mask) -> some View {
        self.mask {
            Rectangle()
                .overlay(alignment: .center) {
                    mask()
                        .blendMode(.destinationOut)
                }
                .compositingGroup()
        }
    }
}

/// 照片头像缩略图（无照片时显示形象色圆；后台解码）。
struct AvatarPhotoThumb: View {
    let photo: String?
    let color: String?
    var size: CGFloat = 28

    @State private var image: NSImage?

    var body: some View {
        Group {
            if let image {
                Image(nsImage: image)
                    .resizable()
                    .scaledToFill()
            } else {
                Circle().fill(BotPalette.displayColor(color))
            }
        }
        .frame(width: size, height: size)
        .clipShape(Circle())
        .task(id: photo) {
            image = await AvatarImage.thumbnailAsync(url: photo)
        }
    }
}
