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
        public let mime: String
        let source: KotoAttachmentSource
        public fileprivate(set) var metadata: KotoAttachmentMetadata?

        var expiration: Date? {
            guard let metadata, metadata.status == .available else { return nil }
            return (try? Date(metadata.expiresAt, strategy: .iso8601.time(includingFractionalSeconds: true)))
                ?? (try? Date(metadata.expiresAt, strategy: .iso8601))
        }

        var ready: Bool { expiration.map { $0 > Date() } ?? false }
    }

    private struct Manifest: Codable {
        var target: Target?
        var text = ""
        var mode = KotoRuntimeMode.approvalRequired
        var model: String?
        var thinking: String?
        var contextWindow: String?
        var fastMode: Bool?
        var files: [File] = []
        var action: String?
        var queued: Date?
        var pairing: [String]?
        var lastMachine: String?
        var choices: [String: Target] = [:]
        var retries: [String: [File]] = [:]
        var retryText: [String: String] = [:]
    }

    private let directory: URL
    private var state: Manifest { didSet { save() } }
    public private(set) var saveFailed = false
    public private(set) var rejection: String?
    private var photoImports = Set<UUID>()
    private var targetRevision = 0
    private var recovering = false
    public var importingPhoto: Bool { !photoImports.isEmpty }

    public func beginPhotoImport() -> UUID? {
        guard target != nil, pendingID == nil else { return nil }
        let id = UUID()
        photoImports.insert(id)
        return id
    }

    public func endPhotoImport(_ id: UUID) -> Bool {
        photoImports.remove(id) != nil
    }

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
            guard state.action == nil, !importingPhoto else { return }
            var next = state
            if next.target?.machine != newValue?.machine {
                targetRevision += 1
                for i in next.files.indices { next.files[i].metadata = nil }
                next.mode = .approvalRequired
            }
            if next.target?.harness != newValue?.harness || next.target?.machine != newValue?.machine {
                next.model = nil
                next.thinking = nil
                next.contextWindow = nil
                next.fastMode = nil
            }
            next.target = newValue
            state = next
        }
    }
    public var text: String {
        get { state.text }
        set {
            guard state.action == nil else { return }
            let removed = DraftAttachmentToken.ids(in: state.text).subtracting(DraftAttachmentToken.ids(in: newValue))
            var next = state
            next.text = newValue
            if !removed.isEmpty {
                erase(files.filter { removed.contains($0.id) })
                next.files.removeAll { removed.contains($0.id) }
            }
            state = next
        }
    }
    public var mode: KotoRuntimeMode {
        get { state.mode }
        set { if state.action == nil { state.mode = newValue } }
    }
    public var model: String? {
        get { state.model }
        set {
            guard state.action == nil, state.model != newValue else { return }
            var next = state
            next.model = newValue
            next.contextWindow = nil
            next.fastMode = nil
            state = next
        }
    }
    public var contextWindow: String? {
        get { state.contextWindow }
        set { if state.action == nil { state.contextWindow = newValue } }
    }
    public var fastMode: Bool {
        get { state.fastMode == true }
        set { if state.action == nil { state.fastMode = newValue } }
    }
    public var thinking: String? {
        get { state.thinking }
        set { if state.action == nil { state.thinking = newValue } }
    }
    public var files: [File] { state.files }
    public var hasContent: Bool { importingPhoto || !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !files.isEmpty }
    public var prompt: String {
        if text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && !files.isEmpty { return "请查看附件。" }
        var receipts: [UUID: String] = [:]
        for file in files { receipts[file.id] = file.metadata?.attachmentId }
        return DraftAttachmentToken.resolved(text, receipts: receipts)
    }
    public var lastMachine: String? { state.lastMachine }

    public func add(_ data: Data, filename: String, mime: String, source: KotoAttachmentSource) throws {
        guard state.action == nil else { return }
        let file = File(id: UUID(), filename: filename, mime: mime, source: source)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        try data.write(to: directory.appendingPathComponent(file.id.uuidString), options: .atomic)
        state.files.append(file)
    }

    public func importFile(_ url: URL, mime: String) async throws {
        if !(await importFiles([.init(url: url, mime: mime)])).isEmpty {
            throw CocoaError(.fileReadUnknown)
        }
    }

    public func previewURL(_ file: File) -> URL? {
        guard file.mime.hasPrefix("image/"), files.contains(where: { $0.id == file.id }) else { return nil }
        return directory.appendingPathComponent(file.id.uuidString)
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
        photoImports.removeAll()
        let old = files
        state = Manifest(lastMachine: state.lastMachine, choices: state.choices,
                         retries: state.retries, retryText: state.retryText)
        erase(old)
    }
}

