import AppKit
import Foundation
import KotoCore
import KotoDesign
import KotoProtocol
import Observation
import SwiftTerm

enum KotoTerminalStatus: Equatable, Sendable {
    case idle
    case starting
    case running
    case exited(exitCode: Int?, signal: String?)
    case disconnected(String?)
    case failed(String)

    var label: String {
        switch self {
        case .idle:
            return "未启动"
        case .starting:
            return "启动中…"
        case .running:
            return "运行中"
        case .exited(let exitCode, let signal):
            if let signal {
                return "已退出 (\(signal))"
            }
            if let exitCode {
                return "已退出 (code \(exitCode))"
            }
            return "已退出"
        case .disconnected:
            return "已断开"
        case .failed:
            return "启动失败"
        }
    }

    var canRestart: Bool {
        switch self {
        case .idle, .exited, .disconnected, .failed:
            return true
        case .starting, .running:
            return false
        }
    }
}

/// Per-Coding-Session isolated SwiftTerm controller backed by `koto-machine` local loopback `pty:<ptyId>`.
@MainActor
@Observable
final class KotoTerminalSessionController: NSObject, TerminalViewDelegate {
    let sessionId: String

    @ObservationIgnored let terminalView: TerminalView
    @ObservationIgnored private weak var activeStore: KotoStore?
    @ObservationIgnored private var streamTask: Task<Void, Never>?
    @ObservationIgnored private var lastSentCols: Int = 80
    @ObservationIgnored private var lastSentRows: Int = 24
    @ObservationIgnored private var latestMeasuredCols: Int?
    @ObservationIgnored private var latestMeasuredRows: Int?

    private var startID: UUID?
    private(set) var ptyId: String?
    private(set) var cwd: String?
    private(set) var shell: String?
    private(set) var terminalTitle: String?
    private(set) var status: KotoTerminalStatus = .idle
    private(set) var errorMessage: String?

    init(sessionId: String) {
        self.sessionId = sessionId
        self.terminalView = TerminalView(frame: NSRect(x: 0, y: 0, width: 720, height: 240))
        super.init()
        configureTerminalView()
    }

    private func configureTerminalView() {
        terminalView.terminalDelegate = self
        terminalView.font = NSFont.monospacedSystemFont(ofSize: 12.5, weight: .regular)
        terminalView.nativeBackgroundColor = NSColor(KotoDesignTokens.Colors.surfaceElevated)
        terminalView.nativeForegroundColor = NSColor(KotoDesignTokens.Colors.textPrimary)
        terminalView.caretColor = NSColor(KotoDesignTokens.accentColor)
        terminalView.optionAsMetaKey = true
    }

    func focus() {
        terminalView.window?.makeFirstResponder(terminalView)
    }

    func clearScreen() {
        terminalView.feed(text: "\u{001B}[2J\u{001B}[H")
    }

    func ensureStarted(store: KotoStore) async {
        activeStore = store
        guard status == .idle else { return }
        await startPty(store: store)
    }

    func restart(store: KotoStore) async {
        activeStore = store
        await close(store: store, clearError: true)
        terminalView.feed(text: "\r\n")
        await startPty(store: store)
    }

    func close(store: KotoStore, clearError: Bool = false) async {
        activeStore = store
        startID = nil
        let closingPtyId = ptyId
        ptyId = nil
        streamTask?.cancel()
        streamTask = nil

        if let closingPtyId {
            _ = try? await store.closePty(KotoPtyCloseParams(ptyId: closingPtyId))
            await store.closePtyStream(ptyId: closingPtyId)
        }
        status = .idle
        if clearError {
            errorMessage = nil
        }
    }

