import Foundation
import KotoProtocol
import Observation

// MARK: - Strict Lock-Screen Notification Categories (ADR-0005 / Invariant 9)

/// Platform-agnostic mirror of `UNNotificationActionOptions` so `KotoCore` and `KotoCoreTests`
/// can verify lock-screen security invariants deterministically on both macOS and iOS.
public struct KotoApnsNotificationActionOptions: OptionSet, Sendable, Equatable, Hashable {
    public let rawValue: Int

    public init(rawValue: Int) {
        self.rawValue = rawValue
    }

    public static let authenticationRequired = KotoApnsNotificationActionOptions(rawValue: 1 << 0)
    public static let destructive = KotoApnsNotificationActionOptions(rawValue: 1 << 1)
    public static let foreground = KotoApnsNotificationActionOptions(rawValue: 1 << 2)
}

public struct KotoApnsNotificationActionSpec: Sendable, Equatable, Hashable {
    public let identifier: String
    public let title: String
    public let options: KotoApnsNotificationActionOptions

    public init(
        identifier: String,
        title: String,
        options: KotoApnsNotificationActionOptions
    ) {
        self.identifier = identifier
        self.title = title
        self.options = options
    }
}

public struct KotoApnsNotificationCategorySpec: Sendable, Equatable, Hashable {
    public let identifier: String
    public let actions: [KotoApnsNotificationActionSpec]

    public init(
        identifier: String,
        actions: [KotoApnsNotificationActionSpec]
    ) {
        self.identifier = identifier
        self.actions = actions
    }
}

/// Canonical APNs notification category catalog for `KotoIOS`.
///
/// Hard security red line (ADR-0005 / ADR-0008 / Invariant 9):
/// - All four categories require opening the app to grant access.
/// - Dispatch and runtime requests also support a background quick decline.
/// - Mind approvals and questions are reviewed exclusively in the app.
/// - Lock-screen one-tap approve is STRICTLY FORBIDDEN.
public enum KotoApnsNotificationCatalog: Sendable {
    public static let openReviewAction = KotoApnsNotificationActionSpec(
        identifier: KotoApnsConstants.actionOpenReview,
        title: "打开审阅",
        options: [.foreground, .authenticationRequired]
    )

    public static let quickDeclineAction = KotoApnsNotificationActionSpec(
        identifier: KotoApnsConstants.actionQuickDecline,
        title: "拒绝",
        options: [.destructive]
    )

    public static let categories: [KotoApnsNotificationCategorySpec] = [
        .init(identifier: KotoApnsConstants.categoryMindApproval, actions: [openReviewAction]),
        .init(identifier: KotoApnsConstants.categoryMindQuestion, actions: [openReviewAction]),
        KotoApnsNotificationCategorySpec(
            identifier: KotoApnsConstants.categoryDispatchProposal,
            actions: [openReviewAction, quickDeclineAction]
        ),
        KotoApnsNotificationCategorySpec(
            identifier: KotoApnsConstants.categoryRuntimeRequest,
            actions: [openReviewAction, quickDeclineAction]
        ),
    ]
}

// MARK: - Notification Center & Preference Abstractions

public enum ApnsAuthorizationStatus: String, Sendable, Equatable {
    case notDetermined
    case denied
    case authorized
    case provisional
    case ephemeral
    case unavailable

    public var isGranted: Bool {
        switch self {
        case .authorized, .provisional, .ephemeral:
            return true
        case .notDetermined, .denied, .unavailable:
            return false
        }
    }

    public var displayLabel: String {
        switch self {
        case .authorized: return "已授权"
        case .provisional: return "临时授权"
        case .ephemeral: return "短暂授权"
        case .notDetermined: return "未申请"
        case .denied: return "已在系统设置关闭"
        case .unavailable: return "当前环境不可用"
        }
    }
}

public struct ApnsDeliveredNotificationRecord: Sendable, Equatable {
    public let identifier: String
    public let threadIdentifier: String?
    public let payload: KotoApnsApprovalNotificationPayload?

    public init(
        identifier: String,
        threadIdentifier: String? = nil,
        payload: KotoApnsApprovalNotificationPayload? = nil
    ) {
        self.identifier = identifier
        self.threadIdentifier = threadIdentifier
        self.payload = payload
    }
}

/// Testable abstraction over `UNUserNotificationCenter` and `UIApplication.registerForRemoteNotifications()`.
public protocol ApnsNotificationCenterControlling: Sendable {
    func registerCategories(_ categories: [KotoApnsNotificationCategorySpec]) async
    func authorizationStatus() async -> ApnsAuthorizationStatus
    func requestAuthorization() async throws -> Bool
    func registerForRemoteNotifications() async
    func deliveredNotifications() async -> [ApnsDeliveredNotificationRecord]
    func removeDeliveredNotifications(withIdentifiers identifiers: [String]) async
}

/// No-op notification center controller for headless contexts or platforms without APNs.
public struct NoOpApnsNotificationCenterController: ApnsNotificationCenterControlling, Sendable {
    public init() {}

    public func registerCategories(_ categories: [KotoApnsNotificationCategorySpec]) async {}
    public func authorizationStatus() async -> ApnsAuthorizationStatus { .unavailable }
    public func requestAuthorization() async throws -> Bool { false }
    public func registerForRemoteNotifications() async {}
    public func deliveredNotifications() async -> [ApnsDeliveredNotificationRecord] { [] }
    public func removeDeliveredNotifications(withIdentifiers identifiers: [String]) async {}
}

public protocol ApnsPreferenceStoring: Sendable {
    func loadPushEnabled() -> Bool
    func savePushEnabled(_ enabled: Bool)
    func loadOnlyWhenNeeded() -> Bool
    func saveOnlyWhenNeeded(_ enabled: Bool)
    func loadLiveActivitiesEnabled() -> Bool
    func saveLiveActivitiesEnabled(_ enabled: Bool)
    func loadCachedDeviceToken() -> String?
    func saveCachedDeviceToken(_ token: String?)
    func loadCachedPushToStartToken() -> String?
    func saveCachedPushToStartToken(_ token: String?)
}

public extension ApnsPreferenceStoring {
    func loadOnlyWhenNeeded() -> Bool { false }
    func saveOnlyWhenNeeded(_ enabled: Bool) {}
    func loadLiveActivitiesEnabled() -> Bool { true }
    func saveLiveActivitiesEnabled(_ enabled: Bool) {}
    func loadCachedPushToStartToken() -> String? { nil }
    func saveCachedPushToStartToken(_ token: String?) {}
}

public final class UserDefaultsApnsPreferenceStore: ApnsPreferenceStoring, @unchecked Sendable {
    private let defaults: UserDefaults
    private let enabledKey: String
    private let onlyWhenNeededKey: String
    private let liveActivitiesEnabledKey: String
    private let tokenKey: String
    private let pushToStartTokenKey: String

