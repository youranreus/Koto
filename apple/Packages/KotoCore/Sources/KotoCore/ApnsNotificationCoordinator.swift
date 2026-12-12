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
/// - Registers ONLY the two approval categories emitted by Hub:
///   `KOTO_APPROVAL_DISPATCH_PROPOSAL` and `KOTO_APPROVAL_RUNTIME_REQUEST`.
/// - Each category exposes STRICTLY TWO actions:
///   1. `KOTO_ACTION_OPEN_REVIEW` ("打开审阅", `[.foreground, .authenticationRequired]`)
///   2. `KOTO_ACTION_QUICK_DECLINE` ("拒绝", `[.destructive]` — background 1-RTT REST only)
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
    func loadCachedDeviceToken() -> String?
    func saveCachedDeviceToken(_ token: String?)
}

public final class UserDefaultsApnsPreferenceStore: ApnsPreferenceStoring, @unchecked Sendable {
    private let defaults: UserDefaults
    private let enabledKey: String
    private let tokenKey: String

    public init(
        defaults: UserDefaults = .standard,
        enabledKey: String = "dev.koto.ios.apns.enabled",
        tokenKey: String = "dev.koto.ios.apns.cachedDeviceToken"
    ) {
        self.defaults = defaults
        self.enabledKey = enabledKey
        self.tokenKey = tokenKey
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
}

public final class InMemoryApnsPreferenceStore: ApnsPreferenceStoring, @unchecked Sendable {
    private let lock = NSLock()
    private var enabled: Bool
    private var token: String?

    public init(isPushEnabled: Bool = true, cachedDeviceToken: String? = nil) {
        self.enabled = isPushEnabled
        self.token = cachedDeviceToken
    }

    public func loadPushEnabled() -> Bool {
        lock.withLock { enabled }
    }

    public func savePushEnabled(_ enabled: Bool) {
        lock.withLock { self.enabled = enabled }
    }

    public func loadCachedDeviceToken() -> String? {
        lock.withLock { token }
    }

