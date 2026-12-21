import Foundation
import KotoProtocol

public enum TranscriptDeliveryState: Codable, Sendable, Equatable {
    case pending
    case confirmed(seq: Int)
    case failed(KotoError)
}

public enum TranscriptEntryKind: Codable, Sendable, Equatable {
    case userMessage(
        text: String,
        attachments: [KotoAttachmentMetadata] = [],
        clientActionId: String?,
        deliveryState: TranscriptDeliveryState
    )
    case assistantMessage(text: String)
    case thinking(text: String)
    case toolCall(KotoToolCallSummary)
    case runtimeRequest(KotoRuntimeRequest)
    case turnStatus(status: KotoTurnStatus, stopReason: String?, errorMessage: String?)
    case strategyUpdated(
        runtimeMode: KotoRuntimeMode,
        interactionMode: KotoInteractionMode,
        model: String? = nil,
        thinkingLevel: String? = nil
    )
    case handoffReceived(KotoHandoffBrief)
    case harnessLifecycle(event: KotoSessionEventType, harnessId: KotoHarnessId, reason: String?)
}

public struct TranscriptEntry: Codable, Sendable, Equatable, Identifiable {
    public let id: String
    public var afterSeq: Int?
    public var firstChunk: Int?
    public var seq: Int?
    public var turnId: String?
    public var timestamp: String
    public var kind: TranscriptEntryKind

    public init(
        id: String,
        seq: Int?,
        turnId: String?,
        timestamp: String,
        kind: TranscriptEntryKind
    ) {
        self.id = id
        self.seq = seq
        self.turnId = turnId
        self.timestamp = timestamp
        self.kind = kind
    }
}

public struct ActiveTurnDraft: Codable, Sendable, Equatable {
    public let sessionId: String
    public let turnId: String
    public var text: String
    public var thinking: String
    public var toolCalls: [KotoToolCallSummary]
    public var messages: [KotoTimelineMessage]?

    mutating func apply(_ update: KotoTurnStreamDeltaPayload, kind: String) {
        guard let id = update.itemId else {
            if kind == "text" { text += update.delta } else { thinking += update.delta }
            return
        }
        var items = messages ?? []
        let index = items.firstIndex { $0.itemId == id && $0.kind == kind }
        let old = index.map { items[$0] }
        guard hasChunkGap != true, let anchor = update.afterSeq, let first = update.firstChunk,
              (old?.firstChunk ?? update.chunkIndex) == first, (old?.afterSeq ?? anchor) == anchor,
              (old?.text.utf16.count ?? 0) == update.offsetUTF16 else {
            hasChunkGap = true
            return
        }
        let next = KotoTimelineMessage(itemId: id, kind: kind, afterSeq: anchor, firstChunk: first,
            text: update.replace == true ? update.delta : (old?.text ?? "") + update.delta)
        if let index { items[index] = next } else { items.append(next) }
        messages = items
        let full = items.filter { $0.kind == kind }.map(\.text).joined()
        if kind == "text" { text = full } else { thinking = full }
    }

    public var lastChunkIndex: Int
    // Older cached drafts have no gap marker. Only a known gap permits
    // replacement by a full snapshot with the same chunk index.
    var hasChunkGap: Bool?
    public var updatedAt: String?

    public init(
        sessionId: String,
        turnId: String,
        text: String = "",
        thinking: String = "",
        toolCalls: [KotoToolCallSummary] = [],
        lastChunkIndex: Int = -1,
        updatedAt: String? = nil
    ) {
        self.sessionId = sessionId
        self.turnId = turnId
        self.text = text
        self.thinking = thinking
        self.toolCalls = toolCalls
        self.lastChunkIndex = lastChunkIndex
        self.updatedAt = updatedAt
    }

    public init(from snapshot: KotoTurnDraftSnapshotPayload) {
        self.sessionId = snapshot.sessionId
        self.turnId = snapshot.turnId
        self.messages = snapshot.messages
        self.text = snapshot.text
        self.thinking = snapshot.thinking
        self.toolCalls = snapshot.toolCalls
        self.lastChunkIndex = snapshot.chunkIndex
        self.updatedAt = snapshot.updatedAt
    }
}

