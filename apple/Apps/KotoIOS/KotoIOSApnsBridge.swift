#if canImport(ActivityKit)
import ActivityKit
#endif
import Foundation
import KotoCore
import KotoProtocol
import UIKit
@preconcurrency import UserNotifications

#if canImport(ActivityKit)
/// Production `ActivityKit` adapter bridging `KotoCore`'s `LiveActivityControlling` seam to iOS 26.
final class ActivityKitLiveActivityController: LiveActivityControlling, @unchecked Sendable {
    private let lock = NSLock()
    private var pushToStartTask: Task<Void, Never>?
    private var activityUpdatesTask: Task<Void, Never>?
    private var tokenTasksByActivityId: [String: Task<Void, Never>] = [:]
    private var activityPushHandler: (@Sendable (String, String) -> Void)?

    deinit {
        lock.withLock {
            pushToStartTask?.cancel()
            activityUpdatesTask?.cancel()
            for task in tokenTasksByActivityId.values {
                task.cancel()
            }
            tokenTasksByActivityId.removeAll()
        }
    }

    func areLiveActivitiesEnabled() -> Bool {
        ActivityAuthorizationInfo().areActivitiesEnabled
    }

    func observePushToStartTokens(_ handler: @escaping @Sendable (String) -> Void) {
        if let existingData = Activity<KotoAgentActivityAttributes>.pushToStartToken {
            let hex = KotoApnsConstants.hexString(fromDeviceTokenData: existingData)
            if !hex.isEmpty {
                handler(hex)
            }
        }

        let task = Task {
            for await tokenData in Activity<KotoAgentActivityAttributes>.pushToStartTokenUpdates {
                if Task.isCancelled { break }
                let hex = KotoApnsConstants.hexString(fromDeviceTokenData: tokenData)
                if !hex.isEmpty {
                    handler(hex)
                }
            }
        }
        lock.withLock {
            pushToStartTask?.cancel()
            pushToStartTask = task
        }
    }

    func observeActivityPushTokens(_ handler: @escaping @Sendable (String, String) -> Void) {
        lock.withLock {
            activityPushHandler = handler
        }

        for activity in Activity<KotoAgentActivityAttributes>.activities {
            attachTokenObserver(for: activity)
        }

        let updatesTask = Task { [weak self] in
            for await activity in Activity<KotoAgentActivityAttributes>.activityUpdates {
                if Task.isCancelled { break }
                self?.attachTokenObserver(for: activity)
            }
        }
        lock.withLock {
            activityUpdatesTask?.cancel()
            activityUpdatesTask = updatesTask
        }
    }

    func activeActivityIds() -> [String] {
        Activity<KotoAgentActivityAttributes>.activities
            .filter { $0.activityState == .active || $0.activityState == .stale }
            .map(\.id)
    }

    func currentProps(for activityId: String) -> String? {
        Activity<KotoAgentActivityAttributes>.activities.first { $0.id == activityId }?.content.state.props
    }

    func pushToken(for activityId: String) -> String? {
        guard let activity = Activity<KotoAgentActivityAttributes>.activities.first(where: { $0.id == activityId }),
              let tokenData = activity.pushToken else {
            return nil
        }
        let hex = KotoApnsConstants.hexString(fromDeviceTokenData: tokenData)
        return hex.isEmpty ? nil : hex
    }

    func startActivity(propsJson: String, staleDate: Date?) async -> String? {
        guard areLiveActivitiesEnabled() else { return nil }
        let attributes = KotoAgentActivityAttributes(url: KotoLiveActivityDefaults.defaultURL)
        let content = ActivityContent(
            state: KotoAgentActivityAttributes.ContentState(props: propsJson),
            staleDate: staleDate
        )
        do {
            let activity = try Activity<KotoAgentActivityAttributes>.request(
                attributes: attributes,
                content: content,
                pushType: .token
            )
            attachTokenObserver(for: activity)
            return activity.id
        } catch {
            return nil
        }
    }

    func updateActivity(activityId: String, propsJson: String, staleDate: Date?) async {
        guard let activity = Activity<KotoAgentActivityAttributes>.activities.first(where: { $0.id == activityId }) else {
            return
        }
        let content = ActivityContent(
            state: KotoAgentActivityAttributes.ContentState(props: propsJson),
            staleDate: staleDate
        )
        await activity.update(content)
    }