    public init(
        defaults: UserDefaults = .standard,
        enabledKey: String = "dev.koto.ios.apns.enabled",
        onlyWhenNeededKey: String = "dev.koto.ios.apns.onlyWhenNeeded",
        liveActivitiesEnabledKey: String = "dev.koto.ios.apns.liveActivitiesEnabled",
        tokenKey: String = "dev.koto.ios.apns.cachedDeviceToken",
        pushToStartTokenKey: String = "dev.koto.ios.apns.cachedPushToStartToken"
    ) {
        self.defaults = defaults
        self.enabledKey = enabledKey
        self.onlyWhenNeededKey = onlyWhenNeededKey
        self.liveActivitiesEnabledKey = liveActivitiesEnabledKey
        self.tokenKey = tokenKey
        self.pushToStartTokenKey = pushToStartTokenKey
    }

    public func loadPushEnabled() -> Bool {
        if defaults.object(forKey: enabledKey) == nil {
            return true
        }
        return defaults.bool(forKey: enabledKey)
    }

    public func savePushEnabled(_ enabled: Bool) {
        defaults.set(enabled, forKey: enabledKey)
    }

    public func loadOnlyWhenNeeded() -> Bool {
        defaults.bool(forKey: onlyWhenNeededKey)
    }

    public func saveOnlyWhenNeeded(_ enabled: Bool) {
        defaults.set(enabled, forKey: onlyWhenNeededKey)
    }

    public func loadLiveActivitiesEnabled() -> Bool {
        if defaults.object(forKey: liveActivitiesEnabledKey) == nil {
            return true
        }
        return defaults.bool(forKey: liveActivitiesEnabledKey)
    }

    public func saveLiveActivitiesEnabled(_ enabled: Bool) {
        defaults.set(enabled, forKey: liveActivitiesEnabledKey)
    }

    public func loadCachedDeviceToken() -> String? {
        defaults.string(forKey: tokenKey)
    }

    public func saveCachedDeviceToken(_ token: String?) {
        if let token, !token.isEmpty {
            defaults.set(token, forKey: tokenKey)
        } else {
            defaults.removeObject(forKey: tokenKey)
        }
    }

    public func loadCachedPushToStartToken() -> String? {
        defaults.string(forKey: pushToStartTokenKey)
    }

    public func saveCachedPushToStartToken(_ token: String?) {
        if let token, !token.isEmpty {
            defaults.set(token, forKey: pushToStartTokenKey)
        } else {
            defaults.removeObject(forKey: pushToStartTokenKey)
        }
    }
}

public final class InMemoryApnsPreferenceStore: ApnsPreferenceStoring, @unchecked Sendable {
    private let lock = NSLock()
    private var enabled: Bool
    private var onlyWhenNeeded: Bool
    private var liveActivitiesEnabled: Bool
    private var token: String?
    private var pushToStartToken: String?

    public init(
        isPushEnabled: Bool = true,
        onlyWhenNeeded: Bool = false,
        liveActivitiesEnabled: Bool = true,
        cachedDeviceToken: String? = nil,
        cachedPushToStartToken: String? = nil
    ) {
        self.enabled = isPushEnabled
        self.onlyWhenNeeded = onlyWhenNeeded
        self.liveActivitiesEnabled = liveActivitiesEnabled
        self.token = cachedDeviceToken
        self.pushToStartToken = cachedPushToStartToken
    }

    public func loadPushEnabled() -> Bool {
        lock.withLock { enabled }
    }

    public func savePushEnabled(_ enabled: Bool) {
        lock.withLock { self.enabled = enabled }
    }

    public func loadOnlyWhenNeeded() -> Bool {
        lock.withLock { onlyWhenNeeded }
    }

    public func saveOnlyWhenNeeded(_ enabled: Bool) {
        lock.withLock { self.onlyWhenNeeded = enabled }
    }

    public func loadLiveActivitiesEnabled() -> Bool {
        lock.withLock { liveActivitiesEnabled }
    }

    public func saveLiveActivitiesEnabled(_ enabled: Bool) {
        lock.withLock { self.liveActivitiesEnabled = enabled }
    }

    public func loadCachedDeviceToken() -> String? {
        lock.withLock { token }
    }

    public func saveCachedDeviceToken(_ token: String?) {
        lock.withLock { self.token = token }
    }

    public func loadCachedPushToStartToken() -> String? {
        lock.withLock { pushToStartToken }
    }

    public func saveCachedPushToStartToken(_ token: String?) {
        lock.withLock { self.pushToStartToken = token }
    }
}

// MARK: - Registration & Two-Phase Wake Models

public enum ApnsRegistrationStatus: Sendable, Equatable {
    case unpaired
    case disabledByUser
    case permissionNotDetermined
    case permissionDenied
    case registering
    case registered(
        apnsEnabledOnHub: Bool,
        environment: KotoApnsEnvironment,
        deviceTokenPrefix: String
    )
    case degraded(reason: String)

    public var displayLabel: String {
        switch self {
        case .unpaired:
            return "未配对 Hub"
        case .disabledByUser:
            return "已关闭推送（端内实时审批可用）"
        case .permissionNotDetermined:
            return "等待授权通知权限"
        case .permissionDenied:
            return "无通知权限（已降级为端内实时审批）"
        case .registering:
            return "正在向 Hub 注册推送…"
        case .registered(let apnsEnabledOnHub, _, _):
            return apnsEnabledOnHub
                ? "已注册 · Hub 推送已启用"
                : "已注册 · Hub 未配置推送证书（端内实时审批可用）"
        case .degraded:
            return "已降级为端内实时审批"
        }
    }
}

/// Identifies the specific approval targeted by an APNs notification tap or "打开审阅" action.
public struct KotoFocusedApprovalTarget: Sendable, Equatable, Identifiable {
    public let kind: KotoApprovalKind
    public let approvalId: String
    public let collapseId: String
    public let machineId: String?
    public let machineName: String?
    public let projectId: String?
    public let projectName: String?
    public let sessionId: String?
    public let summary: String?

    public var id: String {
        ApprovalKey(kind: kind, approvalId: approvalId).identifier
    }

    public init(
        kind: KotoApprovalKind,
        approvalId: String,
        collapseId: String? = nil,
        machineId: String? = nil,
        machineName: String? = nil,
        projectId: String? = nil,
        projectName: String? = nil,
        sessionId: String? = nil,
        summary: String? = nil
    ) {
        self.kind = kind
        self.approvalId = approvalId
        self.collapseId = collapseId ?? KotoApnsConstants.buildCollapseId(kind: kind, approvalId: approvalId)
        self.machineId = machineId
        self.machineName = machineName
        self.projectId = projectId
        self.projectName = projectName
        self.sessionId = sessionId
        self.summary = summary
    }

    public init(payload: KotoApnsApprovalNotificationPayload) {
        self.kind = payload.kind
        self.approvalId = payload.approvalId
        self.collapseId = payload.collapseId
        self.machineId = payload.machineId
        self.machineName = payload.machineName
        self.projectId = payload.projectId
        self.projectName = payload.projectName
        self.sessionId = payload.sessionId
        self.summary = payload.summary
    }
}

/// Phase-1 / Phase-2 state machine for the focused approval banner inside `KotoIOSApprovalSheetView`.
public enum KotoFocusedApprovalWakePhase: Sendable, Equatable {
    case idle
    case loadingSnapshot(KotoFocusedApprovalTarget)
    case snapshotReady(KotoApprovalSnapshotResponse)
    case failed(KotoFocusedApprovalTarget, message: String)

