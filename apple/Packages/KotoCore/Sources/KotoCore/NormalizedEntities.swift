import Foundation
import KotoProtocol

public enum TranscriptDeliveryState: Codable, Sendable, Equatable {
    case pending
    case confirmed(seq: Int)
    case failed(KotoError)

    public var awaitingReceipt: Bool {
        switch self {
        case .pending: true
        case .confirmed: false
        case .failed(let error): error.isUnknownSendOutcome
        }
    }
}

extension KotoError {
    /// Timeout and mid-flight disconnect leave server commitment unknown; the UI must
    /// offer receipt reconciliation rather than blind retry or fake loading.
    public var isUnknownSendOutcome: Bool {
        code == .timeout || code == .machineDisconnected
    }

    /// True when this failure originated from an unknown send outcome (either before
    /// or after receipt reconciliation confirmed absence), so any retry must preserve
    /// the original `clientActionId` for server-side idempotency (ADR 0008).
    public var shouldPreserveClientActionIdOnRetry: Bool {
        isUnknownSendOutcome || details?["reconciledUnknownOutcome"] == .bool(true)
    }
}

public enum TranscriptEntryKind: Codable, Sendable, Equatable {
    case userMessage(
        text: String,
        attachments: [KotoAttachmentMetadata] = [],
        clientActionId: String?,
        deliveryState: TranscriptDeliveryState,
        steered: Bool = false
    )
    case assistantMessage(text: String)
    case thinking(text: String)
    case toolCall(KotoToolCallSummary)
    case planUpdate(KotoSessionPlanUpdatedPayload)
    case contextCompaction(KotoSessionContextCompactionPayload)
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

    private enum CaseKey: String, CodingKey {
        case userMessage
        case assistantMessage
        case thinking
        case toolCall
        case planUpdate
        case contextCompaction
        case runtimeRequest
        case turnStatus
        case strategyUpdated
        case handoffReceived
        case harnessLifecycle
    }

    private enum UserMessageKeys: String, CodingKey {
        case text, attachments, clientActionId, deliveryState, steered
    }