extension NewCodingDraft {
    public var nextExpiration: Date? { files.compactMap(\.expiration).min() }

    public func upload(using store: KotoStore) async throws {
        guard let machine = target?.machine, (state.action == nil || waitingForConnection) else { return }
        let revision = targetRevision
        let pending = files.filter { !$0.ready }
        for index in files.indices where files[index].metadata != nil && !files[index].ready {
            state.files[index].metadata = nil
        }
        var failure: (any Error)?
        await withTaskGroup(of: (UUID, Swift.Result<KotoAttachmentMetadata, any Error>).self) { group in
            var remaining = pending.makeIterator()
            var inFlight = 0
            while !Task.isCancelled, targetRevision == revision, target?.machine == machine, (state.action == nil || waitingForConnection) {
                while inFlight < 3, let file = remaining.next() {
                    guard files.contains(where: { $0.id == file.id }) else { continue }
                    let path = directory.appendingPathComponent(file.id.uuidString)
                    group.addTask {
                        do {
                            let receipt = try await store.uploadAttachment(
                                file: path, filename: file.filename, mimeType: file.mime,
                                source: file.source, target: .codingSession(machineId: machine)
                            )
                            return (file.id, .success(receipt))
                        } catch { return (file.id, .failure(error)) }
                    }
                    inFlight += 1
                }
                guard let (id, result) = await group.next() else { return }
                inFlight -= 1
                guard !Task.isCancelled, targetRevision == revision, target?.machine == machine, (state.action == nil || waitingForConnection),
                      let index = files.firstIndex(where: { $0.id == id }) else { continue }
                // Completion order must not change the order chosen in the composer.
                switch result {
                case .success(let metadata): state.files[index].metadata = metadata
                case .failure(let error): failure = failure ?? error
                }
            }
            group.cancelAll()
        }
        try Task.checkCancellation()
        if let failure, targetRevision == revision { throw failure }
    }
}

extension NewCodingDraft {
    public enum Result: Equatable {
        case pending, rejected, deleted, accepted(String), retry(String)
    }

    public var pendingID: String? { state.action }

    public static func allowedModes(for target: Target, using store: KotoStore) -> [KotoRuntimeMode] {
        guard let agent = store.harnessEntry(for: target.harness, machineId: target.machine),
              agent.enabled, agent.status == .ready else { return [] }
        let ceiling = KotoStrategyPolicy.effectiveMaxRuntimeMode(
            machineMax: store.machinesById[target.machine]?.maxRuntimeMode,
            projectMax: store.projectsById[target.project]?.maxRuntimeMode
        )
        return KotoStrategyPolicy.allowedRuntimeModes(
            for: target.harness,
            capabilities: agent.capabilities,
            ceiling: ceiling
        )
    }

    public func notice(using store: KotoStore) -> String? {
        guard let target else { return "点按标题选择设备和项目" }
        if importingPhoto { return "正在导入附件…" }
        if saveFailed { return "无法保存草稿，请检查手机存储空间" }
        if canWait(store) { return "离线时可先发送，恢复连接后将自动新建会话" }
        if !store.isHubConnected { return "连接已断开" }
        guard let machine = store.machinesById[target.machine] else { return "设备已失效，点按标题重新选择" }
        if machine.status != .online { return "设备离线，点按标题可更换设备" }
        if store.isMachinePanicLocked(target.machine) { return "紧急停止已生效，暂时无法发送" }
        if store.projectsById[target.project]?.machineId != target.machine { return "项目已失效，点按标题重新选择" }
        guard let agent = store.harnessEntry(for: target.harness, machineId: target.machine),
              agent.enabled, agent.status == .ready else { return "智能体不可用，点按标题重新选择" }
        if !store.isProjectWritable(target.project) { return "项目暂时不可写" }
        let allowed = Self.allowedModes(for: target, using: store)
        if allowed.isEmpty {
            let minMode = KotoStrategyPolicy.minimumSupportedRuntimeMode(
                for: target.harness,
                capabilities: agent.capabilities
            ) ?? .auto
            let minLabel = KotoStrategyPolicy.displayName(for: minMode)
            return "当前设备或项目的权限上限低于\(minLabel)，无法使用 \(agent.displayName)"
        }
        if !allowed.contains(mode) { return "请重新选择执行权限" }
        if let id = model, !agent.models.isEmpty, !agent.models.contains(where: { $0.id == id }) {
            return "请重新选择模型"
        }
        if let depth = thinking {
            let selected = agent.models.first { $0.id == model }
            if selected?.supportedThinkingLevels.contains(where: { $0.value == depth }) != true {
                return "请重新选择思考深度"
            }
        }
        return nil
    }