public struct SessionDetailState: Codable, Sendable, Equatable {
    public let sessionId: String
    public var epochId: String?
    public var lastSessionSeq: Int
    public var isStale: Bool
    public var isSubscribed: Bool
    public var activeTurn: KotoSessionTurn?
    public var queuedTurns: [KotoSessionTurn]
    public var pendingRuntimeRequests: [KotoRuntimeRequest]
    public var events: [KotoEventFrame]
    public var transcript: [TranscriptEntry]
    public var activeDraft: ActiveTurnDraft?
    // The assistant reply can precede turn completion by several frames.
    var finalizedReplyTurnId: String?
    public var latestPlan: KotoSessionPlanUpdatedPayload?
    public var latestDiff: KotoSessionDiffUpdatedPayload?
    public var latestTelemetry: KotoSessionTelemetryUpdatedPayload?
    public var handoffBrief: KotoHandoffBrief?

    public init(
        sessionId: String,
        epochId: String? = nil,
        lastSessionSeq: Int = 0,
        isStale: Bool = false,
        isSubscribed: Bool = false,
        activeTurn: KotoSessionTurn? = nil,
        queuedTurns: [KotoSessionTurn] = [],
        pendingRuntimeRequests: [KotoRuntimeRequest] = [],
        events: [KotoEventFrame] = [],
        transcript: [TranscriptEntry] = [],
        activeDraft: ActiveTurnDraft? = nil,
        latestPlan: KotoSessionPlanUpdatedPayload? = nil,
        latestDiff: KotoSessionDiffUpdatedPayload? = nil,
        latestTelemetry: KotoSessionTelemetryUpdatedPayload? = nil,
        handoffBrief: KotoHandoffBrief? = nil
    ) {
        self.sessionId = sessionId
        self.epochId = epochId
        self.lastSessionSeq = lastSessionSeq
        self.isStale = isStale
        self.isSubscribed = isSubscribed
        self.activeTurn = activeTurn
        self.queuedTurns = queuedTurns
        self.pendingRuntimeRequests = pendingRuntimeRequests
        self.events = events
        self.transcript = transcript
        self.activeDraft = activeDraft
        self.latestPlan = latestPlan
        self.latestDiff = latestDiff
        self.latestTelemetry = latestTelemetry
        self.handoffBrief = handoffBrief
    }
}

public struct RepoProjectGroup: Sendable, Equatable, Identifiable {
    public var id: String { repoIdentity }
    public let repoIdentity: String
    public let projects: [KotoProject]
    public let machineIds: [String]

    public init(
        repoIdentity: String,
        projects: [KotoProject],
        machineIds: [String]
    ) {
        self.repoIdentity = repoIdentity
        self.projects = projects
        self.machineIds = machineIds
    }
}

public enum MindTranscriptEntryKind: Codable, Sendable, Equatable {
    case userMessage(
        text: String,
        references: [KotoMindContextReferenceInput] = [],
        resolvedReferences: [KotoMindResolvedReference] = [],
        clientActionId: String? = nil,
        deliveryState: TranscriptDeliveryState = .confirmed(seq: 0)
    )
    case assistantMessage(
        text: String,
        reasoning: String? = nil,
        status: KotoMindTurnStatus? = nil
    )
    case systemMessage(text: String)
    case toolMessage(
        toolName: String,
        toolCallId: String? = nil,
        text: String
    )
}

public struct MindTranscriptEntry: Codable, Sendable, Equatable, Identifiable {
    public let id: String
    public var messageId: String?
    public var turnId: String?
    public var timestamp: String
    public var kind: MindTranscriptEntryKind

    public init(
        id: String,
        messageId: String? = nil,
        turnId: String? = nil,
        timestamp: String,
        kind: MindTranscriptEntryKind
    ) {
        self.id = id
        self.messageId = messageId
        self.turnId = turnId
        self.timestamp = timestamp
        self.kind = kind
    }