    private enum TextKeys: String, CodingKey { case text }
    private enum SingleValueKeys: String, CodingKey { case _0 }
    private enum TurnStatusKeys: String, CodingKey { case status, stopReason, errorMessage }
    private enum StrategyKeys: String, CodingKey { case runtimeMode, interactionMode, model, thinkingLevel }
    private enum HarnessLifecycleKeys: String, CodingKey { case event, harnessId, reason }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CaseKey.self)
        guard let key = container.allKeys.first else {
            throw DecodingError.dataCorrupted(
                DecodingError.Context(codingPath: decoder.codingPath, debugDescription: "Empty TranscriptEntryKind")
            )
        }
        switch key {
        case .userMessage:
            let nested = try container.nestedContainer(keyedBy: UserMessageKeys.self, forKey: .userMessage)
            let text = try nested.decode(String.self, forKey: .text)
            let attachments = try nested.decodeIfPresent([KotoAttachmentMetadata].self, forKey: .attachments) ?? []
            let clientActionId = try nested.decodeIfPresent(String.self, forKey: .clientActionId)
            let deliveryState = try nested.decode(TranscriptDeliveryState.self, forKey: .deliveryState)
            let steered = try nested.decodeIfPresent(Bool.self, forKey: .steered) ?? false
            self = .userMessage(
                text: text,
                attachments: attachments,
                clientActionId: clientActionId,
                deliveryState: deliveryState,
                steered: steered
            )
        case .assistantMessage:
            let nested = try container.nestedContainer(keyedBy: TextKeys.self, forKey: .assistantMessage)
            self = .assistantMessage(text: try nested.decode(String.self, forKey: .text))
        case .thinking:
            let nested = try container.nestedContainer(keyedBy: TextKeys.self, forKey: .thinking)
            self = .thinking(text: try nested.decode(String.self, forKey: .text))
        case .toolCall:
            let nested = try container.nestedContainer(keyedBy: SingleValueKeys.self, forKey: .toolCall)
            self = .toolCall(try nested.decode(KotoToolCallSummary.self, forKey: ._0))
        case .planUpdate:
            let nested = try container.nestedContainer(keyedBy: SingleValueKeys.self, forKey: .planUpdate)
            self = .planUpdate(try nested.decode(KotoSessionPlanUpdatedPayload.self, forKey: ._0))
        case .contextCompaction:
            let nested = try container.nestedContainer(keyedBy: SingleValueKeys.self, forKey: .contextCompaction)
            self = .contextCompaction(try nested.decode(KotoSessionContextCompactionPayload.self, forKey: ._0))
        case .runtimeRequest:
            let nested = try container.nestedContainer(keyedBy: SingleValueKeys.self, forKey: .runtimeRequest)
            self = .runtimeRequest(try nested.decode(KotoRuntimeRequest.self, forKey: ._0))
        case .turnStatus:
            let nested = try container.nestedContainer(keyedBy: TurnStatusKeys.self, forKey: .turnStatus)
            self = .turnStatus(
                status: try nested.decode(KotoTurnStatus.self, forKey: .status),
                stopReason: try nested.decodeIfPresent(String.self, forKey: .stopReason),
                errorMessage: try nested.decodeIfPresent(String.self, forKey: .errorMessage)
            )
        case .strategyUpdated:
            let nested = try container.nestedContainer(keyedBy: StrategyKeys.self, forKey: .strategyUpdated)
            self = .strategyUpdated(
                runtimeMode: try nested.decode(KotoRuntimeMode.self, forKey: .runtimeMode),
                interactionMode: try nested.decode(KotoInteractionMode.self, forKey: .interactionMode),
                model: try nested.decodeIfPresent(String.self, forKey: .model),
                thinkingLevel: try nested.decodeIfPresent(String.self, forKey: .thinkingLevel)
            )
        case .handoffReceived:
            let nested = try container.nestedContainer(keyedBy: SingleValueKeys.self, forKey: .handoffReceived)
            self = .handoffReceived(try nested.decode(KotoHandoffBrief.self, forKey: ._0))
        case .harnessLifecycle:
            let nested = try container.nestedContainer(keyedBy: HarnessLifecycleKeys.self, forKey: .harnessLifecycle)
            self = .harnessLifecycle(
                event: try nested.decode(KotoSessionEventType.self, forKey: .event),
                harnessId: try nested.decode(KotoHarnessId.self, forKey: .harnessId),
                reason: try nested.decodeIfPresent(String.self, forKey: .reason)
            )
        }
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CaseKey.self)
        switch self {
        case .userMessage(let text, let attachments, let clientActionId, let deliveryState, let steered):
            var nested = container.nestedContainer(keyedBy: UserMessageKeys.self, forKey: .userMessage)
            try nested.encode(text, forKey: .text)
            try nested.encode(attachments, forKey: .attachments)
            try nested.encodeIfPresent(clientActionId, forKey: .clientActionId)
            try nested.encode(deliveryState, forKey: .deliveryState)
            if steered {
                try nested.encode(steered, forKey: .steered)
            }
        case .assistantMessage(let text):
            var nested = container.nestedContainer(keyedBy: TextKeys.self, forKey: .assistantMessage)
            try nested.encode(text, forKey: .text)
        case .thinking(let text):
            var nested = container.nestedContainer(keyedBy: TextKeys.self, forKey: .thinking)
            try nested.encode(text, forKey: .text)
        case .toolCall(let summary):
            var nested = container.nestedContainer(keyedBy: SingleValueKeys.self, forKey: .toolCall)
            try nested.encode(summary, forKey: ._0)
        case .planUpdate(let payload):
            var nested = container.nestedContainer(keyedBy: SingleValueKeys.self, forKey: .planUpdate)
            try nested.encode(payload, forKey: ._0)
        case .contextCompaction(let payload):
            var nested = container.nestedContainer(keyedBy: SingleValueKeys.self, forKey: .contextCompaction)
            try nested.encode(payload, forKey: ._0)
        case .runtimeRequest(let request):
            var nested = container.nestedContainer(keyedBy: SingleValueKeys.self, forKey: .runtimeRequest)
            try nested.encode(request, forKey: ._0)
        case .turnStatus(let status, let stopReason, let errorMessage):
            var nested = container.nestedContainer(keyedBy: TurnStatusKeys.self, forKey: .turnStatus)
            try nested.encode(status, forKey: .status)
            try nested.encodeIfPresent(stopReason, forKey: .stopReason)
            try nested.encodeIfPresent(errorMessage, forKey: .errorMessage)
        case .strategyUpdated(let runtimeMode, let interactionMode, let model, let thinkingLevel):
            var nested = container.nestedContainer(keyedBy: StrategyKeys.self, forKey: .strategyUpdated)
            try nested.encode(runtimeMode, forKey: .runtimeMode)
            try nested.encode(interactionMode, forKey: .interactionMode)
            try nested.encodeIfPresent(model, forKey: .model)
            try nested.encodeIfPresent(thinkingLevel, forKey: .thinkingLevel)
        case .handoffReceived(let brief):
            var nested = container.nestedContainer(keyedBy: SingleValueKeys.self, forKey: .handoffReceived)
            try nested.encode(brief, forKey: ._0)
        case .harnessLifecycle(let event, let harnessId, let reason):
            var nested = container.nestedContainer(keyedBy: HarnessLifecycleKeys.self, forKey: .harnessLifecycle)
            try nested.encode(event, forKey: .event)
            try nested.encode(harnessId, forKey: .harnessId)
            try nested.encodeIfPresent(reason, forKey: .reason)
        }
    }
}

