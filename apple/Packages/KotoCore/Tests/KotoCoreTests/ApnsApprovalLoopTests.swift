import Foundation
import KotoProtocol
import Testing
@testable import KotoCore

// MARK: - Test Doubles

private final class SpyNotificationCenterController: ApnsNotificationCenterControlling, @unchecked Sendable {
    private let lock = NSLock()
    private var _registeredCategories: [KotoApnsNotificationCategorySpec] = []
    private var _authorizationStatus: ApnsAuthorizationStatus
    private var _grantOnRequest: Bool
    private var _requestAuthCount: Int = 0
    private var _registerRemoteCount: Int = 0
    private var _delivered: [ApnsDeliveredNotificationRecord] = []
    private var _removedIdentifierBatches: [[String]] = []

    init(
        authorizationStatus: ApnsAuthorizationStatus = .notDetermined,
        grantOnRequest: Bool = true,
        delivered: [ApnsDeliveredNotificationRecord] = []
    ) {
        self._authorizationStatus = authorizationStatus
        self._grantOnRequest = grantOnRequest
        self._delivered = delivered
    }

    var registeredCategories: [KotoApnsNotificationCategorySpec] {
        lock.withLock { _registeredCategories }
    }

    var requestAuthCount: Int {
        lock.withLock { _requestAuthCount }
    }

    var registerRemoteCount: Int {
        lock.withLock { _registerRemoteCount }
    }

    var delivered: [ApnsDeliveredNotificationRecord] {
        lock.withLock { _delivered }
    }

    var removedIdentifierBatches: [[String]] {
        lock.withLock { _removedIdentifierBatches }
    }

    func setAuthorizationStatus(_ status: ApnsAuthorizationStatus) {
        lock.withLock { _authorizationStatus = status }
    }

    func addDelivered(_ record: ApnsDeliveredNotificationRecord) {
        lock.withLock { _delivered.append(record) }
    }

    func registerCategories(_ categories: [KotoApnsNotificationCategorySpec]) async {
        lock.withLock { _registeredCategories = categories }
    }

    func authorizationStatus() async -> ApnsAuthorizationStatus {
        lock.withLock { _authorizationStatus }
    }

    func requestAuthorization() async throws -> Bool {
        lock.withLock {
            _requestAuthCount += 1
            let granted = _grantOnRequest
            _authorizationStatus = granted ? .authorized : .denied
            return granted
        }
    }

    func registerForRemoteNotifications() async {
        lock.withLock { _registerRemoteCount += 1 }
    }

    func deliveredNotifications() async -> [ApnsDeliveredNotificationRecord] {
        lock.withLock { _delivered }
    }

    func removeDeliveredNotifications(withIdentifiers identifiers: [String]) async {
        let idSet = Set(identifiers)
        lock.withLock {
            _removedIdentifierBatches.append(identifiers)
            _delivered.removeAll { idSet.contains($0.identifier) }
        }
    }
}

private final class StubHTTPTransport: KotoAttachmentHTTPTransport, @unchecked Sendable {
    struct RecordedRequest: Sendable {
        let method: String
        let url: URL
        let authorization: String?
        let body: Data?
    }

    private let lock = NSLock()
    private var _requests: [RecordedRequest] = []
    private let handler: @Sendable (URLRequest) async throws -> (Data, HTTPURLResponse)

    var requests: [RecordedRequest] {
        lock.withLock { _requests }
    }

    init(handler: @escaping @Sendable (URLRequest) async throws -> (Data, HTTPURLResponse)) {
        self.handler = handler
    }

    func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let recorded = RecordedRequest(
            method: request.httpMethod ?? "GET",
            url: request.url!,
            authorization: request.value(forHTTPHeaderField: "Authorization"),
            body: request.httpBody
        )
        lock.withLock { _requests.append(recorded) }
        return try await handler(request)
    }

    static func jsonResponse<T: Encodable>(
        for request: URLRequest,
        statusCode: Int = 200,
        body: T
    ) throws -> (Data, HTTPURLResponse) {
        let data = try JSONEncoder().encode(body)
        let response = HTTPURLResponse(
            url: request.url ?? URL(string: "https://hub.koto.test")!,
            statusCode: statusCode,
            httpVersion: "HTTP/1.1",
            headerFields: ["Content-Type": "application/json"]
        )!
        return (data, response)
    }
}

private enum ApnsTestFixtures {
    static func makeCredential(
        deviceId: String = "ios-dev-1",
        credential: String = "koto_client_secret_ios_1",
        hubUrl: String = "https://hub.koto.test",
        wsUrl: String = "wss://hub.koto.test/ws"
    ) -> HubCredential {
        HubCredential(
            hubId: "hub-1",
            deviceId: deviceId,
            role: .client,
            credential: credential,
            hubUrl: hubUrl,
            wsUrl: wsUrl,
            epochId: "hub-epoch-1",
            enrolledAt: "2026-12-12T08:00:00Z"
        )
    }

    static func makeDispatchProposal(
        proposalId: String = "dp-101",
        status: KotoDispatchProposalStatus = .pending,
        machineId: String = "machine-remote-1",
        machineName: String = "Mac Studio",
        projectId: String = "proj-koto",
        projectName: String = "Koto",
        expiresAt: String = "2026-12-12T09:15:00Z",
        resolvedAt: String? = nil,
        resolvedByDeviceId: String? = nil,
        resolvedByClientActionId: String? = nil
    ) -> KotoDispatchProposal {
        KotoDispatchProposal(
            proposalId: proposalId,
            status: status,
            action: .createCodingSession,
            sourceMindSessionId: "mind-sess-1",
            targetMachineId: machineId,
            targetMachineName: machineName,
            targetProjectId: projectId,
            targetProjectName: projectName,
            targetHarnessId: .antigravity,
            autoStartTurn: true,
            title: "Run targeted APNs migration",
            prompt: "Apply APNs registration wiring on Mac Studio",
            workspace: KotoDispatchProposalWorkspace(target: .newWorktree),
            requestedRuntimeMode: .approvalRequired,
            requestedInteractionMode: .default,
            mindMaxRuntimeMode: .autoAcceptEdits,
            ttlSeconds: 900,
            createdAt: "2026-12-12T09:00:00Z",
            expiresAt: expiresAt,
            resolvedAt: resolvedAt,
            resolvedByDeviceId: resolvedByDeviceId,
            resolvedByClientActionId: resolvedByClientActionId,
            updatedAt: resolvedAt ?? "2026-12-12T09:00:00Z"
        )
    }

    static func makeApnsPayload(
        action: KotoApnsPushAction = .notify,
        kind: KotoApprovalKind = .dispatchProposal,
        approvalId: String = "dp-101",
        status: KotoApprovalSnapshotStatus = .pending,
        machineId: String = "machine-remote-1",
        sessionId: String? = nil
    ) -> KotoApnsApprovalNotificationPayload {
        KotoApnsApprovalNotificationPayload(
            action: action,
            kind: kind,
            approvalId: approvalId,
            collapseId: KotoApnsConstants.buildCollapseId(kind: kind, approvalId: approvalId),
            machineId: machineId,
            machineName: "Mac Studio",
            projectId: "proj-koto",
            projectName: "Koto",
            sessionId: sessionId,
            category: kind == .dispatchProposal
                ? KotoApnsConstants.categoryDispatchProposal
                : KotoApnsConstants.categoryRuntimeRequest,
            status: status,
            summary: "Approval summary for \(approvalId)",
            expiresAt: "2026-12-12T09:15:00Z",
            timestamp: "2026-12-12T09:00:01Z"
        )
    }

    static func makeHubState(epochId: String = "hub-epoch-1", hubSeq: Int = 10) -> KotoHubState {
        KotoHubState(
            hubId: "hub-1",
            status: .ok,
            epochId: epochId,
            hubSeq: hubSeq,
            connectedMachineCount: 1,
            connectedClientCount: 1,
            startedAt: "2026-12-12T08:00:00Z",
            version: "0.1.0"
        )
    }
}

private func waitUntil(
    timeoutSeconds: Double = 3.0,
    condition: @escaping @MainActor () -> Bool
) async -> Bool {
    let deadline = Date().addingTimeInterval(timeoutSeconds)
    while Date() < deadline {
        if await condition() {
            return true
        }
        try? await Task.sleep(for: .milliseconds(10))
    }
    return await condition()
}

// MARK: - Test Suite

@Suite("APNs Registration, Lock-Screen 1-RTT Quick-Decline, Two-Phase Wake & Multi-Device Races (#58)")
struct ApnsApprovalLoopTests {

    // MARK: 1. Invariant 9 — Lock-Screen Categories Strictly Forbid Approve

