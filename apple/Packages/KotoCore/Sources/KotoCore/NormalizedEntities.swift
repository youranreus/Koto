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
    public var lastChunkIndex: Int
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

    public init(
        epochId: String? = nil,
        lastMachineSeq: Int = 0,
        machine: KotoMachineState? = nil,
        projects: [KotoProject] = [],
        sessions: [KotoCodingSession] = [],
        worktrees: [KotoManagedWorktree] = [],
        harnessCatalog: KotoHarnessCatalogSnapshot? = nil,
        sessionDetails: [String: SessionDetailState] = [:],
        composerDrafts: [String: String] = [:]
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

public enum TransientNotice: Sendable, Equatable {
    case alreadyResolvedOnAnotherDevice(requestId: String)
    case resyncedDirectory(reason: KotoResyncReason)
    case protocolIncompatible(KotoError)

    public var message: String {
        switch self {
        case .alreadyResolvedOnAnotherDevice:
            return "已在另一台设备处理"
        case .resyncedDirectory(let reason):
            return "已从快照重新同步目录（\(reason)）"
        case .protocolIncompatible(let error):
            return error.message
        }
    }
}