public struct ReplyImage: Codable, Sendable, Equatable {
    public let file: KotoAttachmentMetadata
    public let offsets: [Int]

    static func resolve(_ payload: KotoSessionAssistantMessagePayload) -> [Self]? {
        guard let refs = payload.imageRefs, !refs.isEmpty, let files = payload.attachments else { return nil }
        let images = files.compactMap { file -> Self? in
            guard file.kind == .image else { return nil }
            let offsets = refs.filter { $0.attachmentId == file.attachmentId }.map(\.offset)
            return offsets.isEmpty ? nil : Self(file: file, offsets: offsets)
        }
        return images.isEmpty ? nil : images
    }
}

public struct TranscriptEntry: Codable, Sendable, Equatable, Identifiable {
    public let id: String
    public var afterSeq: Int?
    public var firstChunk: Int?
    public var seq: Int?
    public var turnId: String?
    public var timestamp: String
    public var kind: TranscriptEntryKind
    public var replyImages: [ReplyImage]?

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
    public internal(set) var generationSpeed: KotoGenerationSpeed?
    public internal(set) var generationUpdatedAt: String?
    public internal(set) var generationSamples: [Double]?
    public internal(set) var generationFinal: Bool?

    mutating func applySpeed(_ speed: KotoGenerationSpeed?, turn: String, at timestamp: String, final: Bool) {
        guard speed == nil || speed?.turnId == turn,
              generationUpdatedAt.map({ $0 <= timestamp }) ?? true,
              final || generationFinal != true else { return }
        if speed == nil || generationSpeed?.turnId != turn { generationSamples = nil }
        generationSpeed = speed
        generationUpdatedAt = timestamp
        generationFinal = final
        if let speed, !final {
            generationSamples = Array((generationSamples ?? []).suffix(39)) + [speed.tps]
        }
    }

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
    public var htmlSnapshot: KotoHtmlSnapshotReference?
    public var approval: KotoMindApproval?
    public var inputStatus: KotoMindTurnStatus?
    public var questionRequest: KotoRuntimeRequest?

    public var questionHistory: KotoRuntimeRequest? {
        guard let questionRequest, questionRequest.status != .pending,
              questionRequest.questionGroup != nil else { return nil }
        return questionRequest
    }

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
        self.init(from: message, local: nil)
    }

    init(from message: KotoMindMessage, local: MindTranscriptEntry?) {
        let origin = message.role == .user && local?.messageId == message.messageId ? local : nil
        self.id = origin?.id ?? "msg:\(message.messageId)"
        self.messageId = message.messageId
        self.turnId = message.turnId
        self.timestamp = message.createdAt
        if message.role == .user { inputStatus = message.status }
        if message.role == .assistant, message.status == .complete,
           let reference = message.htmlSnapshot, reference.isValid,
           message.messageId == "html:" + reference.snapshotId {
            htmlSnapshot = reference
        }
        if message.role == .assistant, let a = message.approval,
           a.messageId == message.messageId, a.sessionId == message.sessionId, a.turnId == message.turnId {
            approval = a
        }
        if message.role == .assistant, message.questionRequest?.sessionId == message.sessionId {
            self.questionRequest = message.questionRequest
        }
        switch message.role {
        case .user:
            if case .userMessage(_, let refs, let resolved, let action, let state) = origin?.kind {
                self.kind = .userMessage(text: message.text, references: refs, resolvedReferences: resolved,
                                         clientActionId: action, deliveryState: state)
                return
            }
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
    public var pendingQuestions: [KotoRuntimeRequest] {
        var seen = Set<String>()
        return (transcript + (activeDraft?.timeline ?? []).map(MindTranscriptEntry.init(from:))).compactMap { entry in
            guard let request = entry.questionRequest, seen.insert(entry.id).inserted, request.status == .pending,
                  request.sessionId == sessionId, request.questionGroup != nil else { return nil }
            return request
        }
    }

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