    @Test("Lock-screen notification categories strictly expose only Open Review and Quick Decline (ZERO approve)")
    @MainActor
    func lockScreenCategoriesStrictlyForbidApprove() async {
        let credStore = InMemoryHubCredentialStore(initialCredential: ApnsTestFixtures.makeCredential())
        let store = KotoStore(credentialStore: credStore)
        let httpClient = HubApprovalsHTTPClient(
            credentialStore: credStore,
            transport: StubHTTPTransport { req in
                Issue.record("No HTTP call expected during category bootstrap: \(req)")
                throw KotoCoreError.transportClosed("unexpected")
            }
        )
        let notificationCenter = SpyNotificationCenterController(authorizationStatus: .denied)
        let coordinator = ApnsNotificationCoordinator(
            store: store,
            httpClient: httpClient,
            notificationCenter: notificationCenter,
            preferenceStore: InMemoryApnsPreferenceStore(isPushEnabled: true)
        )

        await coordinator.bootstrap()

        let categories = notificationCenter.registeredCategories
        #expect(categories.count == 4)
        #expect(Set(categories.map(\.identifier)) == Set([
            KotoApnsConstants.categoryDispatchProposal,
            KotoApnsConstants.categoryRuntimeRequest,
            KotoApnsConstants.categoryMindApproval, KotoApnsConstants.categoryMindQuestion,
        ]))

        for category in categories {
            let inAppOnly = [KotoApnsConstants.categoryMindApproval, KotoApnsConstants.categoryMindQuestion].contains(category.identifier)
            #expect(category.actions.count == (inAppOnly ? 1 : 2))

            let openAction = category.actions[0]
            #expect(openAction.identifier == KotoApnsConstants.actionOpenReview)
            #expect(openAction.title == "打开审阅")
            #expect(openAction.options.contains(.foreground))
            #expect(openAction.options.contains(.authenticationRequired))
            #expect(!openAction.options.contains(.destructive))
            if inAppOnly { continue }

            let declineAction = category.actions[1]
            #expect(declineAction.identifier == KotoApnsConstants.actionQuickDecline)
            #expect(declineAction.title == "拒绝")
            #expect(declineAction.options.contains(.destructive))
            // Quick-decline runs in background 1-RTT — MUST NOT require foreground launch
            #expect(!declineAction.options.contains(.foreground))

            // Hard ADR-0005 / Invariant 9 red line: ZERO approve/accept actions
            for action in category.actions {
                let lowerId = action.identifier.lowercased()
                #expect(!lowerId.contains("approve"))
                #expect(!lowerId.contains("accept"))
                #expect(!action.title.contains("批准"))
                #expect(!action.title.contains("允许"))
            }
        }
    }

    // MARK: 2. Deterministic Collapse-ID & APNs Payload Parsing

    @Test("apns-collapse-id matches Hub deterministic 64-byte bound and KotoApnsPayloadParser decodes userInfo")
    func collapseIdAndPayloadParsing() throws {
        #expect(
            KotoApnsConstants.buildCollapseId(kind: .dispatchProposal, approvalId: "dp_123") == "koto-dp-dp_123"
        )
        #expect(
            KotoApnsConstants.buildCollapseId(kind: .runtimeRequest, approvalId: "rr_456") == "koto-rr-rr_456"
        )

        let veryLongId = String(repeating: "x", count: 120)
        let hashed = KotoApnsConstants.buildCollapseId(kind: .dispatchProposal, approvalId: veryLongId)
        #expect(hashed.hasPrefix("koto-dp-h-"))
        #expect(hashed.utf8.count == KotoApnsConstants.collapseIdMaxBytes)
        #expect(hashed == KotoApnsConstants.buildCollapseId(kind: .dispatchProposal, approvalId: veryLongId))

        let userInfo: [AnyHashable: Any] = [
            "aps": [
                "alert": ["title": "Mind 跨机审批 · Mac Studio", "body": "新建会话"],
                "category": KotoApnsConstants.categoryDispatchProposal,
            ],
            "koto": [
                "action": "notify",
                "kind": "dispatch_proposal",
                "approvalId": "dp_999",
                "collapseId": "koto-dp-dp_999",
                "machineId": "machine-remote-1",
                "machineName": "Mac Studio",
                "projectId": "proj-koto",
                "projectName": "Koto",
                "category": KotoApnsConstants.categoryDispatchProposal,
                "status": "pending",
                "summary": "新建会话: Fix build",
                "expiresAt": "2026-12-12T09:15:00Z",
                "timestamp": "2026-12-12T09:00:00Z",
            ],
        ]

        let parsed = KotoApnsPayloadParser.parse(userInfo: userInfo)
        #expect(parsed != nil)
        #expect(parsed?.action == .notify)
        #expect(parsed?.kind == .dispatchProposal)
        #expect(parsed?.approvalId == "dp_999")
        #expect(parsed?.collapseId == "koto-dp-dp_999")
        #expect(parsed?.machineId == "machine-remote-1")
    }

    // MARK: 3. Device Token Lifecycle, Unpair Cleanup & Graceful Degradation

    @Test("Device Token registers with paired Hub, degrades gracefully when Hub .p8 disabled, and unregisters on toggle off & unpair")
    @MainActor
    func deviceTokenLifecycleAndGracefulDegradation() async throws {
        let cred = ApnsTestFixtures.makeCredential()
        let credStore = InMemoryHubCredentialStore(initialCredential: cred)
        let store = KotoStore(credentialStore: credStore)
        let hubApnsEnabledBox = SendableBox(false) // Initially simulate Hub without .p8 configured

        let transport = StubHTTPTransport { request in
            let path = request.url?.path ?? ""
            #expect(request.value(forHTTPHeaderField: "Authorization") == "Bearer \(cred.credential)")

            if request.httpMethod == "POST", path == "/api/v1/apns/devices" {
                let params = try JSONDecoder().decode(KotoApnsDeviceRegisterParams.self, from: request.httpBody ?? Data())
                let result = KotoApnsDeviceRegisterResult(
                    registered: true,
                    apnsEnabled: hubApnsEnabledBox.value,
                    registration: KotoApnsDeviceRegistration(
                        deviceId: cred.deviceId,
                        deviceToken: params.deviceToken,
                        environment: params.environment ?? .sandbox,
                        bundleId: params.bundleId,
                        appVersion: params.appVersion,
                        registeredAt: "2026-12-12T09:00:00Z",
                        updatedAt: "2026-12-12T09:00:00Z"
                    )
                )
                return try StubHTTPTransport.jsonResponse(for: request, body: result)
            }

            if request.httpMethod == "DELETE", path.hasPrefix("/api/v1/apns/devices") {
                return try StubHTTPTransport.jsonResponse(
                    for: request,
                    body: KotoApnsDeviceUnregisterResult(unregistered: true, removedCount: 1)
                )
            }

            throw KotoCoreError.transportClosed("Unexpected request: \(request.httpMethod ?? "") \(path)")
        }

        let httpClient = HubApprovalsHTTPClient(credentialStore: credStore, transport: transport)
        let notificationCenter = SpyNotificationCenterController(authorizationStatus: .notDetermined, grantOnRequest: true)
        let prefs = InMemoryApnsPreferenceStore(isPushEnabled: true)
        let coordinator = ApnsNotificationCoordinator(
            store: store,
            httpClient: httpClient,
            notificationCenter: notificationCenter,
            preferenceStore: prefs,
            environment: .sandbox,
            bundleId: "dev.koto.ios",
            appVersion: "1.0.0"
        )

        // 1. Bootstrap requests permission & triggers registerForRemoteNotifications()
        await coordinator.bootstrap()
        #expect(notificationCenter.requestAuthCount == 1)
        #expect(notificationCenter.registerRemoteCount == 1)
        #expect(coordinator.authorizationStatus == .authorized)

        // 2. Receive APNs raw token Data -> POST /api/v1/apns/devices (Hub has .p8 unconfigured -> graceful degradation)
        let rawToken = Data(repeating: 0xab, count: 32)
        let expectedHex = String(repeating: "ab", count: 32)
        await coordinator.handleDidRegisterForRemoteNotifications(deviceTokenData: rawToken)

        #expect(coordinator.deviceTokenHex == expectedHex)
        #expect(coordinator.hubApnsEnabled == false)
        if case .registered(let enabledOnHub, let env, _) = coordinator.registrationStatus {
            #expect(enabledOnHub == false)
            #expect(env == .sandbox)
        } else {
            Issue.record("Expected .registered(apnsEnabledOnHub: false), got \(coordinator.registrationStatus)")
        }

        // 3. Toggle push OFF in Settings -> DELETE /api/v1/apns/devices/<token>
        await coordinator.setPushEnabled(false)
        #expect(coordinator.isPushEnabledByUser == false)
        #expect(coordinator.registrationStatus == .disabledByUser)
        #expect(transport.requests.last?.method == "DELETE")
        #expect(transport.requests.last?.url.path == "/api/v1/apns/devices/\(expectedHex)")

        // 4. Toggle push back ON with Hub APNs enabled -> re-registers cached token
        hubApnsEnabledBox.value = true
        await coordinator.setPushEnabled(true)
        #expect(coordinator.isPushEnabledByUser == true)
        #expect(coordinator.hubApnsEnabled == true)
        if case .registered(let enabledOnHub, _, _) = coordinator.registrationStatus {
            #expect(enabledOnHub == true)
        } else {
            Issue.record("Expected .registered(apnsEnabledOnHub: true), got \(coordinator.registrationStatus)")
        }

        // 5. Unpair flow: prepareForHubUnpair() MUST unregister BEFORE store.unpairHub() wipes Keychain
        let deleteCountBefore = transport.requests.filter { $0.method == "DELETE" }.count
        await coordinator.prepareForHubUnpair()
        await store.unpairHub()

        let deleteCountAfter = transport.requests.filter { $0.method == "DELETE" }.count
        #expect(deleteCountAfter == deleteCountBefore + 1)
        #expect(coordinator.registrationStatus == .unpaired)
        #expect(store.hubCredential == nil)
        #expect((try credStore.loadCredential()) == nil)
    }

    @Test("Permission denial or simulator APNs error degrades cleanly without throwing or blocking")
    @MainActor
    func permissionDeniedAndSimulatorErrorDegradeGracefully() async {
        let credStore = InMemoryHubCredentialStore(initialCredential: ApnsTestFixtures.makeCredential())
        let store = KotoStore(credentialStore: credStore)
        let transport = StubHTTPTransport { req in
            Issue.record("No HTTP registration expected when permission denied: \(req)")
            throw KotoCoreError.transportClosed("unexpected")
        }
        let httpClient = HubApprovalsHTTPClient(credentialStore: credStore, transport: transport)
        let notificationCenter = SpyNotificationCenterController(authorizationStatus: .notDetermined, grantOnRequest: false)
        let coordinator = ApnsNotificationCoordinator(
            store: store,
            httpClient: httpClient,
            notificationCenter: notificationCenter,
            preferenceStore: InMemoryApnsPreferenceStore(isPushEnabled: true)
        )

        await coordinator.bootstrap()
        #expect(coordinator.authorizationStatus == .denied)
        #expect(coordinator.registrationStatus == .permissionDenied)
        #expect(transport.requests.isEmpty)

        // Simulate simulator remote notification registration error
        notificationCenter.setAuthorizationStatus(.authorized)
        coordinator.handleDidFailToRegisterForRemoteNotifications(
            error: NSError(domain: "NSCocoaErrorDomain", code: 3010, userInfo: [NSLocalizedDescriptionKey: "remote notifications are not supported in the simulator"])
        )
        if case .degraded(let reason) = coordinator.registrationStatus {
            #expect(reason.contains("simulator"))
        } else {
            Issue.record("Expected .degraded on simulator registration error")
        }
    }

    // MARK: 4. Lock-Screen 1-RTT Quick-Decline & Silent Withdrawal

    @Test("Lock-screen 1-RTT quick-decline resolves Dispatch Proposal atomically and silently converges already_resolved Runtime Request")
    @MainActor
    func lockScreenQuickDeclineAndAlreadyResolvedConvergence() async throws {
        let cred = ApnsTestFixtures.makeCredential()
        let credStore = InMemoryHubCredentialStore(initialCredential: cred)
        let store = KotoStore(credentialStore: credStore)

        let pendingProposal = ApnsTestFixtures.makeDispatchProposal(proposalId: "dp-lock-1", status: .pending)
        store.applyDispatchProposalsList([pendingProposal], replaceAll: true)

        let pendingReq = TestFixtures.makeRuntimeRequest(requestId: "rr-lock-1", sessionId: "sess-remote-1", status: .pending)
        store.applySessionSnapshot(
            KotoSessionSnapshot(
                epochId: "m-epoch-1",
                sessionSeq: 3,
                session: TestFixtures.makeSession(sessionId: "sess-remote-1", machineId: "machine-remote-1"),
                queuedTurns: [],
                pendingRuntimeRequests: [pendingReq],
                recentEvents: [],
                generatedAt: "2026-12-12T09:00:00Z"
            )
        )
        #expect(store.pendingDispatchProposalCount == 1)
        #expect(store.pendingRuntimeRequestCount == 1)

        let dpPayload = ApnsTestFixtures.makeApnsPayload(action: .notify, kind: .dispatchProposal, approvalId: "dp-lock-1")
        let rrPayload = ApnsTestFixtures.makeApnsPayload(action: .notify, kind: .runtimeRequest, approvalId: "rr-lock-1", sessionId: "sess-remote-1")

        let notificationCenter = SpyNotificationCenterController(
            authorizationStatus: .authorized,
            delivered: [
                ApnsDeliveredNotificationRecord(identifier: dpPayload.collapseId, payload: dpPayload),
                ApnsDeliveredNotificationRecord(identifier: "ios-banner-uuid-rr-1", payload: rrPayload),
            ]
        )

        let transport = StubHTTPTransport { request in
            #expect(request.httpMethod == "POST")
            #expect(request.url?.path == "/api/v1/approvals/quick-decline")
            #expect(request.value(forHTTPHeaderField: "Authorization") == "Bearer \(cred.credential)")

            let rawJson = try JSONSerialization.jsonObject(with: request.httpBody ?? Data()) as? [String: Any]
            // Security red line: payload NEVER contains an approve decision
            #expect(rawJson?["decision"] == nil)

            let body = try JSONDecoder().decode(KotoApprovalQuickDeclineRequest.self, from: request.httpBody ?? Data())
            #expect(!body.clientActionId.isEmpty)

            if body.kind == .dispatchProposal {
                let rejected = ApnsTestFixtures.makeDispatchProposal(
                    proposalId: body.approvalId,
                    status: .rejected,
                    resolvedAt: "2026-12-12T09:01:00Z",
                    resolvedByDeviceId: cred.deviceId,
                    resolvedByClientActionId: body.clientActionId
                )
                return try StubHTTPTransport.jsonResponse(
                    for: request,
                    body: KotoApprovalQuickDeclineResponse(
                        outcome: .declined,
                        kind: .dispatchProposal,
                        approvalId: body.approvalId,
                        status: .rejected,
                        collapseId: dpPayload.collapseId,
                        resolvedAt: "2026-12-12T09:01:00Z",
                        resolvedByClientActionId: body.clientActionId,
                        dispatchProposal: rejected,
                        epochId: "hub-epoch-1",
                        hubSeq: 22
                    )
                )
            } else {
                let resolvedOnMac = TestFixtures.makeRuntimeRequest(
                    requestId: body.approvalId,
                    sessionId: "sess-remote-1",
                    status: .resolved,
                    decision: .accept
                )
                return try StubHTTPTransport.jsonResponse(
                    for: request,
                    body: KotoApprovalQuickDeclineResponse(
                        outcome: .alreadyResolved,
                        code: .alreadyResolved,
                        kind: .runtimeRequest,
                        approvalId: body.approvalId,
                        status: .resolved,
                        collapseId: rrPayload.collapseId,
                        resolvedAt: "2026-12-12T09:01:05Z",
                        resolvedByClientActionId: "mac-action-1",
                        runtimeRequest: resolvedOnMac,
                        epochId: "hub-epoch-1",
                        hubSeq: 23
                    )
                )
            }
        }

        let httpClient = HubApprovalsHTTPClient(credentialStore: credStore, transport: transport)
        let coordinator = ApnsNotificationCoordinator(
            store: store,
            httpClient: httpClient,
            notificationCenter: notificationCenter,
            preferenceStore: InMemoryApnsPreferenceStore()
        )

        // 1. Lock-screen quick-decline on Dispatch Proposal -> declined + banner removed + store updated
        let dpOutcome = await coordinator.handleNotificationAction(
            actionIdentifier: KotoApnsConstants.actionQuickDecline,
            payload: dpPayload,
            clientActionId: "ios-quick-decline-dp-1"
        )
        if case .quickDeclined(let res) = dpOutcome {
            #expect(res.outcome == .declined)
            #expect(res.status == .rejected)
        } else {
            Issue.record("Expected .quickDeclined, got \(dpOutcome)")
        }
        #expect(store.dispatchProposalsById["dp-lock-1"]?.status == .rejected)
        #expect(store.pendingDispatchProposalCount == 0)
        #expect(!notificationCenter.delivered.contains { $0.payload?.approvalId == "dp-lock-1" })

        // 2. Lock-screen quick-decline on Runtime Request already approved on Mac -> silent convergence, zero error!
        let rrOutcome = await coordinator.handleNotificationAction(
            actionIdentifier: KotoApnsConstants.actionQuickDecline,
            payload: rrPayload,
            clientActionId: "ios-quick-decline-rr-1"
        )
        if case .quickDeclined(let res) = rrOutcome {
            #expect(res.outcome == .alreadyResolved)
            #expect(res.code == .alreadyResolved)
            #expect(res.status == .resolved)
        } else {
            Issue.record("Expected .quickDeclined(alreadyResolved), got \(rrOutcome)")
        }
        #expect(store.pendingRuntimeRequestCount == 0)
        #expect(notificationCenter.delivered.isEmpty)

        // 3. Unknown / fabricated approve action identifier is strictly ignored (zero HTTP call!)
        let countBeforeUnknown = transport.requests.count
        let ignoredOutcome = await coordinator.handleNotificationAction(
            actionIdentifier: "KOTO_ACTION_APPROVE",
            payload: dpPayload
        )
        #expect(ignoredOutcome == .ignored)
        #expect(transport.requests.count == countBeforeUnknown)
    }

    @Test("Silent withdraw notification removes matching apns-collapse-id banner without disturbing unrelated banners")
    @MainActor
    func silentWithdrawalClearsOnlyMatchingBannerAndConvergesStore() async {
        let credStore = InMemoryHubCredentialStore(initialCredential: ApnsTestFixtures.makeCredential())
        let store = KotoStore(credentialStore: credStore)
        store.applyDispatchProposalsList([
            ApnsTestFixtures.makeDispatchProposal(proposalId: "dp-target", status: .pending),
            ApnsTestFixtures.makeDispatchProposal(proposalId: "dp-other", status: .pending),
        ], replaceAll: true)

        let targetNotify = ApnsTestFixtures.makeApnsPayload(action: .notify, kind: .dispatchProposal, approvalId: "dp-target")
        let otherNotify = ApnsTestFixtures.makeApnsPayload(action: .notify, kind: .dispatchProposal, approvalId: "dp-other")
        let notificationCenter = SpyNotificationCenterController(
            authorizationStatus: .authorized,
            delivered: [
                ApnsDeliveredNotificationRecord(identifier: "ios-notif-uuid-target", payload: targetNotify),
                ApnsDeliveredNotificationRecord(identifier: "ios-notif-uuid-other", payload: otherNotify),
            ]
        )

        let coordinator = ApnsNotificationCoordinator(
            store: store,
            httpClient: HubApprovalsHTTPClient(
                credentialStore: credStore,
                transport: StubHTTPTransport { _ in throw KotoCoreError.transportClosed("no http expected") }
            ),
            notificationCenter: notificationCenter,
            preferenceStore: InMemoryApnsPreferenceStore()
        )

        let withdrawPayload = ApnsTestFixtures.makeApnsPayload(
            action: .withdraw,
            kind: .dispatchProposal,
            approvalId: "dp-target",
            status: .approved
        )
        let handled = await coordinator.handleRemoteNotificationPayload(withdrawPayload)
        #expect(handled == true)
        #expect(notificationCenter.delivered.map(\.identifier) == ["ios-notif-uuid-other"])
        #expect(store.dispatchProposalsById["dp-target"]?.status == .approved)
        #expect(store.dispatchProposalsById["dp-other"]?.status == .pending)
    }

    // MARK: 5. Unlock Two-Phase Fast Wake (1-RTT First Paint + Parallel WSS Catch-Up, Zero Regression)

    @Test("Unlock Open Review executes 1-RTT snapshot BEFORE WSS connects and Phase-2 catch-up never regresses terminal state or duplicates sheet")
    @MainActor
    func twoPhaseUnlockWakeFirstPaintBeforeWssAndZeroRegressionOnReplay() async throws {
        let cred = ApnsTestFixtures.makeCredential()
        let credStore = InMemoryHubCredentialStore(initialCredential: cred)

        // Controllable WSS dialer held paused until AFTER Phase-1 finishes!
        let wssGate = AsyncGate()
        let dialer = MockLoopbackDialer { _, _, _ in
            await wssGate.wait()
            return MockLoopbackConnection { frame, conn in
                switch frame {
                case .hello:
                    conn.pushServerFrame(.helloAck(KotoHelloAckFrame(
                        protocolVersion: KotoProtocolMetadata.protocolVersion,
                        role: .hub,
                        capabilities: ["stream-mux", "hub-events", "dispatch-proposals", "apns-push"],
                        epochId: "hub-epoch-1",
                        heartbeatIntervalMs: 30_000
                    )))
                case .sub(let sub):
                    if sub.channel == "events" {
                        conn.pushServerFrame(.res(KotoResFrame(
                            id: sub.id,
                            ok: true,
                            result: try? KotoJSONCodec.encodeToValue(
                                KotoHubSubscribeAckResult(
                                    mode: .incremental,
                                    epochId: "hub-epoch-1",
                                    hubSeq: 15,
                                    replayCount: 2
                                )
                            )
                        )))
                        // Replay an OLDER `dispatch_proposal.created` event (seq 12) AFTER Phase-1 saw terminal at seq 15!
                        let staleCreated = ApnsTestFixtures.makeDispatchProposal(proposalId: "dp-wake-1", status: .pending)
                        if let payload = try? KotoJSONCodec.encodeToObject(KotoDispatchProposalCreatedPayload(proposal: staleCreated)) {
                            conn.pushServerFrame(.event(KotoEventFrame(
                                channel: "events",
                                event: "dispatch.proposal.created",
                                seq: 12,
                                epochId: "hub-epoch-1",
                                timestamp: "2026-12-12T09:00:00Z",
                                payload: payload
                            )))
                        }
                        // Also deliver a new unrelated proposal at seq 15 to prove lastHubSeq caught up!
                        let freshProposal = ApnsTestFixtures.makeDispatchProposal(proposalId: "dp-wake-new", status: .pending)
                        if let payload = try? KotoJSONCodec.encodeToObject(KotoDispatchProposalCreatedPayload(proposal: freshProposal)) {
                            conn.pushServerFrame(.event(KotoEventFrame(
                                channel: "events",
                                event: "dispatch.proposal.created",
                                seq: 15,
                                epochId: "hub-epoch-1",
                                timestamp: "2026-12-12T09:02:00Z",
                                payload: payload
                            )))
                        }
                    }
                case .req(let req):
                    if req.method == "hub.directory.snapshot" {
                        let snap = KotoHubDirectorySnapshot(
                            epochId: "hub-epoch-1",
                            hubSeq: 15,
                            hub: ApnsTestFixtures.makeHubState(hubSeq: 15),
                            machines: [TestFixtures.makeMachineState(machineId: "machine-remote-1", name: "Mac Studio", status: .online)],
                            projects: [TestFixtures.makeProject(projectId: "proj-koto", machineId: "machine-remote-1")],
                            sessions: [],
                            pendingDispatchProposals: [
                                ApnsTestFixtures.makeDispatchProposal(proposalId: "dp-wake-new", status: .pending),
                            ],
                            generatedAt: "2026-12-12T09:02:00Z"
                        )
                        conn.pushServerFrame(.res(KotoResFrame(
                            id: req.id,
                            ok: true,
                            result: try? KotoJSONCodec.encodeToValue(snap)
                        )))
                    }
                default:
                    break
                }
            }
        }

        let hubRouter = HubConnectionRouter(credentialStore: credStore, dialer: dialer)
        let store = KotoStore(hubRouter: hubRouter, credentialStore: credStore)
        // Seed prior cursor at hubSeq 10 so Phase 2 catches up incrementally from 10 -> 15
        store.applyHubDirectorySnapshot(
            KotoHubDirectorySnapshot(
                epochId: "hub-epoch-1",
                hubSeq: 10,
                hub: ApnsTestFixtures.makeHubState(),
                machines: [TestFixtures.makeMachineState(machineId: "machine-remote-1", name: "Mac Studio", status: .online)],
                projects: [TestFixtures.makeProject(projectId: "proj-koto", machineId: "machine-remote-1")],
                sessions: [],
                pendingDispatchProposals: [],
                generatedAt: "2026-12-12T09:00:00Z"
            ),
            markRemoteSessionDetailsStale: false
        )
        #expect(store.isHubConnected == false)

        // Phase-1 1-RTT HTTP returns authoritative terminal state (already approved on Mac at hubSeq 15!)
        let approvedProposal = ApnsTestFixtures.makeDispatchProposal(
            proposalId: "dp-wake-1",
            status: .approved,
            resolvedAt: "2026-12-12T09:01:30Z",
            resolvedByDeviceId: "mac-dev-1"
        )
        let snapResponse = KotoApprovalSnapshotResponse(
            kind: .dispatchProposal,
            approvalId: "dp-wake-1",
            status: .approved,
            collapseId: KotoApnsConstants.buildCollapseId(kind: .dispatchProposal, approvalId: "dp-wake-1"),
            remainingTtlMs: 0,
            expiresAt: approvedProposal.expiresAt,
            machineId: "machine-remote-1",
            machineName: "Mac Studio",
            machineStatus: .offline,
            machineOnline: false,
            projectId: "proj-koto",
            projectName: "Koto",
            dispatchProposal: approvedProposal,
            epochId: "hub-epoch-1",
            hubSeq: 15,
            fetchedAt: "2026-12-12T09:01:45Z"
        )

        let transport = StubHTTPTransport { request in
            #expect(request.httpMethod == "GET")
            #expect(request.url?.path == "/api/v1/approvals/dispatch_proposal/dp-wake-1")
            #expect(request.value(forHTTPHeaderField: "Authorization") == "Bearer \(cred.credential)")
            return try StubHTTPTransport.jsonResponse(for: request, body: snapResponse)
        }

        let wakePayload = ApnsTestFixtures.makeApnsPayload(action: .notify, kind: .dispatchProposal, approvalId: "dp-wake-1")
        let notificationCenter = SpyNotificationCenterController(
            authorizationStatus: .authorized,
            delivered: [ApnsDeliveredNotificationRecord(identifier: wakePayload.collapseId, payload: wakePayload)]
        )
        let coordinator = ApnsNotificationCoordinator(
            store: store,
            httpClient: HubApprovalsHTTPClient(credentialStore: credStore, transport: transport),
            notificationCenter: notificationCenter,
            preferenceStore: InMemoryApnsPreferenceStore()
        )

        var sheetOpenEvents: [KotoFocusedApprovalTarget] = []
        var phase2TriggerCount = 0
        coordinator.onOpenApprovalSheetForWake = { target in
            sheetOpenEvents.append(target)
        }
        coordinator.onTriggerBackgroundCatchUp = { _ in
            phase2TriggerCount += 1
            Task { @MainActor in
                await store.reconnectHubImmediately()
            }
        }

        // Trigger "打开审阅" while WSS is STILL disconnected and gated!
        let outcome = await coordinator.handleNotificationAction(
            actionIdentifier: KotoApnsConstants.actionOpenReview,
            payload: wakePayload
        )

        // Phase 1 MUST finish IMMEDIATELY while WSS is STILL NOT connected!
        #expect(store.isHubConnected == false)
        #expect(sheetOpenEvents.count == 1)
        #expect(sheetOpenEvents.first?.approvalId == "dp-wake-1")
        #expect(phase2TriggerCount == 1)
        #expect(outcome == .openedReview(snapResponse))
        #expect(coordinator.focusedApprovalWakePhase == .snapshotReady(snapResponse))
        #expect(store.dispatchProposalsById["dp-wake-1"]?.status == .approved)
        #expect(store.machinesById["machine-remote-1"]?.status == .offline)
        // Delivered banner cleaned up because snapshot revealed terminal status
        #expect(notificationCenter.delivered.isEmpty)
        // lastHubSeq MUST remain at 10 until Phase 2 WSS catches up so zero events are skipped!
        #expect(store.lastHubSeq == 10)

        // Now release Phase 2 WSS reconnect & replay!
        await wssGate.open()
        let caughtUp = await waitUntil {
            store.isHubConnected && store.lastHubSeq == 15
        }
        #expect(caughtUp == true)

        // CRITICAL INVARIANT: Older replayed `dispatch_proposal.created` (seq 12) MUST NOT regress
        // `dp-wake-1` back from `.approved` to `.pending`, AND sheet was never reopened/duplicated!
        #expect(store.dispatchProposalsById["dp-wake-1"]?.status == .approved)
        #expect(store.dispatchProposalsById["dp-wake-new"]?.status == .pending)
        #expect(sheetOpenEvents.count == 1)

        await store.stop()
    }

    @Test("Unlock Open Review for pending Runtime Request renders immediately on Phase 1 before WSS connects")
    @MainActor
    func twoPhaseUnlockWakeHydratesPendingRuntimeRequestImmediately() async throws {
        let cred = ApnsTestFixtures.makeCredential()
        let credStore = InMemoryHubCredentialStore(initialCredential: cred)
        let store = KotoStore(credentialStore: credStore)
        #expect(store.isHubConnected == false)
        #expect(store.pendingRuntimeRequestCount == 0)

        let pendingReq = TestFixtures.makeRuntimeRequest(
            requestId: "rr-wake-42",
            sessionId: "sess-remote-42",
            status: .pending
        )
        let snapResponse = KotoApprovalSnapshotResponse(
            kind: .runtimeRequest,
            approvalId: "rr-wake-42",
            status: .pending,
            collapseId: KotoApnsConstants.buildCollapseId(kind: .runtimeRequest, approvalId: "rr-wake-42"),
            machineId: "machine-remote-1",
            machineName: "Mac Studio",
            machineStatus: .online,
            machineOnline: true,
            projectId: "proj-koto",
            projectName: "Koto",
            sessionId: "sess-remote-42",
            sessionTitle: "Fix APNs build",
            runtimeRequest: pendingReq,
            epochId: "hub-epoch-1",
            hubSeq: 30,
            fetchedAt: "2026-12-12T09:05:00Z"
        )

        let transport = StubHTTPTransport { request in
            #expect(request.httpMethod == "GET")
            #expect(request.url?.path == "/api/v1/approvals/runtime_request/rr-wake-42")
            return try StubHTTPTransport.jsonResponse(for: request, body: snapResponse)
        }

        let coordinator = ApnsNotificationCoordinator(
            store: store,
            httpClient: HubApprovalsHTTPClient(credentialStore: credStore, transport: transport),
            notificationCenter: SpyNotificationCenterController(authorizationStatus: .authorized),
            preferenceStore: InMemoryApnsPreferenceStore()
        )

        var phase2Target: KotoFocusedApprovalTarget?
        coordinator.onTriggerBackgroundCatchUp = { target in
            phase2Target = target
        }

        let tapPayload = ApnsTestFixtures.makeApnsPayload(
            action: .notify,
            kind: .runtimeRequest,
            approvalId: "rr-wake-42",
            sessionId: "sess-remote-42"
        )
        let outcome = await coordinator.handleNotificationAction(
            actionIdentifier: KotoApnsConstants.defaultNotificationTapActionIdentifier,
            payload: tapPayload
        )

        #expect(outcome == .openedReview(snapResponse))
        #expect(phase2Target?.sessionId == "sess-remote-42")
        #expect(store.pendingRuntimeRequestsById["rr-wake-42"]?.title == "Run git status")
        #expect(store.sessionDetailsById["sess-remote-42"]?.isStale == true)
        #expect(store.sessionDetailsById["sess-remote-42"]?.pendingRuntimeRequests.count == 1)
    }

    // MARK: 6. Multi-Device Concurrent Approval Races (macOS + iOS First-Response-Wins + Collapse-ID Withdrawal)

    @Test("macOS and iOS concurrently approving same Dispatch Proposal enforces First-Response-Wins, silent already_resolved collapse, and APNs collapse-id withdrawal")
    @MainActor
    func multiDeviceDispatchProposalConcurrentRaceAndApnsWithdrawal() async throws {
        let casHub = SharedAtomicCasHubHarness(
            proposal: ApnsTestFixtures.makeDispatchProposal(proposalId: "dp-race-1", status: .pending),
            runtimeRequest: TestFixtures.makeRuntimeRequest(requestId: "rr-unused", sessionId: "sess-1", status: .pending)
        )

        let macCred = ApnsTestFixtures.makeCredential(deviceId: "mac-dev-1", credential: "tok-mac")
        let iosCred = ApnsTestFixtures.makeCredential(deviceId: "ios-dev-1", credential: "tok-ios")
        let macCredStore = InMemoryHubCredentialStore(initialCredential: macCred)
        let iosCredStore = InMemoryHubCredentialStore(initialCredential: iosCred)

        let macStore = KotoStore(
            hubRouter: HubConnectionRouter(credentialStore: macCredStore, dialer: casHub.makeDialer(deviceId: macCred.deviceId)),
            credentialStore: macCredStore
        )
        let iosStore = KotoStore(
            hubRouter: HubConnectionRouter(credentialStore: iosCredStore, dialer: casHub.makeDialer(deviceId: iosCred.deviceId)),
            credentialStore: iosCredStore
        )

        let dpPayload = ApnsTestFixtures.makeApnsPayload(action: .notify, kind: .dispatchProposal, approvalId: "dp-race-1")
        let iosNotifCenter = SpyNotificationCenterController(
            authorizationStatus: .authorized,
            delivered: [ApnsDeliveredNotificationRecord(identifier: dpPayload.collapseId, payload: dpPayload)]
        )
        let iosCoordinator = ApnsNotificationCoordinator(
            store: iosStore,
            httpClient: HubApprovalsHTTPClient(credentialStore: iosCredStore, transport: casHub.makeHTTPTransport(deviceId: iosCred.deviceId)),
            notificationCenter: iosNotifCenter,
            preferenceStore: InMemoryApnsPreferenceStore()
        )

        macStore.start()
        iosStore.start()
        let bothConnected = await waitUntil {
            macStore.isHubConnected
                && iosStore.isHubConnected
                && macStore.dispatchProposalsById["dp-race-1"]?.status == .pending
                && iosStore.dispatchProposalsById["dp-race-1"]?.status == .pending
        }
        #expect(bothConnected == true)

        // Race: macOS approves via WSS while iOS concurrently approves via WSS!
        async let macRes = macStore.respondToDispatchProposal(
            proposalId: "dp-race-1",
            decision: .approve,
            clientActionId: "mac-approve-dp-race"
        )
        async let iosRes = iosStore.respondToDispatchProposal(
            proposalId: "dp-race-1",
            decision: .reject,
            clientActionId: "ios-reject-dp-race"
        )

        let (macOutcome, iosOutcome) = try await (macRes, iosRes)

        // Exactly ONE client won atomic CAS; the loser got `nil` (silent already_resolved) + notice!
        let macWon = (macOutcome != nil)
        let iosWon = (iosOutcome != nil)
        #expect(macWon != iosWon)

        if macWon {
            #expect(macStore.dispatchProposalsById["dp-race-1"]?.status == .approved)
            #expect(iosStore.dispatchProposalsById["dp-race-1"]?.status == .approved)
            #expect(iosStore.lastNotice == .alreadyResolvedOnAnotherDevice(requestId: "dp-race-1"))
        } else {
            #expect(iosStore.dispatchProposalsById["dp-race-1"]?.status == .rejected)
            #expect(macStore.dispatchProposalsById["dp-race-1"]?.status == .rejected)
            #expect(macStore.lastNotice == .alreadyResolvedOnAnotherDevice(requestId: "dp-race-1"))
        }

        // Hub emitted APNs silent withdrawal with exact same apns-collapse-id -> deliver to iOS coordinator
        let withdrawal = try #require(casHub.emittedWithdrawals.first(where: { $0.approvalId == "dp-race-1" }))
        #expect(withdrawal.collapseId == dpPayload.collapseId)
        #expect(withdrawal.action == .withdraw)
        await iosCoordinator.handleRemoteNotificationPayload(withdrawal)

        #expect(iosNotifCenter.delivered.isEmpty)
        #expect(macStore.pendingDispatchProposalCount == 0)
        #expect(iosStore.pendingDispatchProposalCount == 0)

        await macStore.stop()
        await iosStore.stop()
    }

    @Test("macOS WSS approve racing iOS lock-screen 1-RTT quick-decline on same Runtime Request enforces First-Response-Wins and collapse-id withdrawal")
    @MainActor
    func multiDeviceRuntimeRequestWsVsQuickDeclineRace() async throws {
        let initialReq = TestFixtures.makeRuntimeRequest(
            requestId: "rr-race-1",
            sessionId: "sess-remote-race",
            status: .pending
        )
        let casHub = SharedAtomicCasHubHarness(
            proposal: ApnsTestFixtures.makeDispatchProposal(proposalId: "dp-unused", status: .pending),
            runtimeRequest: initialReq
        )

        let macCred = ApnsTestFixtures.makeCredential(deviceId: "mac-dev-1", credential: "tok-mac")
        let iosCred = ApnsTestFixtures.makeCredential(deviceId: "ios-dev-1", credential: "tok-ios")
        let macCredStore = InMemoryHubCredentialStore(initialCredential: macCred)
        let iosCredStore = InMemoryHubCredentialStore(initialCredential: iosCred)

        let macStore = KotoStore(
            hubRouter: HubConnectionRouter(credentialStore: macCredStore, dialer: casHub.makeDialer(deviceId: macCred.deviceId)),
            credentialStore: macCredStore
        )
        let iosStore = KotoStore(credentialStore: iosCredStore)
        iosStore.applySessionSnapshot(
            KotoSessionSnapshot(
                epochId: "m-epoch-1",
                sessionSeq: 2,
                session: TestFixtures.makeSession(sessionId: "sess-remote-race", machineId: "machine-remote-1"),
                queuedTurns: [],
                pendingRuntimeRequests: [initialReq],
                recentEvents: [],
                generatedAt: "2026-12-12T09:00:00Z"
            )
        )

        let rrPayload = ApnsTestFixtures.makeApnsPayload(
            action: .notify,
            kind: .runtimeRequest,
            approvalId: "rr-race-1",
            sessionId: "sess-remote-race"
        )
        let iosNotifCenter = SpyNotificationCenterController(
            authorizationStatus: .authorized,
            delivered: [ApnsDeliveredNotificationRecord(identifier: "ios-rr-banner-1", payload: rrPayload)]
        )
        let iosCoordinator = ApnsNotificationCoordinator(
            store: iosStore,
            httpClient: HubApprovalsHTTPClient(credentialStore: iosCredStore, transport: casHub.makeHTTPTransport(deviceId: iosCred.deviceId)),
            notificationCenter: iosNotifCenter,
            preferenceStore: InMemoryApnsPreferenceStore()
        )

        macStore.start()
        let macConnected = await waitUntil {
            macStore.isHubConnected && macStore.sessionsById["sess-remote-race"] != nil
        }
        #expect(macConnected == true)
        macStore.applySessionSnapshot(
            KotoSessionSnapshot(
                epochId: "m-epoch-1",
                sessionSeq: 2,
                session: TestFixtures.makeSession(sessionId: "sess-remote-race", machineId: "machine-remote-1"),
                queuedTurns: [],
                pendingRuntimeRequests: [initialReq],
                recentEvents: [],
                generatedAt: "2026-12-12T09:00:00Z"
            )
        )

        // Race: macOS approves over WSS concurrently with iOS lock-screen 1-RTT quick-decline!
        async let macRespond: Void = macStore.respondToRuntimeRequest(
            sessionId: "sess-remote-race",
            requestId: "rr-race-1",
            decision: .accept,
            clientActionId: "mac-accept-rr-race"
        )
        async let iosQuickDecline = iosCoordinator.handleNotificationAction(
            actionIdentifier: KotoApnsConstants.actionQuickDecline,
            payload: rrPayload,
            clientActionId: "ios-decline-rr-race"
        )

        try await macRespond
        let iosOutcome = await iosQuickDecline

        guard case .quickDeclined(let quickRes) = iosOutcome else {
            Issue.record("Expected iOS quick-decline to converge cleanly, got \(iosOutcome)")
            await macStore.stop()
            return
        }

        // First-Response-Wins: either iOS won (.declined -> macOS got already_resolved notice)
        // OR macOS won (.accept -> iOS got already_resolved silent convergence).
        if quickRes.outcome == .declined {
            #expect(macStore.lastNotice == .alreadyResolvedOnAnotherDevice(requestId: "rr-race-1"))
            #expect(casHub.winningRuntimeRequestDecision == .decline)
        } else {
            #expect(quickRes.outcome == .alreadyResolved)
            #expect(quickRes.code == .alreadyResolved)
            #expect(casHub.winningRuntimeRequestDecision == .accept)
        }

        // Both clients have ZERO pending runtime requests, and iOS banner is cleared with matching collapseId
        #expect(macStore.pendingRuntimeRequestCount == 0)
        #expect(iosStore.pendingRuntimeRequestCount == 0)
        #expect(iosNotifCenter.delivered.isEmpty)
        let withdrawal = try #require(casHub.emittedWithdrawals.first(where: { $0.approvalId == "rr-race-1" }))
        #expect(withdrawal.collapseId == rrPayload.collapseId)

        await macStore.stop()
    }

    // MARK: 7. Review Regression Tests — Monotonic Watermark & Phase-1 DispatchProposal machineOnline

    @Test("Monotonic terminal watermark blocks higher-seq replay AND stale applyDispatchProposalsList from resurrecting withdrawn approval")
    @MainActor
    func monotonicWatermarkBlocksHigherSeqReplayAndStaleListResurrection() async throws {
        let cred = ApnsTestFixtures.makeCredential()
        let credStore = InMemoryHubCredentialStore(initialCredential: cred)
        let store = KotoStore(credentialStore: credStore)

        // 1. iOS was backgrounded at lastHubSeq = 10 in hub-epoch-1
        store.applyHubDirectorySnapshot(
            KotoHubDirectorySnapshot(
                epochId: "hub-epoch-1",
                hubSeq: 10,
                hub: ApnsTestFixtures.makeHubState(epochId: "hub-epoch-1", hubSeq: 10),
                machines: [TestFixtures.makeMachineState(machineId: "machine-remote-1", name: "Mac Studio", status: .online)],
                projects: [TestFixtures.makeProject(projectId: "proj-koto", machineId: "machine-remote-1")],
                sessions: [],
                pendingDispatchProposals: [],
                generatedAt: "2026-12-12T09:00:00Z"
            ),
            markRemoteSessionDetailsStale: false
        )
        #expect(store.lastHubSeq == 10)
        #expect(store.pendingDispatchProposalCount == 0)

        // 2. While backgrounded, dp-bg-15 was created at seq 15 & approved on Mac -> iOS receives silent withdraw
        //    Watermark is recorded with lastHubSeq = 10 (< 15!)
        let withdrawPayload = ApnsTestFixtures.makeApnsPayload(
            action: .withdraw,
            kind: .dispatchProposal,
            approvalId: "dp-bg-15",
            status: .approved
        )
        store.ingestApnsWithdrawalPayload(withdrawPayload)

        // 3. Phase-2 WSS replays `dispatch.proposal.created` with seq = 15 (> watermark.hubSeq = 10!)
        let stalePending = ApnsTestFixtures.makeDispatchProposal(proposalId: "dp-bg-15", status: .pending)
        let createdPayload = try KotoJSONCodec.encodeToObject(KotoDispatchProposalCreatedPayload(proposal: stalePending))
        store.applyHubEvent(
            KotoEventFrame(
                channel: "events",
                event: "dispatch.proposal.created",
                seq: 15,
                epochId: "hub-epoch-1",
                timestamp: "2026-12-12T09:01:00Z",
                payload: createdPayload
            )
        )
        #expect(store.lastHubSeq == 15)
        #expect(store.pendingDispatchProposalCount == 0)
        #expect(store.dispatchProposalsById["dp-bg-15"]?.status != .pending)

        // 4. Phase-2 `applyDispatchProposalsList` arrives with a stale `.pending` row (both incremental & replaceAll)
        store.applyDispatchProposalsList([stalePending], replaceAll: false)
        #expect(store.pendingDispatchProposalCount == 0)
        #expect(store.dispatchProposalsById["dp-bg-15"]?.status == .approved)

        store.applyDispatchProposalsList([stalePending], replaceAll: true)
        #expect(store.pendingDispatchProposalCount == 0)
        #expect(store.dispatchProposalsById["dp-bg-15"]?.status == .approved)
    }

    @Test("Phase-1 DispatchProposal honors snapshot.machineOnline before WSS connects AND fails closed before machinesById populates")
    @MainActor
    func phase1DispatchProposalHonorsMachineOnlineBeforeAndDuringWssConnect() async throws {
        let cred = ApnsTestFixtures.makeCredential()
        let credStore = InMemoryHubCredentialStore(initialCredential: cred)
        let store = KotoStore(credentialStore: credStore)
        let futureExpiry = "2099-12-12T09:15:00Z"

        let proposal = ApnsTestFixtures.makeDispatchProposal(
            proposalId: "dp-phase1-online",
            status: .pending,
            machineId: "machine-phase1",
            machineName: "Mac Mini",
            expiresAt: futureExpiry
        )

        // Case (a1): Before WSS connects, Phase-1 snapshot with machineOnline == true shows target Machine online
        #expect(store.isHubConnected == false)
        #expect(store.machinesById["machine-phase1"] == nil)
        store.ingestApprovalSnapshot(
            KotoApprovalSnapshotResponse(
                kind: .dispatchProposal,
                approvalId: proposal.proposalId,
                status: .pending,
                collapseId: KotoApnsConstants.buildCollapseId(kind: .dispatchProposal, approvalId: proposal.proposalId),
                remainingTtlMs: 600_000,
                expiresAt: futureExpiry,
                machineId: "machine-phase1",
                machineName: "Mac Mini",
                machineStatus: .online,
                machineOnline: true,
                projectId: "proj-koto",
                projectName: "Koto",
                dispatchProposal: proposal,
                epochId: "hub-epoch-1",
                hubSeq: 20,
                fetchedAt: "2026-12-12T09:05:00Z"
            )
        )
        #expect(store.isTargetMachineOnlineForDispatch("machine-phase1") == true)
        // Approve still requires Hub WSS connection
        #expect(store.isDispatchProposalApprovable(proposal) == false)

        // Case (a2): Before WSS connects, Phase-1 snapshot with machineOnline == false immediately reports offline & disables Approve
        store.ingestApprovalSnapshot(
            KotoApprovalSnapshotResponse(
                kind: .dispatchProposal,
                approvalId: proposal.proposalId,
                status: .pending,
                collapseId: KotoApnsConstants.buildCollapseId(kind: .dispatchProposal, approvalId: proposal.proposalId),
                remainingTtlMs: 600_000,
                expiresAt: futureExpiry,
                machineId: "machine-phase1",
                machineName: "Mac Mini",
                machineStatus: .offline,
                machineOnline: false,
                projectId: "proj-koto",
                projectName: "Koto",
                dispatchProposal: proposal,
                epochId: "hub-epoch-1",
                hubSeq: 21,
                fetchedAt: "2026-12-12T09:05:05Z"
            )
        )
        #expect(store.isTargetMachineOnlineForDispatch("machine-phase1") == false)
        #expect(store.isDispatchProposalApprovable(proposal) == false)

        // Case (b): Hub WSS transitions to connected BEFORE `machinesById` populates -> MUST still fail closed!
        store.hubConnectionState = .connected(
            HubConnectedInfo(
                hubId: cred.hubId,
                deviceId: cred.deviceId,
                epochId: "hub-epoch-1",
                protocolVersion: KotoProtocolMetadata.protocolVersion,
                peerRole: .hub,
                negotiatedCapabilities: ["hub-events", "dispatch-proposals"],
                hubUrl: cred.hubUrl,
                wsUrl: cred.wsUrl
            )
        )
        #expect(store.isHubConnected == true)
        #expect(store.machinesById["machine-phase1"] == nil)
        #expect(store.isTargetMachineOnlineForDispatch("machine-phase1") == false)
        #expect(store.isDispatchProposalApprovable(proposal) == false)

        // Live WSS directory snapshot later populates `machinesById` with `.online` -> supersedes Phase-1 override cleanly!
        store.applyHubDirectorySnapshot(
            KotoHubDirectorySnapshot(
                epochId: "hub-epoch-1",
                hubSeq: 22,
                hub: ApnsTestFixtures.makeHubState(epochId: "hub-epoch-1", hubSeq: 22),
                machines: [TestFixtures.makeMachineState(machineId: "machine-phase1", name: "Mac Mini", status: .online)],
                projects: [TestFixtures.makeProject(projectId: "proj-koto", machineId: "machine-phase1")],
                sessions: [],
                pendingDispatchProposals: [proposal],
                generatedAt: "2026-12-12T09:05:10Z"
            ),
            markRemoteSessionDetailsStale: false
        )
        #expect(store.phase1MachineOnlineByMachineId.isEmpty)
        #expect(store.isTargetMachineOnlineForDispatch("machine-phase1") == true)
        #expect(store.isDispatchProposalApprovable(proposal) == true)
    }
}