    public var waitingForConnection: Bool { state.queued != nil }

    public func requiresConfirmation(at now: Date) -> Bool {
        guard let queued = state.queued else { return false }
        return !(0...600).contains(now.timeIntervalSince(queued))
    }

    public func confirmWaiting() {
        if waitingForConnection { state.queued = .now }
    }

    private func pairing(_ store: KotoStore) -> [String]? {
        store.hubCredential.map { [$0.hubUrl, $0.hubId, $0.deviceId, $0.enrolledAt] }
    }

    func checkPairing(using store: KotoStore) {
        if let owner = state.pairing, owner != pairing(store) { reset() }
    }

    private func canWait(_ store: KotoStore) -> Bool {
        guard let target, pairing(store) != nil, !store.isGlobalPanicActive,
              !store.isMachinePanicLocked(target.machine),
              store.projectsById[target.project]?.machineId == target.machine,
              let machine = store.machinesById[target.machine] else { return false }
        return !store.isHubConnected || machine.status == .offline
    }

    public func canSend(using store: KotoStore) -> Bool {
        guard pendingID == nil, hasContent, !saveFailed, !importingPhoto else { return false }
        return canWait(store) || (notice(using: store) == nil && files.allSatisfy(\.ready))
    }

    public func send(using store: KotoStore, clientActionId: String? = nil) async -> Result {
        guard pendingID == nil else { return .pending }
        rejection = nil
        guard canSend(using: store), let target else { return .rejected }
        let id = clientActionId ?? UUID().uuidString
        var next = state
        next.action = id
        next.pairing = pairing(store)
        next.queued = canWait(store) ? .now : nil
        state = next
        guard !saveFailed else {
            returnPendingToDraft()
            return .rejected
        }
        guard !waitingForConnection else { return .pending }
        return await create(id, target: target, using: store)
    }