    public init(from message: KotoMindMessage) {
        self.id = "msg:\(message.messageId)"
        self.messageId = message.messageId
        self.turnId = message.turnId
        self.timestamp = message.createdAt
        switch message.role {
        case .user:
            let inlineUris = KotoURIParser.extractInlineContextReferenceURIs(from: message.text)
            let refs = inlineUris.map { KotoMindContextReferenceInput(uri: $0) }
            self.kind = .userMessage(
                text: message.text,
                references: refs,
                resolvedReferences: [],
                clientActionId: nil,
                deliveryState: .confirmed(seq: 0)
            )
        case .assistant:
            self.kind = .assistantMessage(
                text: message.text,
                reasoning: message.reasoning,
                status: message.status
            )
        case .system:
            self.kind = .systemMessage(text: message.text)
        case .tool:
            self.kind = .toolMessage(
                toolName: message.toolName ?? "tool",
                toolCallId: message.toolCallId,
                text: message.text
            )
        case .unknown:
            self.kind = .assistantMessage(
                text: message.text,
                reasoning: message.reasoning,
                status: message.status
            )
        }
    }
}

public struct MindActiveTurnDraft: Codable, Sendable, Equatable {
    public var messages: [KotoTimelineMessage]?

    public var timeline: [KotoMindMessage]?

    mutating func restore(_ rows: [KotoMindMessage]) {
        timeline = rows
        turnId = rows.first?.turnId ?? turnId
        text = rows.filter { $0.role == .assistant }.map(\.text).joined()
    }

    mutating func append(_ payload: KotoMindMessageDeltaPayload) {
        if let rows = payload.timeline {
            restore(rows)
            return
        }
        var items = messages ?? []
        let id = String(payload.segment ?? 0)
        let index = items.firstIndex { $0.itemId == id }
        let old = index.map { items[$0] }
        let previous = old?.text ?? ""
        guard payload.offset == nil || payload.offset == previous.utf16.count else { return }
        let item = KotoTimelineMessage(itemId: id, kind: "text", afterSeq: old?.afterSeq ?? toolProgress.count,
            firstChunk: old?.firstChunk ?? items.count, text: previous + payload.delta)
        if let index { items[index] = item } else { items.append(item) }
        messages = items
        text = items.map(\.text).joined()
    }

    public let sessionId: String
    public var turnId: String?
    public var text: String
    public var reasoning: String
    public var toolProgress: [KotoMindToolProgressPayload]
    public var statusMessage: String?
    public var updatedAt: String?

    public init(
        sessionId: String,
        turnId: String? = nil,
        text: String = "",
        reasoning: String = "",
        toolProgress: [KotoMindToolProgressPayload] = [],
        statusMessage: String? = nil,
        updatedAt: String? = nil
    ) {
        self.sessionId = sessionId
        self.turnId = turnId
        self.text = text
        self.reasoning = reasoning
        self.toolProgress = toolProgress
        self.statusMessage = statusMessage
        self.updatedAt = updatedAt
    }
}

public struct MindSessionDetailState: Codable, Sendable, Equatable {
    public let sessionId: String
    public var messages: [KotoMindMessage]
    public var transcript: [MindTranscriptEntry]
    public var pinnedFocus: [KotoMindPinnedFocusItem]
    public var unknownTurn: KotoMindUnknownTurn?
    public var activeDraft: MindActiveTurnDraft?
    public var isSubscribed: Bool
    public var isStale: Bool
    public var lastSyncedAt: String?

    public init(
        sessionId: String,
        messages: [KotoMindMessage] = [],
        transcript: [MindTranscriptEntry] = [],
        pinnedFocus: [KotoMindPinnedFocusItem] = [],
        unknownTurn: KotoMindUnknownTurn? = nil,
        activeDraft: MindActiveTurnDraft? = nil,
        isSubscribed: Bool = false,
        isStale: Bool = false,
        lastSyncedAt: String? = nil
    ) {
        self.sessionId = sessionId
        self.messages = messages
        self.transcript = transcript
        self.pinnedFocus = pinnedFocus
        self.unknownTurn = unknownTurn
        self.activeDraft = activeDraft
        self.isSubscribed = isSubscribed
        self.isStale = isStale
        self.lastSyncedAt = lastSyncedAt
    }
}

