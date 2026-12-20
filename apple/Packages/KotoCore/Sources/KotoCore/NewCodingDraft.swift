import Foundation
import KotoProtocol
import Observation

/// A single, device-local composer. File contents are kept outside the manifest
/// so typing never rewrites a potentially large attachment.
@MainActor @Observable
public final class NewCodingDraft {
    public struct Target: Codable, Equatable, Sendable {
        public var machine: String
        public var project: String
        public var harness: KotoHarnessId
        public init(machine: String, project: String, harness: KotoHarnessId) {
            self.machine = machine
            self.project = project
            self.harness = harness
        }
    }

    public struct File: Codable, Identifiable, Sendable {
        public let id: UUID
        public let filename: String
        let mime: String
        let source: KotoAttachmentSource
        public fileprivate(set) var metadata: KotoAttachmentMetadata?
    }

    private struct Manifest: Codable {
        var target: Target?
        var text = ""
        var mode = KotoRuntimeMode.approvalRequired
        var model: String?
        var thinking: String?
        var files: [File] = []
        var action: String?
        var lastMachine: String?
        var choices: [String: Target] = [:]
        var retries: [String: [File]] = [:]
        var retryText: [String: String] = [:]
    }

    private let directory: URL
    private var state: Manifest { didSet { save() } }
    public private(set) var saveFailed = false
    public private(set) var rejection: String?

    public init(directory: URL = URL.applicationSupportDirectory.appendingPathComponent("NewCodingDraft")) {
        self.directory = directory
        let url = directory.appendingPathComponent("draft.json")
        if let data = try? Data(contentsOf: url), let saved = try? JSONDecoder().decode(Manifest.self, from: data) {
            state = saved
        } else {
            state = Manifest()
        }
    }

    private func save() {
        do {
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
            try JSONEncoder().encode(state).write(to: directory.appendingPathComponent("draft.json"), options: .atomic)
            saveFailed = false
        } catch { saveFailed = true }
    }

    public var target: Target? {
        get { state.target }
        set {
            guard state.action == nil else { return }
            var next = state
            if next.target?.machine != newValue?.machine {
                for i in next.files.indices { next.files[i].metadata = nil }
                next.mode = .approvalRequired
            }
            if next.target?.harness != newValue?.harness || next.target?.machine != newValue?.machine {
                next.model = nil
                next.thinking = nil
            }
            next.target = newValue
            state = next
        }
    }
    public var text: String {
        get { state.text }
        set { if state.action == nil { state.text = newValue } }
    }
    public var mode: KotoRuntimeMode {
        get { state.mode }
        set { if state.action == nil { state.mode = newValue } }
    }
    public var model: String? {
        get { state.model }
        set { if state.action == nil { state.model = newValue } }
    }
    public var thinking: String? {
        get { state.thinking }
        set { if state.action == nil { state.thinking = newValue } }
    }
    public var files: [File] { state.files }
    public var hasContent: Bool { !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !files.isEmpty }
    public var prompt: String { text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && !files.isEmpty ? "请查看附件。" : text }
    public var lastMachine: String? { state.lastMachine }

    public func add(_ data: Data, filename: String, mime: String, source: KotoAttachmentSource) throws {
        guard state.action == nil else { return }
        let file = File(id: UUID(), filename: filename, mime: mime, source: source)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        try data.write(to: directory.appendingPathComponent(file.id.uuidString), options: .atomic)
        state.files.append(file)
    }

    public func bytes(_ file: File) throws -> Data {
        try Data(contentsOf: directory.appendingPathComponent(file.id.uuidString))
    }

    private func erase(_ files: [File]) {
        for file in files { try? FileManager.default.removeItem(at: directory.appendingPathComponent(file.id.uuidString)) }
    }

    public func remove(_ file: File) {
        guard state.action == nil else { return }
        state.files.removeAll { $0.id == file.id }
        erase([file])
    }

    public func discard() {
        guard state.action == nil else { return }
        let old = files
        state = Manifest(lastMachine: state.lastMachine, choices: state.choices,
                         retries: state.retries, retryText: state.retryText)
        erase(old)
    }
}

extension NewCodingDraft {
    public func upload(using store: KotoStore) async throws {
        guard let machine = target?.machine, state.action == nil else { return }
        for file in files {
            if let metadata = file.metadata, metadata.status == .available,
               let expiry = try? Date(metadata.expiresAt, strategy: .iso8601.time(includingFractionalSeconds: true)),
               expiry > Date() { continue }
            if let index = files.firstIndex(where: { $0.id == file.id }), files[index].metadata != nil {
                state.files[index].metadata = nil
            }
            try Task.checkCancellation()
            guard target?.machine == machine else { return }
            let metadata = try await store.uploadAttachment(
                data: bytes(file), filename: file.filename, mimeType: file.mime,
                source: file.source, target: .codingSession(machineId: machine)
            )
            try Task.checkCancellation()
            guard target?.machine == machine, state.action == nil,
                  let index = files.firstIndex(where: { $0.id == file.id }) else { continue }
            state.files[index].metadata = metadata
        }
    }
}