    private func startPty(store: KotoStore) async {
        guard !store.isLocalMachineReadOnly else {
            status = .disconnected("本机后台服务离线")
            errorMessage = "本机后台服务离线，终端暂不可用"
            return
        }

        let request = UUID()
        startID = request
        status = .starting
        errorMessage = nil

        let currentTerminal = terminalView.getTerminal()
        let rawCols = latestMeasuredCols ?? (currentTerminal.cols > 1 ? currentTerminal.cols : 80)
        let rawRows = latestMeasuredRows ?? (currentTerminal.rows > 0 ? currentTerminal.rows : 24)
        let cols = max(2, min(1000, rawCols))
        let rows = max(1, min(500, rawRows))
        lastSentCols = cols
        lastSentRows = rows

        do {
            let spawned = try await store.spawnPty(
                KotoPtySpawnParams(
                    sessionId: sessionId,
                    cols: cols,
                    rows: rows,
                    term: "xterm-256color"
                )
            )
            guard startID == request else {
                _ = try? await store.closePty(KotoPtyCloseParams(ptyId: spawned.ptyId))
                return
            }
            self.ptyId = spawned.ptyId
            self.cwd = spawned.cwd
            self.shell = spawned.shell
            self.status = .running

            let stream = try await store.subscribePty(ptyId: spawned.ptyId)
            guard startID == request else {
                await store.closePtyStream(ptyId: spawned.ptyId)
                return
            }
            streamTask?.cancel()
            streamTask = Task { [weak self] in
                for await event in stream {
                    guard let self else { break }
                    self.handleStreamEvent(event, expectedPtyId: spawned.ptyId)
                }
            }

            let terminalAfterSpawn = terminalView.getTerminal()
            let targetCols = max(
                2,
                min(1000, latestMeasuredCols ?? (terminalAfterSpawn.cols > 1 ? terminalAfterSpawn.cols : cols))
            )
            let targetRows = max(
                1,
                min(500, latestMeasuredRows ?? (terminalAfterSpawn.rows > 0 ? terminalAfterSpawn.rows : rows))
            )
            if targetCols != lastSentCols || targetRows != lastSentRows {
                lastSentCols = targetCols
                lastSentRows = targetRows
                let targetPtyId = spawned.ptyId
                Task { @MainActor [weak self] in
                    guard let self, self.ptyId == targetPtyId, self.status == .running else { return }
                    _ = try? await store.resizePty(
                        KotoPtyResizeParams(ptyId: targetPtyId, cols: targetCols, rows: targetRows)
                    )
                }
            }

            focus()
        } catch {
            guard startID == request else { return }
            status = .failed(error.localizedDescription)
            errorMessage = error.localizedDescription
        }
    }

    private func handleStreamEvent(_ event: PtyStreamEvent, expectedPtyId: String) {
        guard ptyId == expectedPtyId else { return }
        switch event {
        case .data(let data):
            if !data.isEmpty {
                terminalView.feed(byteArray: ArraySlice<UInt8>(data))
            }
        case .exited(let payload):
            ptyId = nil
            status = .exited(exitCode: payload.exitCode, signal: payload.signal)
            if payload.reason == .slowConsumer {
                errorMessage = "终端输出速率超出背压水位，已自动断开单路终端流"
            }
        case .closed(let error):
            ptyId = nil
            if case .exited = status {
                return
            }
            if let error {
                status = .disconnected(error.message)
                errorMessage = error.message
            } else {
                status = .exited(exitCode: nil, signal: nil)
            }
        }
    }

    // MARK: - SwiftTerm.TerminalViewDelegate

    nonisolated func sizeChanged(source: TerminalView, newCols: Int, newRows: Int) {
        let clampedCols = max(2, min(1000, newCols))
        let clampedRows = max(1, min(500, newRows))
        Task { @MainActor [weak self] in
            guard let self else { return }
            self.latestMeasuredCols = clampedCols
            self.latestMeasuredRows = clampedRows

            guard let ptyId = self.ptyId,
                  let store = self.activeStore,
                  self.status == .running else {
                return
            }
            guard clampedCols != self.lastSentCols || clampedRows != self.lastSentRows else {
                return
            }
            self.lastSentCols = clampedCols
            self.lastSentRows = clampedRows
            _ = try? await store.resizePty(
                KotoPtyResizeParams(ptyId: ptyId, cols: clampedCols, rows: clampedRows)
            )
        }
    }

    nonisolated func setTerminalTitle(source: TerminalView, title: String) {
        Task { @MainActor [weak self] in
            let trimmed = title.trimmingCharacters(in: .whitespacesAndNewlines)
            self?.terminalTitle = trimmed.isEmpty ? nil : trimmed
        }
    }

    nonisolated func hostCurrentDirectoryUpdate(source: TerminalView, directory: String?) {
        Task { @MainActor [weak self] in
            if let directory, !directory.isEmpty {
                self?.cwd = directory
            }
        }
    }

    nonisolated func send(source: TerminalView, data: ArraySlice<UInt8>) {
        let bytes = Data(data)
        Task { @MainActor [weak self] in
            guard let self,
                  let ptyId = self.ptyId,
                  let store = self.activeStore,
                  self.status == .running else {
                return
            }
            try? await store.sendPtyInput(ptyId: ptyId, data: bytes)
        }
    }

    nonisolated func scrolled(source: TerminalView, position: Double) {}

    nonisolated func requestOpenLink(source: TerminalView, link: String, params: [String: String]) {
        guard let url = URL(string: link) else { return }
        Task { @MainActor in
            NSWorkspace.shared.open(url)
        }
    }

    nonisolated func clipboardCopy(source: TerminalView, content: Data) {
        guard let string = String(data: content, encoding: .utf8) else { return }
        Task { @MainActor in
            let pasteboard = NSPasteboard.general
            pasteboard.clearContents()
            pasteboard.setString(string, forType: .string)
        }
    }

    nonisolated func rangeChanged(source: TerminalView, startY: Int, endY: Int) {}
}