public struct CachedHydrationState: Sendable, Equatable {
    public let epochId: String?
    public let lastMachineSeq: Int
    public let machine: KotoMachineState?
    public let projects: [KotoProject]
    public let sessions: [KotoCodingSession]
    public let worktrees: [KotoManagedWorktree]
    public let harnessCatalog: KotoHarnessCatalogSnapshot?
    public let sessionDetails: [String: SessionDetailState]
    public let composerDrafts: [String: String]
    public let hubEpochId: String?
    public let lastHubSeq: Int
    public let hubState: KotoHubState?
    public let machines: [KotoMachineState]
    public let harnessCatalogsByMachineId: [String: KotoHarnessCatalogSnapshot]
    public let mindSessions: [KotoMindSession]
    public let mindSessionDetails: [String: MindSessionDetailState]
    public let mindSettings: KotoMindSettings?
    public let mindSidecar: KotoMindSidecarHealth?
    public let kanbanBoard: KotoKanbanBoardSnapshot?
    public let dispatchProposals: [KotoDispatchProposal]

    public init(
        epochId: String? = nil,
        lastMachineSeq: Int = 0,
        machine: KotoMachineState? = nil,
        projects: [KotoProject] = [],
        sessions: [KotoCodingSession] = [],
        worktrees: [KotoManagedWorktree] = [],
        harnessCatalog: KotoHarnessCatalogSnapshot? = nil,
        sessionDetails: [String: SessionDetailState] = [:],
        composerDrafts: [String: String] = [:],
        hubEpochId: String? = nil,
        lastHubSeq: Int = 0,
        hubState: KotoHubState? = nil,
        machines: [KotoMachineState] = [],
        harnessCatalogsByMachineId: [String: KotoHarnessCatalogSnapshot] = [:],
        mindSessions: [KotoMindSession] = [],
        mindSessionDetails: [String: MindSessionDetailState] = [:],
        mindSettings: KotoMindSettings? = nil,
        mindSidecar: KotoMindSidecarHealth? = nil,
        kanbanBoard: KotoKanbanBoardSnapshot? = nil,
        dispatchProposals: [KotoDispatchProposal] = []
    ) {
        self.epochId = epochId
        self.lastMachineSeq = lastMachineSeq
        self.machine = machine
        self.projects = projects
        self.sessions = sessions
        self.worktrees = worktrees
        self.harnessCatalog = harnessCatalog
        self.sessionDetails = sessionDetails
        self.composerDrafts = composerDrafts
        self.hubEpochId = hubEpochId
        self.lastHubSeq = lastHubSeq
        self.hubState = hubState
        self.machines = machines
        self.harnessCatalogsByMachineId = harnessCatalogsByMachineId
        self.mindSessions = mindSessions
        self.mindSessionDetails = mindSessionDetails
        self.mindSettings = mindSettings
        self.mindSidecar = mindSidecar
        self.kanbanBoard = kanbanBoard
        self.dispatchProposals = dispatchProposals
    }
}

public struct WorktreeDirtyConflict: Sendable, Equatable {
    public let worktreeId: String
    public let path: String
    public let branch: String
    public let changedFilesCount: Int
    public let dirtySummary: String

    public init(
        worktreeId: String,
        path: String,
        branch: String,
        changedFilesCount: Int,
        dirtySummary: String
    ) {
        self.worktreeId = worktreeId
        self.path = path
        self.branch = branch
        self.changedFilesCount = changedFilesCount
        self.dirtySummary = dirtySummary
    }

    public static func extract(from error: Error) -> WorktreeDirtyConflict? {
        guard let coreError = error as? KotoCoreError,
              case .wire(let kotoError) = coreError,
              kotoError.code == .conflict,
              let details = kotoError.details,
              case .string("worktree_dirty") = details["reason"] else {
            return nil
        }

        func stringField(_ key: String) -> String {
            if case .string(let value) = details[key] {
                return value
            }
            return ""
        }

        let count: Int
        if case .int(let value) = details["changedFilesCount"] {
            count = value
        } else {
            count = 1
        }

        return WorktreeDirtyConflict(
            worktreeId: stringField("worktreeId"),
            path: stringField("path"),
            branch: stringField("branch"),
            changedFilesCount: count,
            dirtySummary: stringField("dirtySummary")
        )
    }
}

public enum TransientNotice: Sendable, Equatable, Identifiable {
    case alreadyResolvedOnAnotherDevice(requestId: String)
    case dispatchProposalExpired(proposalId: String)
    case dispatchProposalCancelled(proposalId: String)
    case resyncedDirectory(reason: KotoResyncReason)
    case protocolIncompatible(KotoError)
    case resyncedHubDirectory(reason: KotoResyncReason)
    case hubProtocolIncompatible(KotoError)
    case hubUnauthorized(KotoError)