extension NewCodingDraft {
    public enum Result: Equatable {
        case pending, rejected, accepted(String), retry(String)
    }

    public var pendingID: String? { state.action }

    public func canSend(using store: KotoStore) -> Bool {
        guard let target, state.action == nil, !saveFailed, hasContent,
              store.isHubConnected, store.machinesById[target.machine]?.status == .online,
              store.projectsById[target.project]?.machineId == target.machine,
              store.isProjectWritable(target.project), !store.isMachinePanicLocked(target.machine),
              let entry = store.harnessEntry(for: target.harness, machineId: target.machine),
              entry.enabled, entry.status == .ready,
              files.allSatisfy({ $0.metadata?.status == .available }) else { return false }
        if let model {
            let selected = entry.models.first { $0.id == model }
            if !entry.models.isEmpty && selected == nil { return false }
            if let thinking, selected?.supportedThinkingLevels.contains(where: { $0.value == thinking }) != true {
                return false
            }
        }
        return true
    }

    public func send(using store: KotoStore) async -> Result {
        guard pendingID == nil else { return .pending }
        rejection = nil
        guard canSend(using: store), let target else { return .rejected }
        let id = UUID().uuidString
        state.action = id
        guard !saveFailed else {
            state.action = nil
            return .rejected
        }
        let params = KotoSessionCreateParams(
            projectId: target.project, harnessId: target.harness, runtimeMode: mode,
            model: model, thinkingLevel: thinking, prompt: prompt,
            attachmentIds: files.isEmpty ? nil : files.compactMap { $0.metadata?.attachmentId }
        )
        do {
            let result: KotoSessionCreateResult = try await store.sendRoutedMachineRequest(
                targetMachineId: target.machine, method: "session.create", params: params, clientActionId: id
            )
            guard pendingID == id, result.session.machineId == target.machine,
                  result.session.projectId == target.project,
                  result.turn?.sessionId == result.session.sessionId,
                  result.turn?.clientActionId == id else { return .pending }
            return finish(result.session, accepted: true, store: store)
        } catch {
            guard pendingID == id, case KotoCoreError.wire(let wire) = error else { return .pending }
            if case .string(let sessionID) = wire.details?["sessionId"] {
                guard wire.details?["firstTurnAccepted"] == .bool(false) else { return .pending }
                if store.sessionsById[sessionID] == nil {
                    // The error may race the directory event. Obtain the row so
                    // the detail can immediately open on its owning machine.
                    let outcome = await confirm(using: store, knownSession: sessionID)
                    if outcome != .pending { return outcome }
                    guard pendingID == id else { return .pending }
                }
                return transfer(to: sessionID, accepted: false, store: store)
            }
            switch wire.code {
            case .notFound, .invalidRequest, .forbidden, .unauthorized, .conflict, .rateLimited:
                switch wire.code {
                case .notFound: rejection = "项目或智能体已失效，请重新选择"
                case .forbidden, .unauthorized: rejection = "没有执行权限，请检查设备和项目设置"
                case .invalidRequest: rejection = "请检查模型、思考深度和执行权限"
                case .rateLimited: rejection = "发送过于频繁，请稍后重试"
                default: rejection = "未能新建会话，请检查项目后重试"
                }
                state.action = nil
                return .rejected
            default: return .pending
            }
        }
    }

    private struct Receipt: Decodable, Sendable {
        let session: KotoCodingSession?
        let firstTurnAccepted: Bool?
        let pending: Bool?
        let created: Bool?
    }

    /// A directory entry alone is not proof that the first message was accepted.
    /// Only read the durable receipt on reconnect, never queue another write.
    public func confirm(using store: KotoStore) async -> Result {
        await confirm(using: store, knownSession: nil)
    }

    private func confirm(using store: KotoStore, knownSession: String?) async -> Result {
        guard let id = pendingID, let target, store.isMachineWritable(target.machine) else { return .pending }
        do {
            let receipt: Receipt = try await store.sendRoutedMachineRequest(
                targetMachineId: target.machine, method: "session.creation.get", params: ["clientActionId": id]
            )
            guard pendingID == id, receipt.pending != true else { return .pending }
            guard let session = receipt.session else {
                guard knownSession == nil, receipt.created == false else { return .pending }
                state.action = nil
                return .rejected
            }
            guard knownSession == nil || session.sessionId == knownSession,
                  session.machineId == target.machine, session.projectId == target.project,
                  let accepted = receipt.firstTurnAccepted else { return .pending }
            return finish(session, accepted: accepted, store: store)
        } catch { return .pending }
    }