    private func create(_ id: String, target: Target, using store: KotoStore) async -> Result {
        let params = KotoSessionCreateParams(
            projectId: target.project, harnessId: target.harness, runtimeMode: mode,
            model: model, contextWindow: state.contextWindow, fastMode: state.fastMode, thinkingLevel: thinking, prompt: prompt,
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
            if wire.details?["deleted"] == .bool(true) {
                return finishDeletion(accepted: wire.details?["firstTurnAccepted"] == .bool(true))
            }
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
            case .notFound: rejection = "项目或智能体已失效，请重新选择"
            case .forbidden, .unauthorized: rejection = "没有执行权限，请检查设备和项目设置"
            case .invalidRequest: rejection = "请检查模型、思考深度和执行权限"
            case .rateLimited: rejection = "发送过于频繁，请稍后重试"
            case .conflict: rejection = "未能新建会话，请检查项目后重试"
            default: return .pending
            }
            state.action = nil
            return .rejected
        }
    }

    /// A directory entry alone is not proof that the first message was accepted.
    /// Only read the durable receipt on reconnect, never queue another write.
    public func confirm(using store: KotoStore) async -> Result {
        guard state.pairing == nil || state.pairing == pairing(store) else { return .pending }
        guard waitingForConnection else { return await confirm(using: store, knownSession: nil) }
        guard !recovering, let id = pendingID, let target,
              !requiresConfirmation(at: .now), !store.isSyncingDirectory,
              store.isHubConnected, store.machinesById[target.machine]?.status == .online,
              !store.isMachinePanicLocked(target.machine), !store.isGlobalPanicActive,
              store.projectsById[target.project]?.machineId == target.machine else { return .pending }
        recovering = true
        defer { recovering = false }
        do {
            _ = try await store.fetchHarnessCatalog(machineId: target.machine)
            guard pendingID == id, state.pairing == pairing(store), !Task.isCancelled else { return .pending }
            if let reason = notice(using: store) {
                guard store.isMachineWritable(target.machine) else { return .pending }
                returnPendingToDraft()
                rejection = reason
                return .rejected
            }
            try await upload(using: store)
            guard pendingID == id, !Task.isCancelled, state.pairing == pairing(store),
                  !store.isSyncingDirectory, !store.isGlobalPanicActive,
                  !requiresConfirmation(at: .now), notice(using: store) == nil,
                  files.allSatisfy(\.ready) else { return .pending }
            let waiting = state
            state.queued = nil
            guard !saveFailed else { state = waiting; return .pending }
            return await create(id, target: target, using: store)
        } catch { return .pending }
    }

    private func confirm(using store: KotoStore, knownSession: String?) async -> Result {
        guard let id = pendingID, let target, store.isMachineWritable(target.machine) else { return .pending }
        do {
            let receipt: KotoSessionCreationGetResult = try await store.sendRoutedMachineRequest(
                targetMachineId: target.machine, method: "session.creation.get", params: KotoSessionCreationGetParams(clientActionId: id)
            )
            guard pendingID == id, receipt.pending != true else { return .pending }
            rejection = nil
            if receipt.deleted == true {
                return finishDeletion(accepted: receipt.firstTurnAccepted == true)
            }
            guard let session = receipt.session else {
                guard knownSession == nil, receipt.created == false else { return .pending }
                state.action = nil
                return .rejected
            }
            guard knownSession == nil || session.sessionId == knownSession,
                  session.machineId == target.machine, session.projectId == target.project,
                  let accepted = receipt.firstTurnAccepted else { return .pending }
            return finish(session, accepted: accepted, store: store)
        } catch {
            if pendingID == id, case KotoCoreError.wire(let wire) = error,
               [.invalidRequest, .notFound, .forbidden, .protocolIncompatible].contains(wire.code) {
                rejection = "暂时无法确认发送结果，请检查设备和服务端版本及访问权限。为避免重复发送，已保留本次请求。"
            }
            return .pending
        }
    }

    private func finishDeletion(accepted: Bool) -> Result {
        let old = files
        state = Manifest(lastMachine: state.lastMachine, choices: state.choices,
                         retries: state.retries, retryText: state.retryText)
        erase(old)
        rejection = accepted ? "消息已发送，会话已在设备上删除" : "会话已在设备上删除，未重新发送消息"
        return .deleted
    }

    private func finish(_ session: KotoCodingSession, accepted: Bool, store: KotoStore) -> Result {
        store.applyCreationReceipt(session, action: accepted ? pendingID : nil,
                                   prompt: prompt, attachments: files.compactMap(\.metadata))
        return transfer(to: session.sessionId, accepted: accepted, store: store)
    }

    private func transfer(to id: String, accepted: Bool, store: KotoStore) -> Result {
        let previous = state
        let resolvedPrompt = prompt
        let uploadedAttachments = previous.files.compactMap(\.metadata)
        let failedActionId = previous.action ?? UUID().uuidString
        var next = Manifest(lastMachine: state.lastMachine, choices: state.choices,
                            retries: state.retries, retryText: state.retryText)
        if accepted, let target {
            next.lastMachine = target.machine
            next.choices[target.machine] = target
        } else {
            next.retries[id] = previous.files
            next.retryText[id] = previous.text
        }
        state = next
        if accepted {
            erase(previous.files)
        } else {
            // Do not auto-refill the composer; keep the failed message inline as a `.failed` bubble
            // with concise Chinese error and preserved attachments for explicit 重试 / 退回编辑 (ADR 0027).
            store.recordFailedUserMessage(
                sessionId: id,
                text: resolvedPrompt,
                attachments: uploadedAttachments,
                clientActionId: failedActionId,
                error: KotoError(
                    code: .internalError,
                    message: "会话已创建，但消息未发送，请重试或退回编辑",
                    retryable: true
                )
            )
        }
        return accepted ? .accepted(id) : .retry(id)
    }

    public func retryText(for id: String) -> String? { state.retryText[id] }
    public func retryFiles(for id: String) -> [File] { state.retries[id] ?? [] }

    public func retryPrompt(for id: String) -> String? {
        guard let rawText = state.retryText[id] else { return nil }
        let savedFiles = state.retries[id] ?? []
        if rawText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && !savedFiles.isEmpty {
            return "请查看附件。"
        }
        var receipts: [UUID: String] = [:]
        for file in savedFiles { receipts[file.id] = file.metadata?.attachmentId }
        return DraftAttachmentToken.resolved(rawText, receipts: receipts)
    }

    public func restoringAttachments(for id: String, into current: [KotoAttachmentMetadata]) -> [KotoAttachmentMetadata] {
        let existing = Set(current.map(\.attachmentId))
        let recovered = retryFiles(for: id).compactMap(\.metadata)
        return recovered.filter { !existing.contains($0.attachmentId) } + current
    }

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
                file: directory.appendingPathComponent(file.id.uuidString), filename: file.filename, mimeType: file.mime,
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

    public func clearRejection() {
        rejection = nil
    }

    public func returnPendingToDraft() {
        rejection = nil
        if state.action != nil {
            targetRevision += 1
            var next = state
            next.queued = nil
            next.action = nil
            state = next
        }
    }

    public func reset() {
        targetRevision += 1
        photoImports.removeAll()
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

extension KotoStore {
    func applyCreationReceipt(_ session: KotoCodingSession, action: String?, prompt: String,
                              attachments: [KotoAttachmentMetadata]) {
        let id = session.sessionId
        let newer = sessionsById[id].map {
            $0.sessionSeq > session.sessionSeq || $0.updatedAt > session.updatedAt
        } ?? false
        if !newer {
            sessionsById[id] = session
            try? cache?.upsertSession(session)
        }
        // Bridge the gap before the first snapshot, using the same identity as
        // the authoritative user event without advancing the replay cursor.
        if let action {
            var detail = sessionDetailsById[id] ?? SessionDetailState(sessionId: id)
            let entryID = KotoStore.actionEntryId(action)
            if !detail.transcript.contains(where: { $0.id == entryID }) {
                detail.transcript.insert(TranscriptEntry(
                    id: entryID, seq: nil, turnId: nil, timestamp: session.createdAt,
                    kind: .userMessage(text: prompt, attachments: attachments,
                                       clientActionId: action, deliveryState: .pending)
                ), at: 0)
                sessionDetailsById[id] = detail
            }
        }
    }
}

public struct KotoAttachmentImport {
    public let id = UUID()
    public var token: DraftAttachmentToken { DraftAttachmentToken(id: id, filename: filename) }
    public let filename: String
    public let mime: String
    public let source: KotoAttachmentSource?
    public let copy: @MainActor (URL) async throws -> Void

    public init(url: URL, mime: String) {
        self.init(filename: url.lastPathComponent, mime: mime) { file in
            try await Task.detached(priority: .utility) {
                let scoped = url.startAccessingSecurityScopedResource()
                defer { if scoped { url.stopAccessingSecurityScopedResource() } }
                guard try url.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile == true else {
                    throw CocoaError(.fileReadUnknown)
                }
                try FileManager.default.copyItem(at: url, to: file)
            }.value
        }
    }

    public init(filename: String, mime: String, source: KotoAttachmentSource? = nil, copy: @escaping @MainActor (URL) async throws -> Void) {
        self.filename = filename
        self.mime = mime
        self.source = source
        self.copy = copy
    }
}

extension NewCodingDraft {
    /// Publish one manifest so adding a batch doesn't restart earlier uploads per file.
    public func importFiles(_ items: [KotoAttachmentImport], token: UUID? = nil, inline: Bool = false) async -> [String] {
        guard let token = token ?? beginPhotoImport(), photoImports.contains(token) else { return [] }
        defer { _ = endPhotoImport(token) }
        var staged: [File] = []
        var failed: [String] = []
        for item in items {
            guard photoImports.contains(token), !Task.isCancelled else { break }
            let file = File(id: item.id, filename: item.filename, mime: item.mime, source: item.source ?? .upload)
            let destination = directory.appendingPathComponent(file.id.uuidString)
            do {
                try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
                try await item.copy(destination)
                guard try destination.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0 > 0 else {
                    throw CocoaError(.fileReadUnknown)
                }
                staged.append(file)
            } catch {
                erase([file])
                failed.append(item.filename)
            }
        }
        guard photoImports.contains(token), !Task.isCancelled else {
            erase(staged)
            return []
        }
        if inline {
            let retained = DraftAttachmentToken.ids(in: text)
            erase(staged.filter { !retained.contains($0.id) })
            staged.removeAll { !retained.contains($0.id) }
            let saved = Set(staged.map(\.id))
            for item in items where !saved.contains(item.id) {
                text = text.replacingOccurrences(of: item.token.markdown, with: "")
            }
        }
        state.files.append(contentsOf: staged)
        return failed
    }
}