    public var targetId: String? {
        switch self {
        case .idle:
            return nil
        case .loadingSnapshot(let target), .failed(let target, _):
            return target.approvalId
        case .snapshotReady(let snapshot):
            return snapshot.approvalId
        }
    }

    public var targetKind: KotoApprovalKind? {
        switch self {
        case .idle:
            return nil
        case .loadingSnapshot(let target), .failed(let target, _):
            return target.kind
        case .snapshotReady(let snapshot):
            return snapshot.kind
        }
    }
}

public enum ApnsNotificationActionOutcome: Sendable, Equatable {
    case quickDeclined(KotoApprovalQuickDeclineResponse)
    case quickDeclineFailed(String)
    case openedReview(KotoApprovalSnapshotResponse)
    case openedReviewSnapshotFailed(KotoFocusedApprovalTarget, String)
    case openedSession(sessionKind: KotoApnsTurnNotificationSessionKind, sessionId: String, deepLink: String)
    case openedSessionsList
    case ignored
}

// MARK: - APNs Notification Coordinator

/// Coordinates the complete `KotoIOS` APNs push & approval loop (Issue #58, ADR-0005, ADR-0008):
///
/// 1. **Device Token Lifecycle**: Requests notification permission, registers APNs Device Token
///    with paired Hub (`POST /api/v1/apns/devices`), unregisters cleanly before Hub unpair or
///    when user toggles notifications off (`DELETE /api/v1/apns/devices/:token`), and degrades
///    gracefully whenever permission is denied, simulator lacks APNs, or Hub `.p8` is unconfigured.
/// 2. **Strict Lock-Screen Safety (Invariant 9)**: Registers strictly `打开审阅` + `拒绝` actions
///    per category — ZERO lock-screen approve actions.
/// 3. **Silent Withdrawal (`action == "withdraw"`)**: Removes matching `apns-collapse-id` banners
///    from `UNUserNotificationCenter` and reconciles local `KotoStore` state.
/// 4. **Lock-Screen 1-RTT Quick-Decline**: Background `POST /api/v1/approvals/quick-decline`
///    carrying `clientActionId`; converges silently on `already_resolved` and removes banner.
/// 5. **Unlock Two-Phase Fast Wake**: Opens Approval Sheet immediately focused on target `(kind, id)`,
///    runs Phase-1 1-RTT `GET /api/v1/approvals/:kind/:id` in parallel with Phase-2 Hub WSS reconnect
///    + `lastHubSeq` catch-up, with zero state regression or duplicate popups.
@MainActor
@Observable
public final class ApnsNotificationCoordinator {
    public let store: KotoStore
    public let httpClient: HubApprovalsHTTPClient

    public private(set) var authorizationStatus: ApnsAuthorizationStatus = .notDetermined
    public private(set) var isPushEnabledByUser: Bool
    public var notificationsEnabled: Bool { isPushEnabledByUser }
    public private(set) var onlyWhenNeeded: Bool
    public private(set) var liveActivitiesEnabled: Bool
    public private(set) var registrationStatus: ApnsRegistrationStatus = .unpaired
    public private(set) var hubApnsEnabled: Bool?
    public private(set) var deviceTokenHex: String?
    public private(set) var pushToStartTokenHex: String?
    public private(set) var activeLiveActivityId: String?
    public private(set) var activeLiveActivityPushTokenHex: String?
    public private(set) var areLiveActivitiesSupportedBySystem: Bool
    public private(set) var isMutatingPushPreference: Bool = false

    public private(set) var activeFocusedTarget: KotoFocusedApprovalTarget?
    public private(set) var focusedApprovalWakePhase: KotoFocusedApprovalWakePhase = .idle
    public private(set) var activeFocusedSessionId: String?
    public private(set) var activeFocusedSessionKind: KotoApnsTurnNotificationSessionKind?

    public var currentPreferences: KotoApnsNotificationPreferences {
        KotoApnsNotificationPreferences(
            notificationsEnabled: isPushEnabledByUser,
            onlyWhenNeeded: onlyWhenNeeded,
            liveActivitiesEnabled: liveActivitiesEnabled
        )
    }

    /// Invoked synchronously on `@MainActor` when the user taps a notification or "打开审阅"
    /// so `KotoIOSRootView` immediately presents/focuses `KotoIOSApprovalSheetView` (Phase 1).
    @ObservationIgnored public var onOpenApprovalSheetForWake: (@MainActor (KotoFocusedApprovalTarget) -> Void)?
    /// Invoked in parallel with Phase 1 to kick off background Hub WSS reconnect, `lastHubSeq`
    /// catch-up, and target Coding Session detail hydration (Phase 2).
    @ObservationIgnored public var onTriggerBackgroundCatchUp: (@MainActor (KotoFocusedApprovalTarget) -> Void)?
    /// Optional lightweight foreground feedback hook after lock-screen or silent quick-decline.
    @ObservationIgnored public var onQuickDeclineFeedback: (@MainActor (String) -> Void)?
    /// Invoked when the user taps a turn completion/failure notification to navigate directly to the target session.
    @ObservationIgnored public var onOpenSessionForNotification: (@MainActor (KotoNotificationDeepLink) -> Void)?

    private struct DeviceSyncSignature: Equatable {
        let deviceToken: String?
        let pushToStartToken: String?
        let preferences: KotoApnsNotificationPreferences
    }

    private struct ActivityTokenSyncSignature: Equatable {
        let activityId: String?
        let activityPushToken: String
    }

    @ObservationIgnored private let notificationCenter: any ApnsNotificationCenterControlling
    @ObservationIgnored private let liveActivityController: any LiveActivityControlling
    @ObservationIgnored private let preferenceStore: any ApnsPreferenceStoring
    @ObservationIgnored private let environment: KotoApnsEnvironment
    @ObservationIgnored private let bundleId: String?
    @ObservationIgnored private let appVersion: String?
    @ObservationIgnored private var hasBootstrapped: Bool = false
    @ObservationIgnored private var hasStartedLiveActivityObservation: Bool = false
    @ObservationIgnored private var lastSyncedDeviceSignature: DeviceSyncSignature?
    @ObservationIgnored private var lastSyncedActivityTokenSignature: ActivityTokenSyncSignature?
    @ObservationIgnored private var preferenceSyncTail: Task<Void, Never>?
    @ObservationIgnored private var preferenceSyncSequence: UInt64 = 0
    @ObservationIgnored private var wakeGeneration: UInt64 = 0