    func endAllActivities() async {
        for activity in Activity<KotoAgentActivityAttributes>.activities {
            await activity.end(nil, dismissalPolicy: .immediate)
            removeTokenObserver(for: activity.id)
        }
    }

    func dismissEndedActivities() async {
        for activity in Activity<KotoAgentActivityAttributes>.activities where activity.activityState == .ended {
            await activity.end(nil, dismissalPolicy: .immediate)
            removeTokenObserver(for: activity.id)
        }
    }

    private func attachTokenObserver(for activity: Activity<KotoAgentActivityAttributes>) {
        let activityId = activity.id
        let existingData = activity.pushToken
        let shouldStartTask: Bool = lock.withLock {
            if tokenTasksByActivityId[activityId] != nil {
                return false
            }
            return activityPushHandler != nil
        }

        if let existingData {
            let hex = KotoApnsConstants.hexString(fromDeviceTokenData: existingData)
            if !hex.isEmpty {
                let currentHandler = lock.withLock { activityPushHandler }
                currentHandler?(activityId, hex)
            }
        }

        guard shouldStartTask else { return }

        let task = Task { [weak self] in
            guard let target = Activity<KotoAgentActivityAttributes>.activities.first(where: { $0.id == activityId }) else {
                self?.removeTokenObserver(for: activityId)
                return
            }
            for await tokenData in target.pushTokenUpdates {
                if Task.isCancelled { break }
                let hex = KotoApnsConstants.hexString(fromDeviceTokenData: tokenData)
                guard !hex.isEmpty else { continue }
                let currentHandler = self?.lock.withLock { self?.activityPushHandler }
                currentHandler?(activityId, hex)
            }
            self?.removeTokenObserver(for: activityId)
        }
        lock.withLock {
            tokenTasksByActivityId[activityId] = task
        }
    }

    private func removeTokenObserver(for activityId: String) {
        lock.withLock {
            tokenTasksByActivityId.removeValue(forKey: activityId)?.cancel()
        }
    }
}
#endif

/// Production `UNUserNotificationCenter` + `UIApplication.registerForRemoteNotifications()` adapter
/// bridging `KotoCore`'s testable `ApnsNotificationCenterControlling` protocol to iOS 26.
final class UserNotificationCenterAdapter: ApnsNotificationCenterControlling, Sendable {
    func registerCategories(_ categories: [KotoApnsNotificationCategorySpec]) async {
        let mapped = Set(categories.map { Self.makeUNCategory(from: $0) })
        UNUserNotificationCenter.current().setNotificationCategories(mapped)
    }

    func authorizationStatus() async -> ApnsAuthorizationStatus {
        let settings = await UNUserNotificationCenter.current().notificationSettings()
        switch settings.authorizationStatus {
        case .notDetermined:
            return .notDetermined
        case .denied:
            return .denied
        case .authorized:
            return .authorized
        case .provisional:
            return .provisional
        case .ephemeral:
            return .ephemeral
        @unknown default:
            return .unavailable
        }
    }

    func requestAuthorization() async throws -> Bool {
        try await UNUserNotificationCenter.current().requestAuthorization(
            options: [.alert, .badge, .sound]
        )
    }

    func registerForRemoteNotifications() async {
        await MainActor.run {
            UIApplication.shared.registerForRemoteNotifications()
        }
    }

    func deliveredNotifications() async -> [ApnsDeliveredNotificationRecord] {
        let notifications = await UNUserNotificationCenter.current().deliveredNotifications()
        return notifications.map { notification in
            let content = notification.request.content
            return ApnsDeliveredNotificationRecord(
                identifier: notification.request.identifier,
                threadIdentifier: content.threadIdentifier.isEmpty ? nil : content.threadIdentifier,
                payload: KotoApnsPayloadParser.parse(userInfo: content.userInfo)
            )
        }
    }

    func removeDeliveredNotifications(withIdentifiers identifiers: [String]) async {
        guard !identifiers.isEmpty else { return }
        UNUserNotificationCenter.current().removeDeliveredNotifications(withIdentifiers: identifiers)
    }