// MARK: - Concurrency & Shared Atomic CAS Test Harness Helpers

private final class SendableBox<T: Sendable>: @unchecked Sendable {
    private let lock = NSLock()
    private var _value: T

    init(_ value: T) {
        self._value = value
    }

    var value: T {
        get { lock.withLock { _value } }
        set { lock.withLock { _value = newValue } }
    }
}

private actor AsyncGate {
    private var isOpen = false
    private var waiters: [CheckedContinuation<Void, Never>] = []

    func wait() async {
        if isOpen { return }
        await withCheckedContinuation { cont in
            waiters.append(cont)
        }
    }

    func open() {
        isOpen = true
        let pending = waiters
        waiters.removeAll()
        for waiter in pending {
            waiter.resume()
        }
    }
}

/// Thread-safe atomic-CAS mock Hub coordinating multiple `KotoStore` WSS clients + 1-RTT HTTP requests
/// and recording APNs `apns-collapse-id` withdrawals for multi-device race verification.
private final class SharedAtomicCasHubHarness: @unchecked Sendable {
    private let lock = NSLock()
    private var proposal: KotoDispatchProposal
    private var runtimeRequest: KotoRuntimeRequest
    private var hubSeq: Int = 10
    private var _emittedWithdrawals: [KotoApnsApprovalNotificationPayload] = []