    public init(
        store: KotoStore,
        httpClient: HubApprovalsHTTPClient,
        notificationCenter: any ApnsNotificationCenterControlling = NoOpApnsNotificationCenterController(),
        liveActivityController: any LiveActivityControlling = NoOpLiveActivityController(),
        preferenceStore: any ApnsPreferenceStoring = UserDefaultsApnsPreferenceStore(),
        environment: KotoApnsEnvironment = KotoApnsConstants.defaultEnvironment,
        bundleId: String? = Bundle.main.bundleIdentifier,
        appVersion: String? = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String
    ) {
        self.store = store
        self.httpClient = httpClient
        self.notificationCenter = notificationCenter
        self.liveActivityController = liveActivityController
        self.preferenceStore = preferenceStore
        self.environment = environment
        self.bundleId = bundleId
        self.appVersion = appVersion
        self.isPushEnabledByUser = preferenceStore.loadPushEnabled()
        self.onlyWhenNeeded = preferenceStore.loadOnlyWhenNeeded()
        self.liveActivitiesEnabled = preferenceStore.loadLiveActivitiesEnabled()
        self.deviceTokenHex = preferenceStore.loadCachedDeviceToken()
        self.pushToStartTokenHex = preferenceStore.loadCachedPushToStartToken()
        self.areLiveActivitiesSupportedBySystem = liveActivityController.areLiveActivitiesEnabled()
        self.activeLiveActivityId = liveActivityController.activeActivityIds().first
        if let activeId = self.activeLiveActivityId {
            self.activeLiveActivityPushTokenHex = liveActivityController.pushToken(for: activeId)
        }
        self.registrationStatus = store.isHubConfigured
            ? (self.isPushEnabledByUser ? .permissionNotDetermined : .disabledByUser)
            : .unpaired

        // Chain local notification banner cleanup whenever an approval terminates over WSS
        let previousHandler = store.onApprovalTerminallyResolved
        store.onApprovalTerminallyResolved = { [weak self] kind, approvalId in
            previousHandler?(kind, approvalId)
            guard let self else { return }
            let collapseId = KotoApnsConstants.buildCollapseId(kind: kind, approvalId: approvalId)
            Task { @MainActor [weak self] in
                await self?.removeDeliveredApprovalNotifications(collapseId: collapseId, approvalId: approvalId)
            }
        }
    }

    // MARK: - Bootstrap & Permission Lifecycle

    /// Registers strict Invariant-9 notification categories, starts ActivityKit token observation,
    /// and synchronizes permission/token state.
    public func bootstrap() async {
        await notificationCenter.registerCategories(KotoApnsNotificationCatalog.categories)
        hasBootstrapped = true
        startLiveActivityObservationIfNeeded()
        areLiveActivitiesSupportedBySystem = liveActivityController.areLiveActivitiesEnabled()
        await refreshAuthorizationStatus()

        guard store.isHubConfigured else {
            registrationStatus = .unpaired
            return
        }
        guard shouldMaintainHubDeviceRegistration else {
            registrationStatus = .disabledByUser
            return
        }

        if isPushEnabledByUser {
            await requestPermissionIfNeededAndRegister()
            if deviceTokenHex == nil && liveActivitiesEnabled && areLiveActivitiesSupportedBySystem && pushToStartTokenHex != nil {
                await registerCachedTokenWithHub()
            }
        } else if deviceTokenHex != nil || pushToStartTokenHex != nil {
            await registerCachedTokenWithHub()
        }
    }

    private func startLiveActivityObservationIfNeeded() {
        guard !hasStartedLiveActivityObservation else { return }
        hasStartedLiveActivityObservation = true

        liveActivityController.observePushToStartTokens { [weak self] token in
            Task { @MainActor [weak self] in
                await self?.handlePushToStartToken(token)
            }
        }
        liveActivityController.observeActivityPushTokens { [weak self] activityId, token in
            Task { @MainActor [weak self] in
                await self?.handleActivityPushToken(activityId: activityId, hexToken: token)
            }
        }
    }

    private var shouldMaintainHubDeviceRegistration: Bool {
        isPushEnabledByUser || (liveActivitiesEnabled && areLiveActivitiesSupportedBySystem)
    }

    /// Re-reads system notification permission (e.g. after returning from iOS Settings).
    public func refreshAuthorizationStatus() async {
        let status = await notificationCenter.authorizationStatus()
        authorizationStatus = status

        guard store.isHubConfigured else {
            registrationStatus = .unpaired
            return
        }
        guard isPushEnabledByUser else {
            registrationStatus = .disabledByUser
            return
        }

        switch status {
        case .denied:
            registrationStatus = .permissionDenied
        case .unavailable:
            registrationStatus = .degraded(reason: "当前运行环境不支持 APNs 推送")
        case .notDetermined:
            if case .registered = registrationStatus {
                break
            }
            registrationStatus = .permissionNotDetermined
        case .authorized, .provisional, .ephemeral:
            if case .permissionDenied = registrationStatus {
                await notificationCenter.registerForRemoteNotifications()
                if deviceTokenHex != nil {
                    await registerCachedTokenWithHub()
                }
            } else if case .permissionNotDetermined = registrationStatus {
                await notificationCenter.registerForRemoteNotifications()
                if deviceTokenHex != nil {
                    await registerCachedTokenWithHub()
                }
            }
        }
    }

    /// Explicitly requests APNs permission (or re-triggers remote token registration if already authorized).
    public func requestPermissionIfNeededAndRegister() async {
        if !hasBootstrapped {
            await notificationCenter.registerCategories(KotoApnsNotificationCatalog.categories)
            hasBootstrapped = true
        }

        guard store.isHubConfigured else {
            registrationStatus = .unpaired
            return
        }
        guard isPushEnabledByUser else {
            registrationStatus = .disabledByUser
            return
        }

        let currentStatus = await notificationCenter.authorizationStatus()
        authorizationStatus = currentStatus

        switch currentStatus {
        case .notDetermined:
            do {
                let granted = try await notificationCenter.requestAuthorization()
                let updatedStatus = await notificationCenter.authorizationStatus()
                authorizationStatus = updatedStatus == .notDetermined
                    ? (granted ? .authorized : .denied)
                    : updatedStatus
                guard granted else {
                    registrationStatus = .permissionDenied
                    return
                }
                await notificationCenter.registerForRemoteNotifications()
                if deviceTokenHex != nil {
                    await registerCachedTokenWithHub()
                }
            } catch {
                registrationStatus = .degraded(reason: error.localizedDescription)
            }

        case .authorized, .provisional, .ephemeral:
            await notificationCenter.registerForRemoteNotifications()
            if deviceTokenHex != nil {
                await registerCachedTokenWithHub()
            }

        case .denied:
            registrationStatus = .permissionDenied

        case .unavailable:
            registrationStatus = .degraded(reason: "当前运行环境不支持 APNs 推送")
        }
    }

    // MARK: - Device Token Registration / Unregistration

    /// Invoked from `UIApplicationDelegate.didRegisterForRemoteNotificationsWithDeviceToken`.
    public func handleDidRegisterForRemoteNotifications(deviceTokenData: Data) async {
        let hex = KotoApnsConstants.hexString(fromDeviceTokenData: deviceTokenData)
        await handleDidRegisterForRemoteNotifications(hexToken: hex)
    }

    /// Registers a lowercase hexadecimal APNs device token and uploads it to Hub when paired & enabled.
    public func handleDidRegisterForRemoteNotifications(hexToken: String) async {
        let normalized = hexToken.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !normalized.isEmpty else { return }
        deviceTokenHex = normalized
        preferenceStore.saveCachedDeviceToken(normalized)

        guard store.isHubConfigured else {
            registrationStatus = .unpaired
            return
        }
        guard shouldMaintainHubDeviceRegistration else {
            registrationStatus = .disabledByUser
            return
        }

        await registerCachedTokenWithHub()
    }