    /// Removes delivered notifications matching `collapseId` or `approvalId` directly via
    /// `UNUserNotificationCenter.current()`, used when a background silent withdrawal wakes
    /// the app before SwiftUI attaches `ApnsNotificationCoordinator`.
    static func removeDeliveredApprovalNotifications(
        collapseId: String,
        approvalId: String
    ) async {
        let center = UNUserNotificationCenter.current()
        let delivered = await center.deliveredNotifications()
        var identifiersToRemove = Set<String>()
        if !collapseId.isEmpty {
            identifiersToRemove.insert(collapseId)
        }
        for notification in delivered {
            let identifier = notification.request.identifier
            if identifier == collapseId {
                identifiersToRemove.insert(identifier)
                continue
            }
            if let parsed = KotoApnsPayloadParser.parse(userInfo: notification.request.content.userInfo),
               parsed.collapseId == collapseId || parsed.approvalId == approvalId {
                identifiersToRemove.insert(identifier)
            }
        }
        if !identifiersToRemove.isEmpty {
            center.removeDeliveredNotifications(withIdentifiers: Array(identifiersToRemove))
        }
    }

    static func makeUNCategory(from spec: KotoApnsNotificationCategorySpec) -> UNNotificationCategory {
        let actions = spec.actions.map { actionSpec -> UNNotificationAction in
            var options: UNNotificationActionOptions = []
            if actionSpec.options.contains(.authenticationRequired) {
                options.insert(.authenticationRequired)
            }
            if actionSpec.options.contains(.destructive) {
                options.insert(.destructive)
            }
            if actionSpec.options.contains(.foreground) {
                options.insert(.foreground)
            }
            return UNNotificationAction(
                identifier: actionSpec.identifier,
                title: actionSpec.title,
                options: options
            )
        }
        return UNNotificationCategory(
            identifier: spec.identifier,
            actions: actions,
            intentIdentifiers: [],
            options: []
        )
    }
}

/// Coordinates cold-launch buffering between `KotoIOSAppDelegate` and SwiftUI's `ApnsNotificationCoordinator`
/// so notification taps, background quick-declines, silent withdrawals, and APNs tokens delivered during
/// app startup are never dropped before `KotoIOSApp.init()` attaches the coordinator.
@MainActor
final class KotoIOSApnsBridgeRegistry {
    static let shared = KotoIOSApnsBridgeRegistry()

    private struct PendingAction {
        let actionIdentifier: String
        let payload: KotoApnsNotificationPayload
        let completion: CheckedContinuation<Void, Never>?
    }

    private weak var coordinator: ApnsNotificationCoordinator?
    private var pendingDeviceTokenData: Data?
    private var pendingRegistrationError: Error?
    private var pendingSilentPayloads: [KotoApnsApprovalNotificationPayload] = []
    private var pendingActions: [PendingAction] = []

    private init() {}

    func attach(_ coordinator: ApnsNotificationCoordinator) {
        self.coordinator = coordinator

        let tokenData = pendingDeviceTokenData
        pendingDeviceTokenData = nil
        let regError = pendingRegistrationError
        pendingRegistrationError = nil
        let silentPayloads = pendingSilentPayloads
        pendingSilentPayloads.removeAll()
        let actions = pendingActions
        pendingActions.removeAll()

        if let tokenData {
            Task { @MainActor in
                await coordinator.handleDidRegisterForRemoteNotifications(deviceTokenData: tokenData)
            }
        } else if let regError {
            coordinator.handleDidFailToRegisterForRemoteNotifications(error: regError)
        }

        if !silentPayloads.isEmpty {
            Task { @MainActor in
                for payload in silentPayloads {
                    _ = await coordinator.handleRemoteNotificationPayload(payload)
                }
            }
        }

        if !actions.isEmpty {
            Task { @MainActor in
                for item in actions {
                    _ = await coordinator.handleNotificationAction(
                        actionIdentifier: item.actionIdentifier,
                        payload: item.payload
                    )
                    item.completion?.resume()
                }
            }
        }
    }

    func deliverDeviceToken(_ data: Data) {
        if let coordinator {
            Task { @MainActor in
                await coordinator.handleDidRegisterForRemoteNotifications(deviceTokenData: data)
            }
        } else {
            pendingDeviceTokenData = data
            pendingRegistrationError = nil
        }
    }

    func deliverRegistrationError(_ error: Error) {
        if let coordinator {
            coordinator.handleDidFailToRegisterForRemoteNotifications(error: error)
        } else {
            pendingRegistrationError = error
        }
    }

    func deliverRemotePayload(_ payload: KotoApnsApprovalNotificationPayload) async -> Bool {
        if let coordinator {
            return await coordinator.handleRemoteNotificationPayload(payload)
        }
        pendingSilentPayloads.append(payload)
        if payload.action == .withdraw {
            // Remove stale lock-screen / Notification Center banners immediately during
            // background-only wake BEFORE UIKit's completionHandler(.newData) fires, while
            // keeping the payload buffered for KotoStore reconciliation once coordinator attaches.
            await UserNotificationCenterAdapter.removeDeliveredApprovalNotifications(
                collapseId: payload.collapseId,
                approvalId: payload.approvalId
            )
            return true
        }
        return false
    }

