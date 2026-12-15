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
                return "已退出（退出码 \(exitCode)）"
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

/// Owns one SwiftTerm view for the lifetime of a terminal, across both docks.
@MainActor
@Observable
final class KotoTerminalSessionController: NSObject, TerminalViewDelegate {
    let id: UUID
    let sessionId: String
    let machineId: String
    let initialDirectory: String?
    var name: String { didSet { saveIfLive() } }
    var atBottom: Bool { didSet { saveIfLive() } }
    private var hasInstance: Bool
    private let recovery = KotoTerminalRecovery()
    @ObservationIgnored private var reconnectTask: Task<Void, Never>?
    private var retryDelay = 1

    private var record: KotoTerminalRecord {
        KotoTerminalRecord(id: id, machineID: machineId, sessionID: sessionId, name: name,
                           cwd: initialDirectory, atBottom: atBottom)
    }

    private func saveIfLive() {
        if hasInstance && !disposed { recovery.save(record) }
    }

    private func forgetInstance() {
        hasInstance = false
        recovery.remove(id)
    }

    private var disposed = false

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

    init(sessionId: String, machineId: String, name: String, cwd: String?, atBottom: Bool, restoring: UUID? = nil) {
        self.id = restoring ?? UUID()
        self.hasInstance = restoring != nil
        self.machineId = machineId
        self.name = name
        self.initialDirectory = cwd
        self.atBottom = atBottom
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
        guard !disposed, status == .idle else { return }
        await startPty(store: store)
    }

    func dispose(store: KotoStore) {
        disposed = true
        reconnectTask?.cancel()
        if hasInstance {
            var pending = record
            pending.pendingClose = true
            recovery.save(pending)
        }
        startID = nil
        Task { await close(store: store, clearError: true) }
    }

    func restart(store: KotoStore) async {
        guard !disposed, status.canRestart else { return }
        activeStore = store
        reconnectTask?.cancel()
        if !hasInstance {
            await close(store: store, clearError: true)
        }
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

        if hasInstance {
            do {
                let target: String
                if let closingPtyId {
                    target = closingPtyId
                } else {
                    target = try await store.attachPty(record).ptyId
                }
                _ = try await store.closePty(KotoPtyCloseParams(ptyId: target), machineId: machineId)
                await store.closePtyStream(ptyId: target, machineId: machineId)
                forgetInstance()
            } catch KotoCoreError.wire(let failure) where failure.code == .notFound || failure.code == .forbidden {
                forgetInstance()
            } catch {
                // A pending close is retried when this device becomes available.
            }
        }
        status = .idle
        if clearError {
            errorMessage = nil
        }
    }

    private func reconnectLater() {
        guard !disposed, hasInstance else { return }
        status = .disconnected(nil)
        errorMessage = "连接已断开，正在尝试恢复终端"
        reconnectTask?.cancel()
        let delay = retryDelay
        retryDelay = min(15, delay * 2)
        reconnectTask = Task { [weak self] in
            do { try await Task.sleep(for: .seconds(delay)) } catch { return }
            guard let self, let store = self.activeStore, !self.disposed,
                  case .disconnected = self.status else { return }
            await self.startPty(store: store)
        }
    }

    private func startPty(store: KotoStore) async {
        guard !disposed, store.isSessionWritable(sessionId) else {
            status = .disconnected("设备离线")
            errorMessage = "设备离线，终端暂不可用"
            reconnectLater()
            return
        }

        let restoring = hasInstance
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
            let spawned: KotoPtySpawnResult
            if restoring {
                spawned = try await store.attachPty(record)
            } else {
                hasInstance = true
                saveIfLive()
                spawned = try await store.spawnPty(
                    KotoPtySpawnParams(
                        instanceId: id.uuidString,
                        sessionId: sessionId,
                        cwd: initialDirectory,
                        cols: cols,
                        rows: rows,
                        term: "xterm-256color"
                    ), machineId: machineId
                )
            }
            guard startID == request else {
                _ = try? await store.closePty(KotoPtyCloseParams(ptyId: spawned.ptyId), machineId: machineId)
                return
            }
            self.ptyId = spawned.ptyId
            self.cwd = spawned.cwd
            self.shell = spawned.shell
            self.status = .running
            retryDelay = 1
            lastSentCols = spawned.cols
            lastSentRows = spawned.rows

            let stream = try await store.subscribePty(ptyId: spawned.ptyId, machineId: machineId)
            guard startID == request else {
                await store.closePtyStream(ptyId: spawned.ptyId, machineId: machineId)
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
                        KotoPtyResizeParams(ptyId: targetPtyId, cols: targetCols, rows: targetRows), machineId: self.machineId
                    )
                }
            }

            if !restoring { focus() }
        } catch {
            guard startID == request else { return }
            self.ptyId = nil
            let message: String
            switch error {
            case KotoCoreError.wire(let failure) where failure.code == .forbidden:
                message = restoring ? "此终端的访问权限已失效" : "没有权限在此目录打开终端"
            case KotoCoreError.wire(let failure) where failure.code == .notFound:
                message = restoring ? "原终端已失效，可重新启动" : "找不到工作目录或会话"
            case KotoCoreError.wire(let failure) where !failure.retryable:
                message = "无法连接终端，请检查设备设置"
            default:
                reconnectLater()
                return
            }
            forgetInstance()
            status = .failed(message)
            errorMessage = message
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
            forgetInstance()
            ptyId = nil
            status = .exited(exitCode: payload.exitCode, signal: payload.signal)
            if payload.reason == .slowConsumer {
                errorMessage = "终端输出过快，已断开此终端"
            }
        case .closed(let error):
            ptyId = nil
            if error?.code == .slowConsumer {
                forgetInstance()
                status = .exited(exitCode: nil, signal: nil)
                errorMessage = "终端输出过快，已断开此终端"
            } else {
                reconnectLater()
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
                KotoPtyResizeParams(ptyId: ptyId, cols: clampedCols, rows: clampedRows), machineId: self.machineId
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
            try? await store.sendPtyInput(ptyId: ptyId, data: bytes, machineId: self.machineId)
        }
    }

    nonisolated func scrolled(source: TerminalView, position: Double) {}

    nonisolated func requestOpenLink(source: TerminalView, link: String, params: [String: String]) {
        guard let url = URL(string: link) else { return }
        Task { @MainActor [weak self] in
            guard let self, let store = self.activeStore, !self.disposed,
                  KotoTerminalLink.canOpen(url, isLocal: store.isLocalMachine(self.machineId)) else { return }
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