    /// Invoked when ActivityKit vends or rotates a Push-to-Start token for remote Live Activity creation.
    public func handlePushToStartToken(_ hexToken: String) async {
        let normalized = hexToken.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !normalized.isEmpty else { return }
        pushToStartTokenHex = normalized
        preferenceStore.saveCachedPushToStartToken(normalized)

        guard store.isHubConfigured else {
            return
        }
        areLiveActivitiesSupportedBySystem = liveActivityController.areLiveActivitiesEnabled()
        guard liveActivitiesEnabled || isPushEnabledByUser else {
            return
        }
        await registerCachedTokenWithHub()
    }

    /// Invoked when ActivityKit vends or rotates a per-activity push update token.
    public func handleActivityPushToken(activityId: String, hexToken: String) async {
        let normalized = hexToken.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !normalized.isEmpty else { return }
        activeLiveActivityId = activityId
        activeLiveActivityPushTokenHex = normalized

        guard store.isHubConfigured, liveActivitiesEnabled else {
            return
        }
        await registerActivityPushTokenWithHub(activityId: activityId, hexToken: normalized)
    }

    /// Invoked from `UIApplicationDelegate.didFailToRegisterForRemoteNotificationsWithError`.
    /// Degrades cleanly (e.g. on iOS Simulator or unsigned builds) without blocking pairing or in-app approval.
    public func handleDidFailToRegisterForRemoteNotifications(error: Error) {
        guard store.isHubConfigured else {
            registrationStatus = .unpaired
            return
        }
        guard isPushEnabledByUser else {
            registrationStatus = .disabledByUser
            return
        }
        registrationStatus = .degraded(reason: error.localizedDescription)
    }

    /// Called immediately after `store.enrollHub(...)` succeeds so the paired Hub starts receiving the device token.
    public func handleHubPaired() async {
        lastSyncedDeviceSignature = nil
        lastSyncedActivityTokenSignature = nil
        areLiveActivitiesSupportedBySystem = liveActivityController.areLiveActivitiesEnabled()
        guard store.isHubConfigured else {
            registrationStatus = .unpaired
            return
        }
        guard shouldMaintainHubDeviceRegistration else {
            registrationStatus = .disabledByUser
            return
        }
        if isPushEnabledByUser {
            await requestPermissionIfNeededAndRegister()
            if deviceTokenHex == nil && liveActivitiesEnabled && areLiveActivitiesSupportedBySystem && pushToStartTokenHex != nil {
                await registerCachedTokenWithHub()
            }
        } else if deviceTokenHex != nil || pushToStartTokenHex != nil {
            await registerCachedTokenWithHub()
        }
        await reconcileLiveActivityOnForeground()
    }

    /// Toggles device notifications (`notificationsEnabled`).
    /// Updates state optimistically and serializes Hub sync requests so rapid flips converge cleanly.
    public func setPushEnabled(_ enabled: Bool) async {
        isPushEnabledByUser = enabled
        preferenceStore.savePushEnabled(enabled)
        areLiveActivitiesSupportedBySystem = liveActivityController.areLiveActivitiesEnabled()

        guard store.isHubConfigured else {
            registrationStatus = .unpaired
            return
        }

        await enqueueSerializedPreferenceSync { [weak self] in
            guard let self, self.store.isHubConfigured else { return }
            self.areLiveActivitiesSupportedBySystem = self.liveActivityController.areLiveActivitiesEnabled()

            if self.isPushEnabledByUser {
                await self.requestPermissionIfNeededAndRegister()
                if self.deviceTokenHex != nil {
                    await self.registerCachedTokenWithHub()
                } else if self.liveActivitiesEnabled && self.areLiveActivitiesSupportedBySystem && self.pushToStartTokenHex != nil {
                    await self.registerCachedTokenWithHub(force: true)
                }
            } else if self.liveActivitiesEnabled && self.areLiveActivitiesSupportedBySystem {
                await self.registerCachedTokenWithHub(force: true)
            } else {
                if self.pushToStartTokenHex != nil {
                    await self.registerCachedTokenWithHub(force: true, allowPreferencesOnly: true)
                }
                if self.deviceTokenHex != nil {
                    await self.unregisterSpecificDeviceTokenBestEffort()
                }
                self.lastSyncedDeviceSignature = nil
                self.hubApnsEnabled = nil
                self.registrationStatus = .disabledByUser
            }
        }
    }

    /// Toggles `onlyWhenNeeded` (silences routine turn completion pushes while keeping approvals, questions, and failures).
    public func setOnlyWhenNeeded(_ enabled: Bool) async {
        onlyWhenNeeded = enabled
        preferenceStore.saveOnlyWhenNeeded(enabled)

        guard store.isHubConfigured else {
            return
        }

        await enqueueSerializedPreferenceSync { [weak self] in
            guard let self, self.store.isHubConfigured else { return }
            guard self.shouldMaintainHubDeviceRegistration,
                  self.deviceTokenHex != nil || self.pushToStartTokenHex != nil else {
                return
            }
            await self.registerCachedTokenWithHub(force: true)
        }
    }

    /// Toggles `liveActivitiesEnabled`. Turning OFF immediately updates state optimistically,
    /// ends all local Live Activities, unregisters the active Live Activity push token from Hub,
    /// and syncs `liveActivitiesEnabled: false` to Hub even when `deviceToken` is absent or `设备通知` is off.
    public func setLiveActivitiesEnabled(_ enabled: Bool) async {
        liveActivitiesEnabled = enabled
        preferenceStore.saveLiveActivitiesEnabled(enabled)
        areLiveActivitiesSupportedBySystem = liveActivityController.areLiveActivitiesEnabled()

        await enqueueSerializedPreferenceSync { [weak self] in
            guard let self else { return }
            self.areLiveActivitiesSupportedBySystem = self.liveActivityController.areLiveActivitiesEnabled()

            if !self.liveActivitiesEnabled {
                let previousToken = self.activeLiveActivityPushTokenHex
                let previousId = self.activeLiveActivityId
                await self.liveActivityController.endAllActivities()
                self.activeLiveActivityId = nil
                self.activeLiveActivityPushTokenHex = nil
                self.lastSyncedActivityTokenSignature = nil

                if self.store.isHubConfigured {
                    _ = try? await self.httpClient.unregisterLiveActivityToken(previousToken, activityId: previousId)
                    await self.registerCachedTokenWithHub(force: true, allowPreferencesOnly: true)
                    if !self.isPushEnabledByUser {
                        self.registrationStatus = .disabledByUser
                    }
                } else {
                    self.registrationStatus = .unpaired
                }
                return
            }

            guard self.store.isHubConfigured else {
                self.registrationStatus = .unpaired
                return
            }
            await self.registerCachedTokenWithHub(force: true, allowPreferencesOnly: true)
            await self.reconcileLiveActivityOnForeground()
        }
    }