    func deliverNotificationAction(
        actionIdentifier: String,
        payload: KotoApnsNotificationPayload
    ) async {
        if let coordinator {
            _ = await coordinator.handleNotificationAction(
                actionIdentifier: actionIdentifier,
                payload: payload
            )
            return
        }
        await withCheckedContinuation { continuation in
            pendingActions.append(
                PendingAction(
                    actionIdentifier: actionIdentifier,
                    payload: payload,
                    completion: continuation
                )
            )
        }
    }

    func shouldSuppressForegroundBanner(for payload: KotoApnsNotificationPayload) -> Bool {
        switch payload {
        case .approval(let approval):
            if approval.action == .withdraw {
                return true
            }
            return coordinator?.shouldSuppressForegroundBanner(for: approval) ?? false
        case .turn(let turn):
            return coordinator?.shouldSuppressForegroundBanner(for: turn) ?? false
        }
    }
}

/// UIKit AppDelegate wired via `@UIApplicationDelegateAdaptor` in `KotoIOSApp` to receive
/// APNs device tokens, silent `apns-collapse-id` withdrawal pushes, lock-screen 1-RTT quick-decline
/// actions, and unlock "打开审阅" two-phase wake actions.
final class KotoIOSAppDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    func application(
        _ application: UIApplication,
        didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
    ) -> Bool {
        let center = UNUserNotificationCenter.current()
        center.delegate = self
        let categories = Set(
            KotoApnsNotificationCatalog.categories.map { UserNotificationCenterAdapter.makeUNCategory(from: $0) }
        )
        center.setNotificationCategories(categories)
        return true
    }

    func application(
        _ application: UIApplication,
        didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data
    ) {
        Task { @MainActor in
            KotoIOSApnsBridgeRegistry.shared.deliverDeviceToken(deviceToken)
        }
    }

    func application(
        _ application: UIApplication,
        didFailToRegisterForRemoteNotificationsWithError error: Error
    ) {
        Task { @MainActor in
            KotoIOSApnsBridgeRegistry.shared.deliverRegistrationError(error)
        }
    }

    func application(
        _ application: UIApplication,
        didReceiveRemoteNotification userInfo: [AnyHashable: Any]
    ) async -> UIBackgroundFetchResult {
        guard let payload = KotoApnsPayloadParser.parse(userInfo: userInfo) else {
            return .noData
        }
        let handled = await KotoIOSApnsBridgeRegistry.shared.deliverRemotePayload(payload)
        return handled ? .newData : .noData
    }

    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        willPresent notification: UNNotification
    ) async -> UNNotificationPresentationOptions {
        guard let payload = KotoApnsPayloadParser.parseAny(userInfo: notification.request.content.userInfo) else {
            return [.banner, .list, .sound]
        }
        switch payload {
        case .approval(let approval):
            if approval.action == .withdraw {
                _ = await KotoIOSApnsBridgeRegistry.shared.deliverRemotePayload(approval)
                return []
            }
            let suppress = await KotoIOSApnsBridgeRegistry.shared.shouldSuppressForegroundBanner(for: payload)
            return suppress ? [.list] : [.banner, .list, .sound]

        case .turn:
            let suppress = await KotoIOSApnsBridgeRegistry.shared.shouldSuppressForegroundBanner(for: payload)
            return suppress ? [] : [.banner, .list, .sound]
        }
    }

    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        didReceive response: UNNotificationResponse,
        withCompletionHandler completionHandler: @escaping @Sendable () -> Void
    ) {
        let payload = KotoApnsPayloadParser.parseAny(userInfo: response.notification.request.content.userInfo)
        let action = response.actionIdentifier == UNNotificationDefaultActionIdentifier
            ? KotoApnsConstants.defaultNotificationTapActionIdentifier
            : response.actionIdentifier
        // UIKit updates the scene snapshot in this completion. The async delegate
        // thunk can resume on a cooperative worker and crash during restoration.
        Task { @MainActor in
            defer { completionHandler() }
            guard let payload else { return }
            await KotoIOSApnsBridgeRegistry.shared.deliverNotificationAction(
                actionIdentifier: action,
                payload: payload
            )
        }
    }
}
