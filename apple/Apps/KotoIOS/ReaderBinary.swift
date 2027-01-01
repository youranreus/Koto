import AVKit
import KotoCore
import KotoDesign
import PDFKit
import SwiftUI
import WebKit

@MainActor
struct ReaderBinary: View {
    let source: String
    let kind: KotoMediaKind
    let owner: ReaderMedia?
    var title = ""
    var playOnOpen = false
    var attachment: (() async throws -> AttachmentDownloadResult)?
    @State private var failure: String?
    @State private var retry = 0
    @State private var player: AVPlayer?
    @State private var asset: KotoMediaAsset?
    @State private var observation: NSKeyValueObservation?
    @State private var reader: KotoMediaReader?
    @State private var image: CGImage?

    var body: some View {
        Group {
            if let failure {
                VStack {
                    Text(failure).multilineTextAlignment(.center)
                    Button("重试") { retry += 1 }.frame(minWidth: 44, minHeight: 44)
                }
            } else if let image {
                ReaderPhotoScroll(image: image, title: title)
            } else if let reader, kind == .pdf {
                PageReader(reader: reader) { failure = "无法读取这一页，请重新打开文档" }
            } else if let player {
                if kind == .audio, let item = player.currentItem {
                    AudioPlayback(player: player, item: item)
                        .accessibilityElement(children: .contain)
                        .accessibilityLabel(title)
                        .id(ObjectIdentifier(player))
                } else {
                    Playback(player: player)
                        .accessibilityLabel(title)
                }
            } else {
                ProgressView("正在加载…")
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .task(id: retry) { await open() }
        .onDisappear { stop() }
    }

    private func stop() {
        observation?.invalidate()
        player?.pause()
        player?.replaceCurrentItem(with: nil)
        asset?.cancel()
        asset = nil
        player = nil
    }

    private func open() async {
        stop()
        reader = nil
        failure = nil
        do {
            let url = URL(string: source)
            let remote = ["https", "http"].contains(url?.scheme?.lowercased() ?? "")
            let bytes: KotoMediaReader
            if let attachment {
                switch try await attachment() {
                case .available(let data, _): bytes = try await KotoMediaReader.attachment(data)
                case .expired: failure = "附件已过期"; return
                case .notFound: failure = "未找到附件"; return
                }
            } else if kind == .image {
                let data: Data
                if remote, let url { data = try await KotoReaderNetwork.download(url) }
                else if let owner {
                    data = try await owner.imageData(source)
                } else { throw KotoSessionFileFailure.forbidden }
                guard let result = await scaledImage(data, maxPixel: 4096) else { throw KotoSessionFileFailure.damaged }
                image = result
                return
            } else if remote, let url {
                bytes = try await KotoReaderNetwork.media(url)
            } else if let owner {
                bytes = try await owner.reader(source)
            } else {
                failure = "无法确定文件所在的设备"
                return
            }
            try Task.checkCancellation()
            if kind == .pdf {
                reader = bytes
                return
            }
            let resource = try KotoMediaAsset(reader: bytes, fileExtension: url?.pathExtension.lowercased() ?? "")
            if kind == .video {
                let supported = try await hasDecodableVideo(resource.asset)
                try Task.checkCancellation()
                guard supported else {
                    resource.cancel()
                    failure = "这台设备无法解码此视频，请换用其他格式"
                    return
                }
            }
            let item = AVPlayerItem(asset: resource.asset)
            let next = AVPlayer(playerItem: item)
            asset = resource
            player = next
            observation = item.observe(\.status, options: [.initial, .new]) { item, _ in
                guard item.status == .failed else { return }
                Task { @MainActor in
                    guard player === next else { return }
                    failure = "无法播放，请检查连接和文件格式"
                    stop()
                }
            }
            if playOnOpen { next.play() }
        } catch {
            if !Task.isCancelled { failure = "无法打开文件，请检查连接和读取权限" }
        }
    }
}

private func hasDecodableVideo(_ asset: AVURLAsset) async throws -> Bool {
    for track in try await asset.loadTracks(withMediaType: .video) {
        if try await track.load(.isDecodable) { return true }
    }
    return false
}

private struct AudioPlayback: View {
    let player: AVPlayer
    let item: AVPlayerItem
    @State private var playing = false
    @State private var duration = 0.0
    @State private var position = 0.0
    @State private var dragging = false
    @State private var observer: Any?

    var body: some View {
        HStack {
            Button {
                if playing {
                    player.pause()
                } else {
                    if duration > 0, player.currentTime() >= item.duration {
                        player.seek(to: .zero)
                    }
                    player.play()
                }
            } label: {
                KotoIcon(playing ? .pause : .play, size: KotoDesignTokens.Icon.Size.xl)
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(playing ? "暂停" : "播放")
            Slider(value: $position, in: 0...(duration > 0 ? duration : 1)) { editing in
                dragging = editing
                if !editing {
                    player.seek(to: CMTime(seconds: position, preferredTimescale: 600))
                }
            }
            .disabled(duration <= 0)
            .accessibilityLabel("播放进度")
            .accessibilityValue(time(position))
            Text("\(time(position)) / \(duration > 0 ? time(duration) : "--:--")")
                .font(.caption.monospacedDigit())
                .foregroundStyle(.secondary)
                .lineLimit(1)
                .minimumScaleFactor(0.75)
        }
        .padding(.horizontal)
        .onReceive(player.publisher(for: \.timeControlStatus)) { playing = $0 != .paused }
        .onReceive(item.publisher(for: \.duration)) { value in
            duration = value.seconds.isFinite && value.seconds > 0 ? value.seconds : 0
        }
        .onAppear {
            guard observer == nil else { return }
            observer = player.addPeriodicTimeObserver(forInterval: CMTime(value: 1, timescale: 4), queue: .main) { time in
                MainActor.assumeIsolated {
                    guard !dragging, time.seconds.isFinite else { return }
                    position = min(duration, max(0, time.seconds))
                }
            }
        }
        .onDisappear {
            if let observer { player.removeTimeObserver(observer) }
            observer = nil
        }
    }

    private func time(_ seconds: Double) -> String {
        let total = Int(seconds)
        return String(format: "%d:%02d", total / 60, total % 60)
    }
}

private struct Playback: UIViewControllerRepresentable {
    let player: AVPlayer
    func makeUIViewController(context: Context) -> AVPlayerViewController {
        let view = AVPlayerViewController()
        view.player = player
        return view
    }
    func updateUIViewController(_ view: AVPlayerViewController, context: Context) {
        if view.player !== player { view.player = player }
    }
}

private struct PageReader: View {
    let reader: KotoMediaReader
    let failed: () -> Void
    @State private var page = 1
    @State private var count = 1
    @State private var document: PDFDocument?
    @State private var loading = true

    var body: some View {
        VStack {
            ZStack {
                if let document { PageView(document: document) }
                if loading { ProgressView("正在读取文档…") }
            }
            HStack {
                Button("上一页") { page -= 1 }.disabled(page == 1 || loading)
                Spacer()
                Text("\(page) / \(count)").monospacedDigit().accessibilityLabel("第 \(page) 页，共 \(count) 页")
                Spacer()
                Button("下一页") { page += 1 }.disabled(page >= count || loading)
            }
            .buttonStyle(.bordered)
            .controlSize(.large)
            .padding(.horizontal)
        }
        .task(id: page) {
            loading = true
            defer { loading = false }
            do {
                let result = try await reader.pdfPage(page)
                try Task.checkCancellation()
                guard let doc = PDFDocument(data: result.data) else { throw KotoSessionFileFailure.damaged }
                count = result.count
                document = doc
            } catch {
                if !Task.isCancelled { failed() }
            }
        }
    }
}

private struct PageView: UIViewRepresentable {
    let document: PDFDocument
    func makeUIView(context: Context) -> PDFView {
        let view = PDFView()
        view.displayMode = .singlePage
        view.autoScales = true
        return view
    }
    func updateUIView(_ view: PDFView, context: Context) {
        if view.document !== document { view.document = document; view.autoScales = true }
    }
}

@MainActor
class ReaderHosts<Content: View> {
    private var hosts: [String: UIHostingController<Content>] = [:]

    func update(_ key: String, frame: CGRect, hidden: Bool = false) -> Bool {
        guard let host = hosts[key] else { return false }
        host.view.frame = frame
        host.view.isHidden = hidden
        return true
    }

    func mount(_ key: String, content: Content, frame: CGRect, parent: UIViewController,
               in view: WKWebView, configure: (UIHostingController<Content>) -> Void = { _ in }) {
        guard hosts[key] == nil else { return }
        let host = UIHostingController(rootView: content)
        hosts[key] = host
        parent.addChild(host)
        configure(host)
        host.view.frame = frame
        view.scrollView.addSubview(host.view)
        host.didMove(toParent: parent)
    }

    func remove(_ key: String) {
        guard let host = hosts.removeValue(forKey: key) else { return }
        host.willMove(toParent: nil)
        host.view.removeFromSuperview()
        host.removeFromParent()
    }

    func clear() {
        for key in Array(hosts.keys) { remove(key) }
    }
}

@MainActor
final class ReaderPlayers: ReaderHosts<ReaderBinary> {
    private func parent(of view: UIView) -> UIViewController? {
        var responder: UIResponder? = view
        while let item = responder {
            if let controller = item as? UIViewController { return controller }
            responder = item.next
        }
        return nil
    }

    func place(_ request: [String: Any], row: ReaderRow, in view: WKWebView, owner: ReaderMedia?) {
        guard let key = request["id"] as? String,
              let x = request["x"] as? Double, let y = request["y"] as? Double,
              let width = request["width"] as? Double, let height = request["height"] as? Double,
              x.isFinite, y.isFinite, width > 0, width <= view.bounds.width + 1, height > 0, height < 4096,
              let source = request["src"] as? String, !source.isEmpty, source.utf8.count <= 12288,
              let kind = KotoMediaKind(source: source), kind == .audio || kind == .video,
              ([row.text] + row.items.map(\.text)).compactMap({ $0 }).contains(where: {
                  $0.contains(source) || $0.contains(source.removingPercentEncoding ?? source)
              }) else { return }
        let frame = CGRect(x: x, y: y, width: width, height: height)
        if update(key, frame: frame) { return }
        guard let parent = parent(of: view) else { return }
        let item = ReaderBinary(source: source, kind: kind, owner: owner,
                                title: request["alt"] as? String ?? "", playOnOpen: true)
        mount(key, content: item, frame: frame, parent: parent, in: view) { host in
            if row.mode == .assistant {
                host.view.backgroundColor = .clear
                host.view.layer.cornerRadius = KotoDesignTokens.Radius.bubble
                host.view.clipsToBounds = true
            }
        }
    }

    func present(_ source: String, kind: KotoMediaKind, in view: WKWebView, owner: ReaderMedia?) {
        guard let parent = parent(of: view), parent.presentedViewController == nil else { return }
        let sheet = UIHostingController(rootView: MediaSheet(source: source, kind: kind, owner: owner))
        sheet.modalPresentationStyle = .fullScreen
        parent.present(sheet, animated: true)
    }
}

private struct MediaSheet: View {
    @Environment(\.dismiss) private var dismiss
    let source: String
    let kind: KotoMediaKind
    let owner: ReaderMedia?

    var body: some View {
        let title = URL(string: source)?.lastPathComponent ?? "文件预览"
        NavigationStack {
            ReaderBinary(source: source, kind: kind, owner: owner, title: title)
                .navigationTitle(title)
                .navigationBarTitleDisplayMode(.inline)
                .toolbar { ToolbarItem(placement: .confirmationAction) { Button("关闭") { dismiss() } } }
        }
    }
}