    /// Reconciles Live Activity state and retries unsynced tokens when the app enters foreground `.active`.
    public func reconcileLiveActivityOnForeground() async {
        startLiveActivityObservationIfNeeded()
        areLiveActivitiesSupportedBySystem = liveActivityController.areLiveActivitiesEnabled()
        await liveActivityController.dismissEndedActivities()

        guard store.isHubConfigured else {
            return
        }

        // Retry device / push-to-start / preference registration if previously failed or stale
        if shouldMaintainHubDeviceRegistration,
           deviceTokenHex != nil || pushToStartTokenHex != nil {
            await registerCachedTokenWithHub()
        }

        guard liveActivitiesEnabled else {
            if !liveActivityController.activeActivityIds().isEmpty {
                let previousToken = activeLiveActivityPushTokenHex
                let previousId = activeLiveActivityId
                await liveActivityController.endAllActivities()
                activeLiveActivityId = nil
                activeLiveActivityPushTokenHex = nil
                lastSyncedActivityTokenSignature = nil
                _ = try? await httpClient.unregisterLiveActivityToken(previousToken, activityId: previousId)
            }
            return
        }

        guard areLiveActivitiesSupportedBySystem else {
            return
        }

        // Retry any existing active Live Activity push token first
        let currentActiveIds = liveActivityController.activeActivityIds()
        if let existingId = currentActiveIds.first {
            activeLiveActivityId = existingId
            if let token = liveActivityController.pushToken(for: existingId) {
                activeLiveActivityPushTokenHex = token
                await registerActivityPushTokenWithHub(activityId: existingId, hexToken: token)
            }
        }

        do {
            let snapshot = try await httpClient.fetchActivitySnapshot()
            if hubApnsEnabled == nil {
                hubApnsEnabled = snapshot.apnsEnabled
            }
            let activeIds = liveActivityController.activeActivityIds()
            let propsJson = KotoLiveActivityPresentationModel.encodeProps(snapshot.aggregate)
            let staleDate = Self.recommendedStaleDate(for: snapshot.aggregate)

            if snapshot.aggregate.activeCount > 0 && activeIds.isEmpty, let propsJson {
                if let startedId = await liveActivityController.startActivity(
                    propsJson: propsJson,
                    staleDate: staleDate
                ) {
                    activeLiveActivityId = startedId
                    if let token = liveActivityController.pushToken(for: startedId) {
                        activeLiveActivityPushTokenHex = token
                        await registerActivityPushTokenWithHub(activityId: startedId, hexToken: token)
                    }
                }
            } else if let existingId = activeIds.first,
                      let propsJson,
                      snapshot.aggregate.activeCount > 0 || !snapshot.aggregate.activities.isEmpty {
                await liveActivityController.updateActivity(
                    activityId: existingId,
                    propsJson: propsJson,
                    staleDate: staleDate
                )
            }
        } catch {
            // Graceful degradation: foreground reconcile never throws or disrupts UX
        }
    }

    /// Non-blocking local fallback arming called when sending a Coding Session message from iOS.
    /// Starts a single global Live Activity immediately if none exists so updates attach seamlessly.
    public func armLiveActivityForLocalWork(
        title: String,
        projectName: String?,
        sessionId: String
    ) async {
        startLiveActivityObservationIfNeeded()
        areLiveActivitiesSupportedBySystem = liveActivityController.areLiveActivitiesEnabled()

        guard store.isHubConfigured, liveActivitiesEnabled, areLiveActivitiesSupportedBySystem else {
            return
        }

        let nowIso = ISO8601DateFormatter().string(from: Date())
        let trimmedTitle = title.trimmingCharacters(in: .whitespacesAndNewlines)
        let trimmedProject = projectName?.trimmingCharacters(in: .whitespacesAndNewlines)
        let displayTitle: String
        if !trimmedTitle.isEmpty {
            displayTitle = trimmedTitle
        } else if let trimmedProject, !trimmedProject.isEmpty {
            displayTitle = trimmedProject
        } else {
            displayTitle = "会话"
        }

        let encodedSessionId = sessionId.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? sessionId
        let session = store.sessionsById[sessionId]
        let row = KotoApnsActivityRow(
            rowKey: "session:\(sessionId)",
            kind: .codingSession,
            machineId: session?.machineId ?? "remote",
            machineName: session.flatMap { store.machinesById[$0.machineId]?.name },
            projectId: session?.projectId,
            projectName: trimmedProject?.isEmpty == false ? trimmedProject : nil,
            sessionId: sessionId,
            title: displayTitle,
            phase: .starting,
            statusLabel: KotoLiveActivityPresentationModel.statusLabel(for: .starting),
            updatedAt: nowIso,
            deepLink: "koto://session/\(encodedSessionId)"
        )
        let existingId = liveActivityController.activeActivityIds().first
        let previous = existingId.flatMap { liveActivityController.currentProps(for: $0) }
            .flatMap(KotoLiveActivityPresentationModel.decodeProps)
        let rows = previous?.activities ?? []
        let sameSession = rows.first { $0.sessionId == sessionId }
        let alreadyActive = sameSession.map {
            [.running, .starting, .waitingForApproval, .waitingForInput].contains($0.phase)
        } ?? false
        // Keep attention and running rows intact when steering or queueing another prompt.
        let merged = alreadyActive ? rows : [row] + rows.filter { $0.sessionId != sessionId }
        let aggregate = KotoApnsActivityAggregateState(
            activeCount: (previous?.activeCount ?? 0) + (alreadyActive ? 0 : 1),
            updatedAt: nowIso,
            activities: Array(merged.prefix(KotoLiveActivityDefaults.maxBannerRows))
        )
        guard let propsJson = KotoLiveActivityPresentationModel.encodeProps(aggregate) else {
            return
        }

        let staleDate = Date().addingTimeInterval(KotoLiveActivityDefaults.runningStaleIntervalSeconds)
        if let existingId {
            if !alreadyActive {
                await liveActivityController.updateActivity(
                    activityId: existingId, propsJson: propsJson, staleDate: staleDate
                )
            }
            activeLiveActivityId = existingId
            if let token = liveActivityController.pushToken(for: existingId) {
                activeLiveActivityPushTokenHex = token
                await registerActivityPushTokenWithHub(activityId: existingId, hexToken: token)
            }
            return
        }

        if let startedId = await liveActivityController.startActivity(
            propsJson: propsJson,
            staleDate: staleDate
        ) {
            activeLiveActivityId = startedId
            if let token = liveActivityController.pushToken(for: startedId) {
                activeLiveActivityPushTokenHex = token
                await registerActivityPushTokenWithHub(activityId: startedId, hexToken: token)
            }
        }
    }

    /// MUST be called BEFORE `store.unpairHub()` clears Keychain credentials so Hub receives
    /// authenticated unregister calls for both Live Activity and APNs Device tokens.
    public func prepareForHubUnpair() async {
        let previousActivityToken = activeLiveActivityPushTokenHex
        let previousActivityId = activeLiveActivityId
        let hadLiveActivity = previousActivityToken != nil
            || previousActivityId != nil
            || lastSyncedActivityTokenSignature != nil
            || !liveActivityController.activeActivityIds().isEmpty
        await liveActivityController.endAllActivities()
        activeLiveActivityId = nil
        activeLiveActivityPushTokenHex = nil
        lastSyncedActivityTokenSignature = nil
        lastSyncedDeviceSignature = nil

        if store.isHubConfigured {
            if hadLiveActivity {
                _ = try? await httpClient.unregisterLiveActivityToken(
                    previousActivityToken,
                    activityId: previousActivityId
                )
            }
            await unregisterAllDeviceRegistrationsBestEffort()
        }
        hubApnsEnabled = nil
        registrationStatus = .unpaired
        clearFocusedApproval()
    }