    public var id: String {
        switch self {
        case .alreadyResolvedOnAnotherDevice(let requestId):
            return "already_resolved:\(requestId)"
        case .dispatchProposalExpired(let proposalId):
            return "dispatch_proposal_expired:\(proposalId)"
        case .dispatchProposalCancelled(let proposalId):
            return "dispatch_proposal_cancelled:\(proposalId)"
        case .resyncedDirectory(let reason):
            return "resynced_directory:\(reason)"
        case .protocolIncompatible(let error):
            return "protocol_incompatible:\(error.code):\(error.message)"
        case .resyncedHubDirectory(let reason):
            return "resynced_hub_directory:\(reason)"
        case .hubProtocolIncompatible(let error):
            return "hub_protocol_incompatible:\(error.code):\(error.message)"
        case .hubUnauthorized(let error):
            return "hub_unauthorized:\(error.code):\(error.message)"
        }
    }

    public var message: String {
        switch self {
        case .alreadyResolvedOnAnotherDevice:
            return "已在另一台设备处理"
        case .dispatchProposalExpired:
            return "该派发请求已过期"
        case .dispatchProposalCancelled:
            return "该派发请求已作废"
        case .resyncedDirectory(let reason):
            return "已从快照重新同步本机目录（\(reason)）"
        case .protocolIncompatible(let error):
            return error.message
        case .resyncedHubDirectory(let reason):
            return "已从快照重新同步 Hub 与远程设备目录（\(reason)）"
        case .hubProtocolIncompatible(let error):
            return error.message
        case .hubUnauthorized(let error):
            return error.message
        }
    }
}

/// Ranked target Project recommendation for cross-Machine / cross-Harness Handoff UI.
public struct HandoffTargetProjectRecommendation: Sendable, Equatable, Identifiable {
    public let project: KotoProject
    public let machine: KotoMachineState?
    public let isSameRepoIdentity: Bool
    public let isCrossMachine: Bool
    public let isTargetOnline: Bool

    public var id: String { project.projectId }

    public init(
        project: KotoProject,
        machine: KotoMachineState?,
        isSameRepoIdentity: Bool,
        isCrossMachine: Bool,
        isTargetOnline: Bool
    ) {
        self.project = project
        self.machine = machine
        self.isSameRepoIdentity = isSameRepoIdentity
        self.isCrossMachine = isCrossMachine
        self.isTargetOnline = isTargetOnline
    }

    public var sortRank: Int {
        guard isTargetOnline else { return 4 }
        if isSameRepoIdentity && isCrossMachine { return 0 }
        if isSameRepoIdentity { return 1 }
        if isCrossMachine { return 2 }
        return 3
    }
}

extension SessionDetailState {
    public var orderedTranscript: [TranscriptEntry] {
        guard let draft = activeDraft, let messages = draft.messages else { return transcript }
        var items = transcript
        let ids = Set(items.map(\.id))
        for tool in draft.toolCalls {
            let id = "tool:\(draft.turnId):\(tool.toolCallId)"
            guard !ids.contains(id) else { continue }
            var entry = TranscriptEntry(id: id, seq: nil, turnId: draft.turnId,
                timestamp: draft.updatedAt ?? "", kind: .toolCall(tool))
            entry.afterSeq = tool.position
            items.append(entry)
        }
        for message in messages {
            let id = "\(draft.turnId):\(message.kind):\(message.itemId)"
            guard !ids.contains(id) else { continue }
            var entry = TranscriptEntry(id: id, seq: nil, turnId: draft.turnId,
                timestamp: draft.updatedAt ?? "", kind: message.kind == "text"
                    ? .assistantMessage(text: message.text) : .thinking(text: message.text))
            entry.afterSeq = message.afterSeq
            entry.firstChunk = message.firstChunk
            items.append(entry)
        }
        return items.sorted(by: Self.precedes)
    }

    static func precedes(_ a: TranscriptEntry, _ b: TranscriptEntry) -> Bool {
        (a.afterSeq ?? a.seq ?? Int.max, a.firstChunk ?? 0) <
        (b.afterSeq ?? b.seq ?? Int.max, b.firstChunk ?? 0)
    }
}