    private func finish(_ session: KotoCodingSession, accepted: Bool, store: KotoStore) -> Result {
        let id = session.sessionId
        let newer = store.sessionsById[id].map {
            $0.sessionSeq > session.sessionSeq || $0.updatedAt > session.updatedAt
        } ?? false
        if !newer {
            store.sessionsById[id] = session
            try? store.cache?.upsertSession(session)
        }
        // Bridge the gap before the first snapshot, using the same identity as
        // the authoritative user event without advancing the replay cursor.
        if accepted, let action = pendingID {
            var detail = store.sessionDetailsById[id] ?? SessionDetailState(sessionId: id)
            let entryID = KotoStore.actionEntryId(action)
            if !detail.transcript.contains(where: { $0.id == entryID }) {
                detail.transcript.insert(TranscriptEntry(
                    id: entryID, seq: nil, turnId: nil, timestamp: session.createdAt,
                    kind: .userMessage(text: prompt, attachments: files.compactMap(\.metadata),
                                       clientActionId: action, deliveryState: .pending)
                ), at: 0)
                store.sessionDetailsById[id] = detail
            }
        }
        return transfer(to: session.sessionId, accepted: accepted, store: store)
    }

    private func transfer(to id: String, accepted: Bool, store: KotoStore) -> Result {
        let previous = state
        var next = Manifest(lastMachine: state.lastMachine, choices: state.choices,
                            retries: state.retries, retryText: state.retryText)
        if accepted, let target {
            next.lastMachine = target.machine
            next.choices[target.machine] = target
        } else {
            next.retries[id] = files
            next.retryText[id] = text
            store.setComposerDraft(text, for: id)
        }
        state = next
        if accepted { erase(previous.files) }
        return accepted ? .accepted(id) : .retry(id)
    }

    public func retryText(for id: String) -> String? { state.retryText[id] }
    public func retryFiles(for id: String) -> [File] { state.retries[id] ?? [] }
    public func updateRetryText(_ text: String, for id: String) {
        if state.retryText[id] != nil { state.retryText[id] = text }
    }

    public func removeRetryAttachment(_ attachmentID: String, for id: String) {
        guard let file = retryFiles(for: id).first(where: { $0.metadata?.attachmentId == attachmentID }) else { return }
        state.retries[id]?.removeAll { $0.id == file.id }
        erase([file])
    }

    /// A missing or expired remote blob can itself be the cause of the
    /// rejection. Refresh those references from local bytes on explicit retry.
    public func retryAttachments(for id: String, selected: [KotoAttachmentMetadata], using store: KotoStore)
        async throws -> [KotoAttachmentMetadata] {
        let originals = retryFiles(for: id)
        guard !originals.isEmpty else { return selected }
        guard let machine = store.sessionsById[id]?.machineId, store.isSessionWritable(id),
              !store.isMachinePanicLocked(machine) else { throw KotoCoreError.readOnlyDisconnected }
        var result = selected
        for (index, item) in selected.enumerated() {
            guard let file = originals.first(where: { $0.metadata?.attachmentId == item.attachmentId }) else { continue }
            result[index] = try await store.uploadAttachment(
                data: bytes(file), filename: file.filename, mimeType: file.mime,
                source: file.source, target: .codingSession(machineId: machine)
            )
        }
        return result
    }

    public func clearRetry(for id: String) {
        let removed = state.retries.removeValue(forKey: id) ?? []
        state.retryText.removeValue(forKey: id)
        erase(removed)
    }

    public func reset() {
        state = Manifest()
        try? FileManager.default.removeItem(at: directory)
    }
}

extension NewCodingDraft {
    /// A remembered preference may fall back to the sole available option.
    /// A draft is already addressed, so an invalid recipient must be reselected.
    public func suggestion(for machine: String, projects: [String], agents: [KotoHarnessId])
        -> (project: String?, harness: KotoHarnessId?) {
        let original = target?.machine == machine ? target : nil
        let choice = original ?? state.choices[machine]
        return (
            projects.first { $0 == choice?.project } ?? (original == nil && projects.count == 1 ? projects.first : nil),
            agents.first { $0 == choice?.harness } ?? (original == nil && agents.count == 1 ? agents.first : nil)
        )
    }
}