    // MARK: - Foreground Session Suppression & Turn Notification Routing

    /// Updates which session the user is actively viewing in the foreground so same-session
    /// turn completion/failure banners are suppressed while all other notifications still appear.
    public func setFocusedSession(
        kind: KotoApnsTurnNotificationSessionKind?,
        sessionId: String?
    ) {
        let trimmed = sessionId?.trimmingCharacters(in: .whitespacesAndNewlines)
        if let kind, let trimmed, !trimmed.isEmpty {
            activeFocusedSessionKind = kind
            activeFocusedSessionId = trimmed
        } else {
            activeFocusedSessionKind = nil
            activeFocusedSessionId = nil
        }
    }

    public func shouldSuppressForegroundBanner(for payload: KotoApnsTurnNotificationPayload) -> Bool {
        guard KotoNotificationDeepLink.parse(payload.deepLink) != .sessionsList,
              let focusedKind = activeFocusedSessionKind,
              let focusedId = activeFocusedSessionId else {
            return false
        }
        return focusedKind == payload.sessionKind && focusedId == payload.sessionId
    }

    public func shouldSuppressForegroundBanner(for payload: KotoApnsApprovalNotificationPayload) -> Bool {
        if payload.action == .withdraw {
            return true
        }
        guard let focused = activeFocusedTarget else {
            return false
        }
        return focused.kind == payload.kind && focused.approvalId == payload.approvalId
    }

    @discardableResult
    public func handleNotificationAction(
        actionIdentifier: String,
        payload: KotoApnsNotificationPayload,
        clientActionId: String = UUID().uuidString
    ) async -> ApnsNotificationActionOutcome {
        switch payload {
        case .approval(let approvalPayload):
            return await handleNotificationAction(
                actionIdentifier: actionIdentifier,
                payload: approvalPayload,
                clientActionId: clientActionId
            )
        case .turn(let turnPayload):
            guard actionIdentifier == KotoApnsConstants.defaultNotificationTapActionIdentifier else {
                return .ignored
            }
            // Grouped notifications carry the first session ID for compatibility.
            if KotoNotificationDeepLink.parse(turnPayload.deepLink) == .sessionsList
                || (turnPayload.sessionKind != .coding && turnPayload.sessionKind != .mind) {
                onOpenSessionForNotification?(.sessionsList)
                return .openedSessionsList
            }
            onOpenSessionForNotification?(turnPayload.sessionKind == .mind
                ? .mindSession(sessionId: turnPayload.sessionId)
                : .codingSession(sessionId: turnPayload.sessionId))
            return .openedSession(
                sessionKind: turnPayload.sessionKind,
                sessionId: turnPayload.sessionId,
                deepLink: turnPayload.deepLink
            )
        }
    }

    private func enqueueSerializedPreferenceSync(
        _ operation: @escaping @MainActor () async -> Void
    ) async {
        preferenceSyncSequence &+= 1
        let sequence = preferenceSyncSequence
        let previous = preferenceSyncTail
        isMutatingPushPreference = true

        let task = Task { @MainActor in
            await previous?.value
            await operation()
        }
        preferenceSyncTail = task
        await task.value

        if preferenceSyncSequence == sequence {
            preferenceSyncTail = nil
            isMutatingPushPreference = false
        }
    }

    private func registerCachedTokenWithHub(
        force: Bool = false,
        allowPreferencesOnly: Bool = false
    ) async {
        guard store.isHubConfigured else {
            return
        }
        if !allowPreferencesOnly {
            guard shouldMaintainHubDeviceRegistration,
                  deviceTokenHex != nil || pushToStartTokenHex != nil else {
                return
            }
        }
        let token = deviceTokenHex
        let signature = DeviceSyncSignature(
            deviceToken: token,
            pushToStartToken: pushToStartTokenHex,
            preferences: currentPreferences
        )
        if !force && lastSyncedDeviceSignature == signature {
            return
        }

        if token != nil && isPushEnabledByUser {
            registrationStatus = .registering
        }
        do {
            let result = try await httpClient.registerDeviceToken(
                token,
                environment: environment,
                bundleId: bundleId,
                appVersion: appVersion,
                pushToStartToken: pushToStartTokenHex,
                preferences: currentPreferences
            )
            lastSyncedDeviceSignature = signature
            hubApnsEnabled = result.apnsEnabled
            if let token, isPushEnabledByUser {
                registrationStatus = .registered(
                    apnsEnabledOnHub: result.apnsEnabled,
                    environment: result.registration.environment,
                    deviceTokenPrefix: String(token.prefix(12))
                )
            } else if !isPushEnabledByUser {
                registrationStatus = .disabledByUser
            }
        } catch {
            // Graceful degradation: leave lastSyncedDeviceSignature nil/stale so next foreground retries
            if token != nil && isPushEnabledByUser {
                registrationStatus = .degraded(reason: error.localizedDescription)
            }
        }
    }

    private func registerActivityPushTokenWithHub(
        activityId: String?,
        hexToken: String,
        force: Bool = false
    ) async {
        guard store.isHubConfigured, liveActivitiesEnabled else {
            return
        }
        let signature = ActivityTokenSyncSignature(
            activityId: activityId,
            activityPushToken: hexToken
        )
        if !force && lastSyncedActivityTokenSignature == signature {
            return
        }
        do {
            let result = try await httpClient.registerLiveActivityToken(
                hexToken,
                activityId: activityId,
                environment: environment,
                bundleId: bundleId
            )
            lastSyncedActivityTokenSignature = signature
            if hubApnsEnabled == nil {
                hubApnsEnabled = result.apnsEnabled
            }
        } catch {
            // Keep signature unsynced so foreground reconcile retries automatically
        }
    }

    private static func recommendedStaleDate(for aggregate: KotoApnsActivityAggregateState) -> Date {
        let hasRunning = aggregate.activities.contains {
            $0.phase == .running || $0.phase == .starting
        }
        let interval = hasRunning
            ? KotoLiveActivityDefaults.runningStaleIntervalSeconds
            : KotoLiveActivityDefaults.waitingOrTerminalStaleIntervalSeconds
        return Date().addingTimeInterval(interval)
    }

    private func unregisterSpecificDeviceTokenBestEffort() async {
        _ = try? await httpClient.unregisterDeviceToken(deviceTokenHex)
    }

    private func unregisterAllDeviceRegistrationsBestEffort() async {
        _ = try? await httpClient.unregisterDeviceToken(nil)
    }

    // MARK: - Silent Withdrawal Push Handling (`action == "withdraw"`)