    var emittedWithdrawals: [KotoApnsApprovalNotificationPayload] {
        lock.withLock { _emittedWithdrawals }
    }

    var winningRuntimeRequestDecision: KotoRuntimeRequestDecision? {
        lock.withLock { runtimeRequest.decision }
    }

    init(proposal: KotoDispatchProposal, runtimeRequest: KotoRuntimeRequest) {
        self.proposal = proposal
        self.runtimeRequest = runtimeRequest
    }

    func makeDialer(deviceId: String) -> MockLoopbackDialer {
        MockLoopbackDialer { [self] _, _, _ in
            MockLoopbackConnection { frame, conn in
                await self.handleWssFrame(frame, connection: conn, deviceId: deviceId)
            }
        }
    }

    func makeHTTPTransport(deviceId: String) -> StubHTTPTransport {
        StubHTTPTransport { [self] request in
            let path = request.url?.path ?? ""
            if request.httpMethod == "POST", path == "/api/v1/approvals/quick-decline" {
                let body = try JSONDecoder().decode(KotoApprovalQuickDeclineRequest.self, from: request.httpBody ?? Data())
                if body.kind == .dispatchProposal {
                    let res = self.casResolveDispatchProposal(
                        proposalId: body.approvalId,
                        decision: .reject,
                        deviceId: deviceId,
                        clientActionId: body.clientActionId
                    )
                    let payload: KotoApprovalQuickDeclineResponse
                    switch res {
                    case .won(let updated, let seq):
                        payload = KotoApprovalQuickDeclineResponse(
                            outcome: .declined,
                            kind: .dispatchProposal,
                            approvalId: updated.proposalId,
                            status: .rejected,
                            collapseId: KotoApnsConstants.buildCollapseId(kind: .dispatchProposal, approvalId: updated.proposalId),
                            resolvedAt: updated.resolvedAt,
                            resolvedByClientActionId: updated.resolvedByClientActionId,
                            dispatchProposal: updated,
                            epochId: "hub-epoch-1",
                            hubSeq: seq
                        )
                    case .alreadyResolved(let current, let seq):
                        payload = KotoApprovalQuickDeclineResponse(
                            outcome: .alreadyResolved,
                            code: .alreadyResolved,
                            kind: .dispatchProposal,
                            approvalId: current.proposalId,
                            status: KotoStore.snapshotStatus(for: current.status),
                            collapseId: KotoApnsConstants.buildCollapseId(kind: .dispatchProposal, approvalId: current.proposalId),
                            resolvedAt: current.resolvedAt,
                            resolvedByClientActionId: current.resolvedByClientActionId,
                            dispatchProposal: current,
                            epochId: "hub-epoch-1",
                            hubSeq: seq
                        )
                    }
                    return try StubHTTPTransport.jsonResponse(for: request, body: payload)
                } else {
                    let res = self.casResolveRuntimeRequest(
                        requestId: body.approvalId,
                        decision: .decline,
                        clientActionId: body.clientActionId
                    )
                    let payload: KotoApprovalQuickDeclineResponse
                    switch res {
                    case .won(let updated, let seq):
                        payload = KotoApprovalQuickDeclineResponse(
                            outcome: .declined,
                            kind: .runtimeRequest,
                            approvalId: updated.requestId,
                            status: .resolved,
                            collapseId: KotoApnsConstants.buildCollapseId(kind: .runtimeRequest, approvalId: updated.requestId),
                            resolvedAt: updated.resolvedAt,
                            resolvedByClientActionId: updated.resolvedByClientActionId,
                            runtimeRequest: updated,
                            epochId: "hub-epoch-1",
                            hubSeq: seq
                        )
                    case .alreadyResolved(let current, let seq):
                        payload = KotoApprovalQuickDeclineResponse(
                            outcome: .alreadyResolved,
                            code: .alreadyResolved,
                            kind: .runtimeRequest,
                            approvalId: current.requestId,
                            status: .resolved,
                            collapseId: KotoApnsConstants.buildCollapseId(kind: .runtimeRequest, approvalId: current.requestId),
                            resolvedAt: current.resolvedAt,
                            resolvedByClientActionId: current.resolvedByClientActionId,
                            runtimeRequest: current,
                            epochId: "hub-epoch-1",
                            hubSeq: seq
                        )
                    }
                    return try StubHTTPTransport.jsonResponse(for: request, body: payload)
                }
            }
            throw KotoCoreError.transportClosed("Unhandled HTTP route: \(path)")
        }
    }