    public func saveCachedDeviceToken(_ token: String?) {
        lock.withLock { self.token = token }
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
            return "正在向 Hub 注册设备 Token…"
        case .registered(let apnsEnabledOnHub, _, _):
            return apnsEnabledOnHub
                ? "已注册 · Hub APNs 已启用"
                : "已注册 · Hub 未配置 .p8（端内实时审批可用）"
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
        "\(KotoStore.approvalWatermarkKey(kind: kind, approvalId: approvalId))"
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
    public private(set) var registrationStatus: ApnsRegistrationStatus = .unpaired
    public private(set) var hubApnsEnabled: Bool?
    public private(set) var deviceTokenHex: String?
    public private(set) var isMutatingPushPreference: Bool = false

    public private(set) var activeFocusedTarget: KotoFocusedApprovalTarget?
    public private(set) var focusedApprovalWakePhase: KotoFocusedApprovalWakePhase = .idle

    /// Invoked synchronously on `@MainActor` when the user taps a notification or "打开审阅"
    /// so `KotoIOSRootView` immediately presents/focuses `KotoIOSApprovalSheetView` (Phase 1).
    @ObservationIgnored public var onOpenApprovalSheetForWake: (@MainActor (KotoFocusedApprovalTarget) -> Void)?
    /// Invoked in parallel with Phase 1 to kick off background Hub WSS reconnect, `lastHubSeq`
    /// catch-up, and target Coding Session detail hydration (Phase 2).
    @ObservationIgnored public var onTriggerBackgroundCatchUp: (@MainActor (KotoFocusedApprovalTarget) -> Void)?
    /// Optional lightweight foreground feedback hook after lock-screen or silent quick-decline.
    @ObservationIgnored public var onQuickDeclineFeedback: (@MainActor (String) -> Void)?

    @ObservationIgnored private let notificationCenter: any ApnsNotificationCenterControlling
    @ObservationIgnored private let preferenceStore: any ApnsPreferenceStoring
    @ObservationIgnored private let environment: KotoApnsEnvironment
    @ObservationIgnored private let bundleId: String?
    @ObservationIgnored private let appVersion: String?
    @ObservationIgnored private var hasBootstrapped: Bool = false
    @ObservationIgnored private var wakeGeneration: UInt64 = 0

    public init(
        store: KotoStore,
        httpClient: HubApprovalsHTTPClient,
        notificationCenter: any ApnsNotificationCenterControlling = NoOpApnsNotificationCenterController(),
        preferenceStore: any ApnsPreferenceStoring = UserDefaultsApnsPreferenceStore(),
        environment: KotoApnsEnvironment = KotoApnsConstants.defaultEnvironment,
        bundleId: String? = Bundle.main.bundleIdentifier,
        appVersion: String? = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String
    ) {
        self.store = store
        self.httpClient = httpClient
        self.notificationCenter = notificationCenter
        self.preferenceStore = preferenceStore
        self.environment = environment
        self.bundleId = bundleId
        self.appVersion = appVersion
        self.isPushEnabledByUser = preferenceStore.loadPushEnabled()
        self.deviceTokenHex = preferenceStore.loadCachedDeviceToken()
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

    /// Registers strict Invariant-9 notification categories and synchronizes permission/token state.
    public func bootstrap() async {
        await notificationCenter.registerCategories(KotoApnsNotificationCatalog.categories)
        hasBootstrapped = true
        await refreshAuthorizationStatus()

        guard store.isHubConfigured else {
            registrationStatus = .unpaired
            return
        }
        guard isPushEnabledByUser else {
            registrationStatus = .disabledByUser
            return
        }

        await requestPermissionIfNeededAndRegister()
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
        guard isPushEnabledByUser else {
            registrationStatus = .disabledByUser
            return
        }

        await registerCachedTokenWithHub()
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
        guard store.isHubConfigured else {
            registrationStatus = .unpaired
            return
        }
        guard isPushEnabledByUser else {
            registrationStatus = .disabledByUser
            return
        }
        await requestPermissionIfNeededAndRegister()
    }

    /// Toggles push notifications from Settings. Turning OFF unregisters the APNs token from Hub.
    public func setPushEnabled(_ enabled: Bool) async {
        guard !isMutatingPushPreference else { return }
        isMutatingPushPreference = true
        defer { isMutatingPushPreference = false }

        isPushEnabledByUser = enabled
        preferenceStore.savePushEnabled(enabled)

        guard store.isHubConfigured else {
            registrationStatus = .unpaired
            return
        }

        if enabled {
            await requestPermissionIfNeededAndRegister()
        } else {
            await unregisterFromHubBestEffort()
            hubApnsEnabled = nil
            registrationStatus = .disabledByUser
        }
    }

    /// MUST be called BEFORE `store.unpairHub()` clears Keychain credentials so Hub receives
    /// an authenticated `DELETE /api/v1/apns/devices/:token` (or `/api/v1/apns/devices`).
    public func prepareForHubUnpair() async {
        if store.isHubConfigured {
            await unregisterFromHubBestEffort()
        }
        hubApnsEnabled = nil
        registrationStatus = .unpaired
        clearFocusedApproval()
    }

    private func registerCachedTokenWithHub() async {
        guard store.isHubConfigured, isPushEnabledByUser, let token = deviceTokenHex else {
            return
        }
        registrationStatus = .registering
        do {
            let result = try await httpClient.registerDeviceToken(
                token,
                environment: environment,
                bundleId: bundleId,
                appVersion: appVersion
            )
            hubApnsEnabled = result.apnsEnabled
            registrationStatus = .registered(
                apnsEnabledOnHub: result.apnsEnabled,
                environment: result.registration.environment,
                deviceTokenPrefix: String(token.prefix(12))
            )
        } catch {
            // Graceful degradation: never throw or block in-app realtime approvals
            registrationStatus = .degraded(reason: error.localizedDescription)
        }
    }

    private func unregisterFromHubBestEffort() async {
        _ = try? await httpClient.unregisterDeviceToken(deviceTokenHex)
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