    /// Processes a remote APNs notification payload delivered in background or foreground.
    ///
    /// When `payload.action == .withdraw`, removes delivered banners matching `apns-collapse-id`
    /// (and/or `approvalId`) from Notification Center and reconciles `KotoStore` cleanly.
    @discardableResult
    public func handleRemoteNotificationPayload(
        _ payload: KotoApnsApprovalNotificationPayload
    ) async -> Bool {
        if payload.action == .withdraw {
            await removeDeliveredApprovalNotifications(
                collapseId: payload.collapseId,
                approvalId: payload.approvalId
            )
            store.ingestApnsWithdrawalPayload(payload)

            // If user is currently viewing a focused pending snapshot for this approval, reflect terminal status
            if case .snapshotReady(let current) = focusedApprovalWakePhase,
               current.kind == payload.kind,
               current.approvalId == payload.approvalId,
               current.status == .pending,
               payload.status != .pending {
                focusedApprovalWakePhase = .snapshotReady(
                    KotoApprovalSnapshotResponse(
                        kind: current.kind,
                        approvalId: current.approvalId,
                        status: payload.status,
                        collapseId: current.collapseId,
                        remainingTtlMs: 0,
                        expiresAt: current.expiresAt,
                        machineId: current.machineId,
                        machineName: current.machineName,
                        machineStatus: current.machineStatus,
                        machineOnline: current.machineOnline,
                        projectId: current.projectId,
                        projectName: current.projectName,
                        sessionId: current.sessionId,
                        sessionTitle: current.sessionTitle,
                        dispatchProposal: store.dispatchProposalsById[current.approvalId] ?? current.dispatchProposal,
                        runtimeRequest: current.runtimeRequest,
                        epochId: current.epochId,
                        hubSeq: current.hubSeq,
                        fetchedAt: payload.timestamp
                    )
                )
            }
            return true
        }
        return false
    }

    /// Removes every delivered notification banner matching either `apns-collapse-id` or `approvalId`.
    public func removeDeliveredApprovalNotifications(
        collapseId: String,
        approvalId: String
    ) async {
        let delivered = await notificationCenter.deliveredNotifications()
        var identifiersToRemove = Set<String>()
        if !collapseId.isEmpty {
            identifiersToRemove.insert(collapseId)
        }
        for record in delivered {
            if record.identifier == collapseId {
                identifiersToRemove.insert(record.identifier)
                continue
            }
            if let payload = record.payload,
               payload.collapseId == collapseId || payload.approvalId == approvalId {
                identifiersToRemove.insert(record.identifier)
            }
        }
        if !identifiersToRemove.isEmpty {
            await notificationCenter.removeDeliveredNotifications(withIdentifiers: Array(identifiersToRemove))
        }
    }

    // MARK: - Lock-Screen Quick-Decline & Unlock Two-Phase Wake

    /// Handles a user response to an APNs approval notification (`UNUserNotificationCenterDelegate`).
    ///
    /// - `KOTO_ACTION_QUICK_DECLINE`: background 1-RTT `POST /api/v1/approvals/quick-decline`,
    ///   silently converging on `already_resolved` and removing the banner.
    /// - `KOTO_ACTION_OPEN_REVIEW` or default tap: triggers the two-phase fast wake loop.
    /// - Any unknown action identifier: safely ignored (never approves!).
    @discardableResult
    public func handleNotificationAction(
        actionIdentifier: String,
        payload: KotoApnsApprovalNotificationPayload,
        clientActionId: String = UUID().uuidString
    ) async -> ApnsNotificationActionOutcome {
        switch actionIdentifier {
        case KotoApnsConstants.actionQuickDecline:
            return await performQuickDecline(payload: payload, clientActionId: clientActionId)

        case KotoApnsConstants.actionOpenReview,
             KotoApnsConstants.defaultNotificationTapActionIdentifier:
            let target = KotoFocusedApprovalTarget(payload: payload)
            return await wakeForApprovalReview(target: target)

        default:
            return .ignored
        }
    }

    /// Lock-screen 1-RTT `POST /api/v1/approvals/quick-decline` flow.
    /// Never throws; silently converges on `already_resolved` and clears delivered banners.
    @discardableResult
    public func performQuickDecline(
        payload: KotoApnsApprovalNotificationPayload,
        clientActionId: String = UUID().uuidString
    ) async -> ApnsNotificationActionOutcome {
        guard payload.kind == .runtimeRequest || payload.kind == .dispatchProposal else { return .ignored }
        do {
            let response = try await httpClient.quickDecline(
                kind: payload.kind,
                approvalId: payload.approvalId,
                clientActionId: clientActionId,
                sessionId: payload.sessionId,
                machineId: payload.machineId
            )
            await removeDeliveredApprovalNotifications(
                collapseId: response.collapseId,
                approvalId: response.approvalId
            )
            if response.collapseId != payload.collapseId {
                await removeDeliveredApprovalNotifications(
                    collapseId: payload.collapseId,
                    approvalId: payload.approvalId
                )
            }
            store.ingestApprovalQuickDeclineResponse(response)

            switch response.outcome {
            case .declined:
                onQuickDeclineFeedback?("已通过锁屏快捷拒绝该审批")
            case .alreadyResolved:
                onQuickDeclineFeedback?("该审批已在另一台设备处理")
            case .unknown:
                break
            }
            return .quickDeclined(response)
        } catch {
            return .quickDeclineFailed(error.localizedDescription)
        }
    }

    /// Unlock "打开审阅" two-phase fast wake loop (ADR-0008 / Issue #58):
    ///
    /// - **Phase 1 (Instant 1-RTT First Paint)**: Immediately opens/focuses the Approval Sheet on
    ///   `target` and fires `GET /api/v1/approvals/:kind/:id` without waiting for WSS handshake.
    /// - **Phase 2 (Parallel Background Catch-Up)**: Concurrently kicks off Hub WSS reconnect,
    ///   `lastHubSeq` replay, and target Coding Session detail hydration without flickering or
    ///   regressing Phase-1 authoritative state.
    @discardableResult
    public func wakeForApprovalReview(
        target: KotoFocusedApprovalTarget
    ) async -> ApnsNotificationActionOutcome {
        wakeGeneration &+= 1
        let expectedGeneration = wakeGeneration

        activeFocusedTarget = target
        focusedApprovalWakePhase = .loadingSnapshot(target)

        // Frame-1 Sheet focus (no waiting for HTTP or WSS)
        onOpenApprovalSheetForWake?(target)

        // Phase 2 runs in parallel with Phase 1 (never blocks Phase-1 1-RTT snapshot!)
        onTriggerBackgroundCatchUp?(target)

        // Phase 1: 1-RTT direct snapshot fetch
        do {
            let snapshot = try await httpClient.fetchApprovalSnapshot(
                kind: target.kind,
                approvalId: target.approvalId
            )
            guard wakeGeneration == expectedGeneration else {
                return .openedReview(snapshot)
            }
            guard snapshot.kind == target.kind, snapshot.approvalId == target.approvalId else {
                throw KotoCoreError.wire(.init(code: .invalidRequest, message: "请求不匹配", retryable: false))
            }
            store.ingestApprovalSnapshot(snapshot)
            focusedApprovalWakePhase = .snapshotReady(snapshot)

            if snapshot.status != .pending {
                await removeDeliveredApprovalNotifications(
                    collapseId: snapshot.collapseId,
                    approvalId: snapshot.approvalId
                )
            }
            return .openedReview(snapshot)
        } catch {
            if wakeGeneration == expectedGeneration {
                focusedApprovalWakePhase = .failed(target, message: error.localizedDescription)
            }
            return .openedReviewSnapshotFailed(target, error.localizedDescription)
        }
    }

    /// Clears the focused approval banner/highlight (e.g. when user dismisses the Approval Sheet).
    public func clearFocusedApproval() {
        wakeGeneration &+= 1
        activeFocusedTarget = nil
        focusedApprovalWakePhase = .idle
    }
}