    private func handleWssFrame(
        _ frame: KotoWireFrame,
        connection conn: MockLoopbackConnection,
        deviceId: String
    ) async {
        switch frame {
        case .hello:
            conn.pushServerFrame(.helloAck(KotoHelloAckFrame(
                protocolVersion: KotoProtocolMetadata.protocolVersion,
                role: .hub,
                capabilities: ["stream-mux", "hub-events", "dispatch-proposals", "apns-push"],
                epochId: "hub-epoch-1",
                heartbeatIntervalMs: 30_000
            )))

        case .sub(let sub):
            if sub.channel == "events" {
                let seq = lock.withLock { hubSeq }
                conn.pushServerFrame(.res(KotoResFrame(
                    id: sub.id,
                    ok: true,
                    result: try? KotoJSONCodec.encodeToValue(
                        KotoHubSubscribeAckResult(
                            mode: .upToDate,
                            epochId: "hub-epoch-1",
                            hubSeq: seq,
                            replayCount: 0
                        )
                    )
                )))
            }

        case .req(let req):
            switch req.method {
            case "hub.directory.snapshot":
                let (currentProposal, seq) = lock.withLock { (proposal, hubSeq) }
                let snap = KotoHubDirectorySnapshot(
                    epochId: "hub-epoch-1",
                    hubSeq: seq,
                    hub: ApnsTestFixtures.makeHubState(hubSeq: seq),
                    machines: [TestFixtures.makeMachineState(machineId: "machine-remote-1", name: "Mac Studio", status: .online)],
                    projects: [TestFixtures.makeProject(projectId: "proj-koto", machineId: "machine-remote-1")],
                    sessions: [TestFixtures.makeSession(sessionId: "sess-remote-race", projectId: "proj-koto", machineId: "machine-remote-1")],
                    pendingDispatchProposals: currentProposal.status == .pending ? [currentProposal] : [],
                    generatedAt: "2026-12-12T09:00:00Z"
                )
                conn.pushServerFrame(.res(KotoResFrame(
                    id: req.id,
                    ok: true,
                    result: try? KotoJSONCodec.encodeToValue(snap)
                )))

            case "dispatch.proposal.get":
                let (currentProposal, seq) = lock.withLock { (proposal, hubSeq) }
                conn.pushServerFrame(.res(KotoResFrame(
                    id: req.id,
                    ok: true,
                    result: try? KotoJSONCodec.encodeToValue(
                        KotoDispatchProposalGetResult(
                            proposal: currentProposal,
                            targetMachineStatus: .online,
                            epochId: "hub-epoch-1",
                            hubSeq: seq
                        )
                    )
                )))

            case "dispatch.proposal.respond":
                guard let params = req.params,
                      let decoded = try? KotoJSONCodec.decode(KotoDispatchProposalRespondParams.self, from: params) else {
                    return
                }
                let res = casResolveDispatchProposal(
                    proposalId: decoded.proposalId,
                    decision: decoded.decision,
                    deviceId: deviceId,
                    clientActionId: req.clientActionId ?? UUID().uuidString
                )
                switch res {
                case .won(let updated, let seq):
                    conn.pushServerFrame(.res(KotoResFrame(
                        id: req.id,
                        ok: true,
                        result: try? KotoJSONCodec.encodeToValue(
                            KotoDispatchProposalRespondResult(
                                proposal: updated,
                                dispatched: updated.status == .approved,
                                epochId: "hub-epoch-1",
                                hubSeq: seq
                            )
                        )
                    )))
                case .alreadyResolved(let current, _):
                    conn.pushServerFrame(.res(KotoResFrame(
                        id: req.id,
                        ok: false,
                        error: KotoError(
                            code: .alreadyResolved,
                            message: "Dispatch Proposal already resolved",
                            retryable: false,
                            details: [
                                "currentStatus": .string(current.status == .approved ? "approved" : "rejected"),
                            ]
                        )
                    )))
                }

            case "hub.machine.proxy":
                guard let params = req.params,
                      let proxy = try? KotoJSONCodec.decode(KotoHubMachineProxyParams.self, from: params),
                      proxy.method == "session.runtime_request.respond",
                      let innerParams = proxy.params,
                      let decoded = try? KotoJSONCodec.decode(KotoSessionRuntimeRequestRespondParams.self, from: innerParams) else {
                    return
                }
                let res = casResolveRuntimeRequest(
                    requestId: decoded.requestId,
                    decision: decoded.decision,
                    clientActionId: req.clientActionId ?? UUID().uuidString
                )
                switch res {
                case .won(let updated, _):
                    let innerResult = try? KotoJSONCodec.encodeToValue(
                        KotoSessionRuntimeRequestRespondResult(
                            sessionId: updated.sessionId,
                            request: updated,
                            epochId: "m-epoch-1",
                            sessionSeq: 3
                        )
                    )
                    let outerResult: KotoJSONValue = .object([
                        "machineId": .string(proxy.machineId),
                        "method": .string(proxy.method),
                        "result": innerResult ?? .object([:]),
                    ])
                    conn.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: outerResult)))
                case .alreadyResolved:
                    conn.pushServerFrame(.res(KotoResFrame(
                        id: req.id,
                        ok: false,
                        error: KotoError(
                            code: .alreadyResolved,
                            message: "Runtime Request already resolved",
                            retryable: false
                        )
                    )))
                }

            default:
                conn.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: .object([:]))))
            }

        default:
            break
        }
    }

    private enum CasOutcome<T> {
        case won(T, Int)
        case alreadyResolved(T, Int)
    }

    private func casResolveDispatchProposal(
        proposalId: String,
        decision: KotoDispatchProposalDecision,
        deviceId: String,
        clientActionId: String
    ) -> CasOutcome<KotoDispatchProposal> {
        lock.withLock {
            guard proposal.proposalId == proposalId, proposal.status == .pending else {
                return .alreadyResolved(proposal, hubSeq)
            }
            hubSeq += 1
            let nextStatus: KotoDispatchProposalStatus = (decision == .approve) ? .approved : .rejected
            let updated = ApnsTestFixtures.makeDispatchProposal(
                proposalId: proposal.proposalId,
                status: nextStatus,
                resolvedAt: "2026-12-12T09:03:00Z",
                resolvedByDeviceId: deviceId,
                resolvedByClientActionId: clientActionId
            )
            proposal = updated
            _emittedWithdrawals.append(
                ApnsTestFixtures.makeApnsPayload(
                    action: .withdraw,
                    kind: .dispatchProposal,
                    approvalId: updated.proposalId,
                    status: nextStatus == .approved ? .approved : .rejected
                )
            )
            return .won(updated, hubSeq)
        }
    }

    private func casResolveRuntimeRequest(
        requestId: String,
        decision: KotoRuntimeRequestDecision,
        clientActionId: String
    ) -> CasOutcome<KotoRuntimeRequest> {
        lock.withLock {
            guard runtimeRequest.requestId == requestId, runtimeRequest.status == .pending else {
                return .alreadyResolved(runtimeRequest, hubSeq)
            }
            hubSeq += 1
            let updated = KotoRuntimeRequest(
                requestId: runtimeRequest.requestId,
                sessionId: runtimeRequest.sessionId,
                turnId: runtimeRequest.turnId,
                kind: runtimeRequest.kind,
                status: .resolved,
                title: runtimeRequest.title,
                message: runtimeRequest.message,
                toolCall: runtimeRequest.toolCall,
                options: runtimeRequest.options,
                decision: decision,
                resolvedByClientActionId: clientActionId,
                createdAt: runtimeRequest.createdAt,
                resolvedAt: "2026-12-12T09:03:05Z"
            )
            runtimeRequest = updated
            _emittedWithdrawals.append(
                ApnsTestFixtures.makeApnsPayload(
                    action: .withdraw,
                    kind: .runtimeRequest,
                    approvalId: updated.requestId,
                    status: .resolved,
                    sessionId: updated.sessionId
                )
            )
            return .won(updated, hubSeq)
        }
    }
}

extension ApnsApprovalLoopTests {
    @Test @MainActor func notificationWithdrawalRetiresOnlyTargetAndRejectsLateSnapshot() throws {
        let store = KotoStore(cache: nil)
        store.mindBinding = .init(status: "online", displayName: "A", bindingId: "b", sessionId: "s")
        let date = "2026-12-31T00:00:00Z"
        func snapshot(_ id: String) -> KotoApprovalSnapshotResponse {
            let approval = KotoMindApproval(requestId: id, title: "读取", target: "目录", impact: "列出文件",
                command: "ls", choices: [.once], bindingId: "b", sessionId: "s", turnId: "t",
                messageId: id, createdAt: date, status: .pending, actionable: true)
            return .init(mindMessage: .init(messageId: id, sessionId: "s", role: .assistant, approval: approval,
                text: "", turnId: "t", createdAt: date), kind: .mindApproval, approvalId: id, status: .pending,
                collapseId: "koto-ma-" + id, machineId: "b", machineStatus: .online, machineOnline: true,
                epochId: "e", hubSeq: 2, fetchedAt: date)
        }
        store.ingestApprovalSnapshot(snapshot("one"))
        store.ingestApprovalSnapshot(snapshot("two"))
        #expect(store.totalPendingApprovalCount == 2)
        store.ingestApnsWithdrawalPayload(.init(action: .withdraw, kind: .mindApproval, approvalId: "one",
            collapseId: "koto-ma-one", machineId: "b", category: KotoApnsConstants.categoryMindApproval,
            status: .expired, timestamp: date))
        store.ingestApprovalSnapshot(snapshot("one"))
        #expect(store.totalPendingApprovalCount == 1)
        #expect(store.mindRequests.first { $0.messageId == "one" }?.approval?.status == .expired)
        #expect(store.mindRequests.first { $0.messageId == "two" }?.approval?.status == .pending)
        #expect(try KotoApnsConstants.wireKindSegment(for: .mindQuestion) == "mind_question")
        #expect(KotoApnsConstants.buildCollapseId(kind: .mindQuestion, approvalId: "two") == "koto-mq-two")
    }
}
