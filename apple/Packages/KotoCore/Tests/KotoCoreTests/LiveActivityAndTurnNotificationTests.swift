import Foundation
import KotoProtocol
import Testing
@testable import KotoCore

@Suite("Live Activity Presentation Model, Deep Links & Turn Notifications (#182)")
struct LiveActivityAndTurnNotificationTests {

    // MARK: - Slice 1: Shared Live Activity Presentation Model & Deep Links

    @Test("Presentation model sorts rows by strict priority, maps pure-Chinese labels, and resolves top deep link")
    func presentationModelPrioritySortingAndChineseCopy() throws {
        let aggregate = KotoApnsActivityAggregateState(
            activeCount: 4,
            updatedAt: "2026-12-25T10:05:00Z",
            activities: [
                KotoApnsActivityRow(
                    rowKey: "session:s-done",
                    kind: .codingSession,
                    machineId: "m-1",
                    projectName: "Koto",
                    sessionId: "s-done",
                    title: "整理文档",
                    phase: .completed,
                    statusLabel: "已完成",
                    updatedAt: "2026-12-25T10:04:00Z",
                    deepLink: "koto://session/s-done"
                ),
                KotoApnsActivityRow(
                    rowKey: "session:s-run",
                    kind: .codingSession,
                    machineId: "m-1",
                    projectName: "Koto",
                    sessionId: "s-run",
                    title: "实现推送协调器",
                    phase: .running,
                    statusLabel: "运行中",
                    updatedAt: "2026-12-25T10:03:00Z",
                    deepLink: "koto://session/s-run"
                ),
                KotoApnsActivityRow(
                    rowKey: "session:s-fail",
                    kind: .codingSession,
                    machineId: "m-1",
                    projectName: "Koto",
                    sessionId: "s-fail",
                    title: "修复构建失败",
                    phase: .failed,
                    statusLabel: "失败",
                    updatedAt: "2026-12-25T10:02:00Z",
                    deepLink: "koto://session/s-fail"
                ),
                KotoApnsActivityRow(
                    rowKey: "dp:dp-1",
                    kind: .dispatchProposal,
                    machineId: "m-1",
                    projectName: "Koto",
                    approvalId: "dp-1",
                    title: "跨设备新建会话",
                    phase: .waitingForApproval,
                    statusLabel: "等待审批",
                    updatedAt: "2026-12-25T10:01:00Z",
                    deepLink: "koto://approvals/dispatch_proposal/dp-1"
                ),
                KotoApnsActivityRow(
                    rowKey: "session:s-start",
                    kind: .codingSession,
                    machineId: "m-1",
                    projectName: "Koto",
                    sessionId: "s-start",
                    title: "连接远程设备",
                    phase: .starting,
                    statusLabel: "连接中",
                    updatedAt: "2026-12-25T10:04:30Z",
                    deepLink: "koto://session/s-start"
                ),
            ]
        )

        let propsJSON = try #require(KotoLiveActivityPresentationModel.encodeProps(aggregate))
        let model = KotoLiveActivityPresentationModel(propsJSON: propsJSON, isStale: false)

        #expect(model.rows.map(\.id) == [
            "dp:dp-1",
            "session:s-fail",
            "session:s-start",
            "session:s-run",
            "session:s-done",
        ])
        #expect(model.rows[0].statusLabel == "等待审批")
        #expect(model.rows[1].statusLabel == "失败")
        #expect(model.rows[2].statusLabel == "连接中")
        #expect(model.rows[3].statusLabel == "运行中")
        #expect(model.rows[4].statusLabel == "已完成")
        #expect(model.expandedRows.count == 3)
        #expect(model.bannerRows.count == 5)
        #expect(model.attentionCount == 1)
        #expect(model.activeCount == 4)
        #expect(model.headerSummary == "1 项待处理")
        #expect(model.mediumBannerSummary == "4 个会话运行中 · 1 项待处理")
        #expect(model.hasFailed)
        #expect(model.minimalIcon == .approval)
        #expect(model.compactTrailing == .label("等待审批", tone: .attention))
        #expect(model.deepLink == "koto://approvals/dispatch_proposal/dp-1")
        #expect(model.deepLinkURL == URL(string: "koto://approvals/dispatch_proposal/dp-1"))

        // The ringing session can be outside the visible rows.
        for url in ["koto://session/s-other", "koto://sessions"] {
            let alert = KotoLiveActivityPresentationModel(propsJSON: propsJSON, alertURL: url)
            #expect(alert.deepLinkURL == URL(string: url))
            #expect(alert.rows == model.rows)
        }
    }

    @Test("Presentation model dims unfinished rows to 状态过期 when isStale while keeping completed and failed intact")
    func presentationModelStaleDimming() throws {
        let aggregate = KotoApnsActivityAggregateState(
            activeCount: 2,
            updatedAt: "2026-12-25T10:00:00Z",
            activities: [
                KotoApnsActivityRow(
                    rowKey: "session:s-run",
                    kind: .codingSession,
                    machineId: "m-1",
                    sessionId: "s-run",
                    title: "长任务",
                    phase: .running,
                    statusLabel: "运行中",
                    updatedAt: "2026-12-25T10:00:00Z",
                    deepLink: "koto://session/s-run"
                ),
                KotoApnsActivityRow(
                    rowKey: "session:s-input",
                    kind: .codingSession,
                    machineId: "m-1",
                    sessionId: "s-input",
                    title: "补充提问",
                    phase: .waitingForInput,
                    statusLabel: "等待回复",
                    updatedAt: "2026-12-25T09:59:00Z",
                    deepLink: "koto://session/s-input"
                ),
                KotoApnsActivityRow(
                    rowKey: "session:s-done",
                    kind: .codingSession,
                    machineId: "m-1",
                    sessionId: "s-done",
                    title: "已完成任务",
                    phase: .completed,
                    statusLabel: "已完成",
                    updatedAt: "2026-12-25T09:58:00Z",
                    deepLink: "koto://session/s-done"
                ),
                KotoApnsActivityRow(
                    rowKey: "session:s-fail",
                    kind: .codingSession,
                    machineId: "m-1",
                    sessionId: "s-fail",
                    title: "失败任务",
                    phase: .failed,
                    statusLabel: "失败",
                    updatedAt: "2026-12-25T09:57:00Z",
                    deepLink: "koto://session/s-fail"
                ),
            ]
        )

        let propsJSON = try #require(KotoLiveActivityPresentationModel.encodeProps(aggregate))
        let staleModel = KotoLiveActivityPresentationModel(propsJSON: propsJSON, isStale: true)

        #expect(staleModel.isStale == true)
        #expect(staleModel.activeCount == 0)
        #expect(staleModel.attentionCount == 0)
        // Failed stays priority 1 and NOT dimmed; completed stays NOT dimmed; unfinished rows become stale + dimmed
        #expect(staleModel.rows.first?.id == "session:s-fail")
        #expect(staleModel.rows.first?.phase == .failed)
        #expect(staleModel.rows.first?.statusLabel == "失败")
        #expect(staleModel.rows.first?.isDimmed == false)

        let doneRow = try #require(staleModel.rows.first(where: { $0.id == "session:s-done" }))
        #expect(doneRow.phase == .completed)
        #expect(doneRow.statusLabel == "已完成")
        #expect(doneRow.isDimmed == false)

        let runRow = try #require(staleModel.rows.first(where: { $0.id == "session:s-run" }))
        #expect(runRow.phase == .stale)
        #expect(runRow.statusLabel == "状态过期")
        #expect(runRow.isDimmed == true)

        let inputRow = try #require(staleModel.rows.first(where: { $0.id == "session:s-input" }))
        #expect(inputRow.phase == .stale)
        #expect(inputRow.statusLabel == "状态过期")
        #expect(inputRow.isDimmed == true)
    }

    @Test("Presentation model handles running-only compact indicator, all-completed, all-stale, and malformed JSON gracefully")
    func presentationModelSummariesAndResilience() throws {
        // Running only -> compact trailing indicator + N 个会话运行中
        let runningAgg = KotoApnsActivityAggregateState(
            activeCount: 2,
            updatedAt: "2026-12-25T10:00:00Z",
            activities: [
                KotoApnsActivityRow(
                    rowKey: "session:s-1",
                    kind: .codingSession,
                    machineId: "m-1",
                    sessionId: "s-1",
                    title: "运行任务",
                    phase: .running,
                    statusLabel: "运行中",
                    updatedAt: "2026-12-25T10:00:00Z",
                    deepLink: "koto://session/s-1"
                ),
            ]
        )
        let runningModel = KotoLiveActivityPresentationModel(
            propsJSON: try #require(KotoLiveActivityPresentationModel.encodeProps(runningAgg)),
            isStale: false
        )
        #expect(runningModel.headerSummary == "2 个会话运行中")
        #expect(runningModel.compactTrailing == .runningIndicator)

        // Malformed / empty JSON falls back cleanly without crashing
        let malformed = KotoLiveActivityPresentationModel(
            propsJSON: "{not-valid-json",
            isStale: false,
            fallbackURL: "koto://sessions"
        )
        #expect(malformed.rows.isEmpty)
        #expect(malformed.activeCount == 0)
        #expect(malformed.headerSummary == "会话已完成")
        #expect(malformed.mediumBannerSummary == "会话已完成")
        #expect(malformed.expandedStatusSummary == "会话已完成")
        #expect(malformed.minimalIcon == .completed)
        #expect(malformed.compactTrailing == .label("已完成", tone: .completed))
        #expect(malformed.deepLinkURL == URL(string: "koto://sessions"))

        let emptyStale = KotoLiveActivityPresentationModel(propsJSON: "", isStale: true)
        #expect(emptyStale.headerSummary == "状态已过期")
        #expect(emptyStale.mediumBannerSummary == "状态已过期")
        #expect(emptyStale.expandedStatusSummary == "状态已过期")
        #expect(emptyStale.minimalIcon == .stale)
        #expect(emptyStale.compactTrailing == .label("状态过期", tone: .stale))
    }

    @Test("Presentation model caps banner to 5 rows, expanded to 3 rows, and maps all 7 phases to semantic icons and tones")
    func presentationModelRowCapsAndSemanticMappings() throws {
        let aggregate = KotoApnsActivityAggregateState(
            activeCount: 5,
            updatedAt: "2026-12-25T10:10:00Z",
            activities: [
                KotoApnsActivityRow(
                    rowKey: "session:s-6",
                    kind: .codingSession,
                    machineId: "m-1",
                    projectName: "Repo6",
                    sessionId: "s-6",
                    title: "第六条完成",
                    phase: .completed,
                    statusLabel: "已完成",
                    updatedAt: "2026-12-25T10:01:00Z",
                    deepLink: "koto://session/s-6"
                ),
                KotoApnsActivityRow(
                    rowKey: "session:s-5",
                    kind: .codingSession,
                    machineId: "m-1",
                    projectName: "Repo5",
                    sessionId: "s-5",
                    title: "第五条完成",
                    phase: .completed,
                    statusLabel: "已完成",
                    updatedAt: "2026-12-25T10:02:00Z",
                    deepLink: "koto://session/s-5"
                ),
                KotoApnsActivityRow(
                    rowKey: "session:s-4",
                    kind: .codingSession,
                    machineId: "m-1",
                    projectName: "Repo4",
                    sessionId: "s-4",
                    title: "运行任务",
                    phase: .running,
                    statusLabel: "运行中",
                    updatedAt: "2026-12-25T10:03:00Z",
                    deepLink: "koto://session/s-4"
                ),
                KotoApnsActivityRow(
                    rowKey: "session:s-3",
                    kind: .codingSession,
                    machineId: "m-1",
                    projectName: "Repo3",
                    sessionId: "s-3",
                    title: "启动中任务",
                    phase: .starting,
                    statusLabel: "连接中",
                    updatedAt: "2026-12-25T10:04:00Z",
                    deepLink: "koto://session/s-3"
                ),
                KotoApnsActivityRow(
                    rowKey: "session:s-2",
                    kind: .codingSession,
                    machineId: "m-1",
                    projectName: "Repo2",
                    sessionId: "s-2",
                    title: "失败任务",
                    phase: .failed,
                    statusLabel: "失败",
                    updatedAt: "2026-12-25T10:05:00Z",
                    deepLink: "koto://session/s-2"
                ),
                KotoApnsActivityRow(
                    rowKey: "session:s-1",
                    kind: .codingSession,
                    machineId: "m-1",
                    projectName: "Repo1",
                    sessionId: "s-1",
                    title: "等待补充回复",
                    phase: .waitingForInput,
                    statusLabel: "等待回复",
                    updatedAt: "2026-12-25T10:06:00Z",
                    deepLink: "koto://session/s-1"
                ),
            ]
        )

        let propsJSON = try #require(KotoLiveActivityPresentationModel.encodeProps(aggregate))
        let model = KotoLiveActivityPresentationModel(propsJSON: propsJSON, isStale: false)

        #expect(model.bannerRows.count == 5)
        #expect(model.expandedRows.count == 3)
        #expect(model.bannerRows.map(\.id) == [
            "session:s-1",
            "session:s-2",
            "session:s-3",
            "session:s-4",
            "session:s-5",
        ])
        #expect(model.compactTrailing == .label("等待回复", tone: .attention))
        #expect(model.leadingTone == .attention)
        #expect(model.primaryRow?.icon == .question)
        #expect(model.bannerRows[1].icon == .failed)
        #expect(model.bannerRows[2].icon == .starting)
        #expect(model.bannerRows[3].icon == .running)
        #expect(model.bannerRows[4].icon == .completed)
        #expect(KotoLiveActivityPresentationModel.icon(for: .waitingForApproval) == .approval)
        #expect(KotoLiveActivityPresentationModel.icon(for: .stale) == .stale)
        #expect(KotoLiveActivityPresentationModel.tone(for: .stale) == .stale)
    }

    @Test("KotoNotificationDeepLink parses session, mind, sessions, and approval deep links")
    func notificationDeepLinkParsing() {
        #expect(
            KotoNotificationDeepLink.parse("koto://session/sess%201")
                == .codingSession(sessionId: "sess 1")
        )
        #expect(
            KotoNotificationDeepLink.parse("koto://mind/mind-42")
                == .mindSession(sessionId: "mind-42")
        )
        #expect(
            KotoNotificationDeepLink.parse("koto://sessions")
                == .sessionsList
        )
        #expect(
            KotoNotificationDeepLink.parse("koto://approvals/dispatch_proposal/dp-101")
                == .approval(kind: .dispatchProposal, approvalId: "dp-101")
        )
        #expect(
            KotoNotificationDeepLink.parse("koto://approvals/mind_approval/m-303")
                == .approval(kind: .mindApproval, approvalId: "m-303")
        )
        #expect(
            KotoNotificationDeepLink.parse("koto://approvals/mind_question/m-404")
                == .approval(kind: .mindQuestion, approvalId: "m-404")
        )
        #expect(
            KotoNotificationDeepLink.parse("koto://approval/runtime_request/rr-202")
                == .approval(kind: .runtimeRequest, approvalId: "rr-202")
        )
        #expect(
            KotoNotificationDeepLink.parse("koto://approvals")
                == .approvalsList
        )
        #expect(
            KotoNotificationDeepLink.parse("https://example.com") == nil
        )
    }

    // MARK: - Slice 2: Turn Notification Payload Parsing & Live Activity HTTP Client

    @Test("KotoApnsPayloadParser distinguishes approval payloads and turn completion/failure payloads")
    func payloadParserHandlesTurnAndApprovalPayloads() throws {
        let turnUserInfo: [AnyHashable: Any] = [
            "aps": [
                "alert": ["title": "实现推送协调器", "body": "已完成 · Koto"],
                "category": KotoApnsConstants.categoryTurnNotification,
            ],
            "koto": [
                "action": "notify",
                "eventKind": "turn_completed",
                "sessionKind": "coding",
                "machineId": "machine-1",
                "projectName": "Koto",
                "sessionId": "sess-99",
                "turnId": "turn-7",
                "title": "实现推送协调器",
                "body": "已完成 · Koto",
                "deepLink": "koto://session/sess-99",
                "updatedAt": "2026-12-25T10:10:00Z",
                "timestamp": "2026-12-25T10:10:01Z",
            ],
        ]

        #expect(KotoApnsPayloadParser.parse(userInfo: turnUserInfo) == nil)
        let parsedTurn = try #require(KotoApnsPayloadParser.parseTurn(userInfo: turnUserInfo))
        #expect(parsedTurn.eventKind == .turnCompleted)
        #expect(parsedTurn.sessionKind == .coding)
        #expect(parsedTurn.sessionId == "sess-99")
        #expect(parsedTurn.deepLink == "koto://session/sess-99")

        if case .turn(let anyTurn) = KotoApnsPayloadParser.parseAny(userInfo: turnUserInfo) {
            #expect(anyTurn == parsedTurn)
        } else {
            Issue.record("Expected .turn from parseAny")
        }

        let mindFailedInfo: [AnyHashable: Any] = [
            "koto": [
                "action": "notify",
                "eventKind": "turn_failed",
                "sessionKind": "mind",
                "sessionId": "mind-88",
                "title": "助理",
                "body": "执行失败",
                "deepLink": "koto://mind/mind-88",
                "updatedAt": "2026-12-25T10:11:00Z",
                "timestamp": "2026-12-25T10:11:01Z",
            ],
        ]
        if case .turn(let mindTurn) = KotoApnsPayloadParser.parseAny(userInfo: mindFailedInfo) {
            #expect(mindTurn.eventKind == .turnFailed)
            #expect(mindTurn.sessionKind == .mind)
            #expect(mindTurn.sessionId == "mind-88")
        } else {
            Issue.record("Expected .turn for Mind failure notification")
        }
    }

    @Test("HubApprovalsHTTPClient sends device preferences, pushToStartToken, live-activity register/unregister, and activity snapshot")
    func httpClientLiveActivityAndPreferencesEndpoints() async throws {
        let cred = HubCredential(
            hubId: "hub-1",
            deviceId: "ios-dev-1",
            role: .client,
            credential: "secret-token",
            hubUrl: "https://hub.koto.test",
            wsUrl: "wss://hub.koto.test/ws",
            epochId: "epoch-1",
            enrolledAt: "2026-12-25T08:00:00Z"
        )
        let credStore = InMemoryHubCredentialStore(initialCredential: cred)
        let recorded = RecordedRequestsBox()

        let transport = ClosureHTTPTransport { request in
            recorded.append(request)
            let path = request.url?.path ?? ""
            let method = request.httpMethod ?? "GET"

            if method == "POST", path == "/api/v1/apns/devices" {
                let params = try JSONDecoder().decode(KotoApnsDeviceRegisterParams.self, from: request.httpBody ?? Data())
                #expect(params.pushToStartToken == String(repeating: "cd", count: 32))
                #expect(params.preferences == KotoApnsNotificationPreferences(
                    notificationsEnabled: true,
                    onlyWhenNeeded: true,
                    liveActivitiesEnabled: true
                ))
                return try ClosureHTTPTransport.json(
                    request: request,
                    body: KotoApnsDeviceRegisterResult(
                        registered: true,
                        apnsEnabled: true,
                        registration: KotoApnsDeviceRegistration(
                            deviceId: cred.deviceId,
                            deviceToken: params.deviceToken,
                            environment: params.environment ?? .sandbox,
                            bundleId: params.bundleId,
                            appVersion: params.appVersion,
                            pushToStartToken: params.pushToStartToken,
                            preferences: params.preferences,
                            registeredAt: "2026-12-25T10:00:00Z",
                            updatedAt: "2026-12-25T10:00:00Z"
                        )
                    )
                )
            }

            if method == "POST", path == "/api/v1/apns/live-activity" {
                let params = try JSONDecoder().decode(KotoApnsLiveActivityRegisterParams.self, from: request.httpBody ?? Data())
                #expect(params.activityId == "act-1")
                return try ClosureHTTPTransport.json(
                    request: request,
                    body: KotoApnsLiveActivityRegisterResult(
                        registered: true,
                        apnsEnabled: true,
                        deviceId: cred.deviceId,
                        activityPushToken: params.activityPushToken,
                        activityId: params.activityId,
                        environment: params.environment ?? .sandbox,
                        bundleId: params.bundleId,
                        updatedAt: "2026-12-25T10:01:00Z"
                    )
                )
            }

            if method == "DELETE", path.hasPrefix("/api/v1/apns/live-activity") {
                return try ClosureHTTPTransport.json(
                    request: request,
                    body: KotoApnsLiveActivityUnregisterResult(unregistered: true, removedCount: 1)
                )
            }

            if method == "GET", path == "/api/v1/apns/activity" {
                return try ClosureHTTPTransport.json(
                    request: request,
                    body: KotoApnsActivitySnapshotResult(
                        apnsEnabled: true,
                        aggregate: KotoApnsActivityAggregateState(
                            activeCount: 1,
                            updatedAt: "2026-12-25T10:02:00Z",
                            activities: [
                                KotoApnsActivityRow(
                                    rowKey: "session:s-1",
                                    kind: .codingSession,
                                    machineId: "m-1",
                                    sessionId: "s-1",
                                    title: "测试任务",
                                    phase: .running,
                                    statusLabel: "运行中",
                                    updatedAt: "2026-12-25T10:02:00Z",
                                    deepLink: "koto://session/s-1"
                                ),
                            ]
                        ),
                        epochId: "epoch-1",
                        hubSeq: 42,
                        fetchedAt: "2026-12-25T10:02:01Z"
                    )
                )
            }

            throw KotoCoreError.transportClosed("Unexpected \(method) \(path)")
        }

        let client = HubApprovalsHTTPClient(credentialStore: credStore, transport: transport)
        let deviceToken = String(repeating: "ab", count: 32)
        let ptsToken = String(repeating: "cd", count: 32)
        let activityToken = String(repeating: "ef", count: 32)
        let prefs = KotoApnsNotificationPreferences(
            notificationsEnabled: true,
            onlyWhenNeeded: true,
            liveActivitiesEnabled: true
        )

        let reg = try await client.registerDeviceToken(
            deviceToken,
            environment: .sandbox,
            bundleId: "dev.koto.ios",
            appVersion: "1.0.2",
            pushToStartToken: ptsToken,
            preferences: prefs
        )
        #expect(reg.registered == true)
        #expect(reg.registration.pushToStartToken == ptsToken)
        #expect(reg.registration.preferences == prefs)

        let laReg = try await client.registerLiveActivityToken(
            activityToken,
            activityId: "act-1",
            environment: .sandbox,
            bundleId: "dev.koto.ios"
        )
        #expect(laReg.registered == true)
        #expect(laReg.activityPushToken == activityToken)

        let snap = try await client.fetchActivitySnapshot()
        #expect(snap.aggregate.activeCount == 1)
        #expect(snap.hubSeq == 42)

        let laUnreg = try await client.unregisterLiveActivityToken(activityToken)
        #expect(laUnreg.unregistered == true)
        #expect(recorded.paths == [
            "POST /api/v1/apns/devices",
            "POST /api/v1/apns/live-activity",
            "GET /api/v1/apns/activity",
            "DELETE /api/v1/apns/live-activity/\(activityToken)",
        ])
    }

    // MARK: - Slice 3: Coordinator Preferences, Token Dedup/Retry, Foreground Reconcile, Local Arming, Suppression & Routing

    @Test("Three toggles persist and sync to Hub, and disabling Live Activities immediately ends active activities")
    @MainActor
    func threeTogglesSyncAndDisablingLiveActivitiesEndsActiveCards() async throws {
        let cred = Self.makeCredential()
        let credStore = InMemoryHubCredentialStore(initialCredential: cred)
        let store = KotoStore(credentialStore: credStore)
        let recorded = RecordedRequestsBox()
        let deviceRegistrations = DeviceRegisterPayloadsBox()

        let transport = ClosureHTTPTransport { request in
            recorded.append(request)
            let path = request.url?.path ?? ""
            let method = request.httpMethod ?? "GET"
            if method == "POST", path == "/api/v1/apns/devices" {
                let params = try JSONDecoder().decode(KotoApnsDeviceRegisterParams.self, from: request.httpBody ?? Data())
                deviceRegistrations.append(params)
                return try ClosureHTTPTransport.json(
                    request: request,
                    body: KotoApnsDeviceRegisterResult(
                        registered: true,
                        apnsEnabled: true,
                        registration: KotoApnsDeviceRegistration(
                            deviceId: cred.deviceId,
                            deviceToken: params.deviceToken,
                            environment: params.environment ?? .sandbox,
                            bundleId: params.bundleId,
                            appVersion: params.appVersion,
                            pushToStartToken: params.pushToStartToken,
                            preferences: params.preferences,
                            registeredAt: "2026-12-25T10:00:00Z",
                            updatedAt: "2026-12-25T10:00:00Z"
                        )
                    )
                )
            }
            if method == "DELETE", path.hasPrefix("/api/v1/apns/live-activity") {
                return try ClosureHTTPTransport.json(
                    request: request,
                    body: KotoApnsLiveActivityUnregisterResult(unregistered: true, removedCount: 1)
                )
            }
            if method == "DELETE", path.hasPrefix("/api/v1/apns/devices") {
                return try ClosureHTTPTransport.json(
                    request: request,
                    body: KotoApnsDeviceUnregisterResult(unregistered: true, removedCount: 1)
                )
            }
            if method == "GET", path == "/api/v1/apns/activity" {
                return try ClosureHTTPTransport.json(
                    request: request,
                    body: KotoApnsActivitySnapshotResult(
                        apnsEnabled: true,
                        aggregate: KotoApnsActivityAggregateState(
                            activeCount: 0,
                            updatedAt: "2026-12-25T10:00:00Z",
                            activities: []
                        ),
                        epochId: "epoch-1",
                        hubSeq: 1,
                        fetchedAt: "2026-12-25T10:00:00Z"
                    )
                )
            }
            throw KotoCoreError.transportClosed("Unexpected \(method) \(path)")
        }

        let liveController = SpyLiveActivityController(
            isEnabled: true,
            initialActiveIds: ["act-existing"]
        )
        let prefs = InMemoryApnsPreferenceStore(
            isPushEnabled: true,
            onlyWhenNeeded: false,
            liveActivitiesEnabled: true
        )
        let coordinator = ApnsNotificationCoordinator(
            store: store,
            httpClient: HubApprovalsHTTPClient(credentialStore: credStore, transport: transport),
            notificationCenter: StubAuthorizedNotificationCenter(),
            liveActivityController: liveController,
            preferenceStore: prefs,
            environment: .sandbox,
            bundleId: "dev.koto.ios",
            appVersion: "1.0.2"
        )

        let devToken = String(repeating: "aa", count: 32)
        let ptsToken = String(repeating: "bb", count: 32)
        await coordinator.bootstrap()
        await coordinator.handleDidRegisterForRemoteNotifications(hexToken: devToken)
        liveController.emitPushToStartToken(ptsToken)
        #expect(await waitForCondition { coordinator.pushToStartTokenHex == ptsToken && deviceRegistrations.count >= 2 })

        // Toggle onlyWhenNeeded ON -> persists & syncs to Hub
        await coordinator.setOnlyWhenNeeded(true)
        #expect(coordinator.onlyWhenNeeded == true)
        #expect(prefs.loadOnlyWhenNeeded() == true)
        #expect(deviceRegistrations.last?.preferences == KotoApnsNotificationPreferences(
            notificationsEnabled: true,
            onlyWhenNeeded: true,
            liveActivitiesEnabled: true
        ))

        // Toggle notifications OFF while Live Activities still ON -> keeps device row with notificationsEnabled=false & pushToStartToken intact!
        await coordinator.setPushEnabled(false)
        #expect(coordinator.notificationsEnabled == false)
        #expect(prefs.loadPushEnabled() == false)
        #expect(deviceRegistrations.last?.preferences == KotoApnsNotificationPreferences(
            notificationsEnabled: false,
            onlyWhenNeeded: true,
            liveActivitiesEnabled: true
        ))
        #expect(deviceRegistrations.last?.pushToStartToken == ptsToken)
        #expect(!recorded.paths.contains { $0.hasPrefix("DELETE /api/v1/apns/devices") })

        // Toggle Live Activities OFF -> immediately ends local activities, unregisters live-activity token, and syncs/clears
        await coordinator.setLiveActivitiesEnabled(false)
        #expect(coordinator.liveActivitiesEnabled == false)
        #expect(prefs.loadLiveActivitiesEnabled() == false)
        #expect(liveController.endAllCount == 1)
        #expect(liveController.activeActivityIds().isEmpty)
        #expect(recorded.paths.contains { $0.hasPrefix("DELETE /api/v1/apns/live-activity") })
    }

    @Test("Push-to-Start and Activity push tokens deduplicate identical values and retry after transient failure")
    @MainActor
    func tokenObservationDeduplicatesAndRetriesAfterFailure() async throws {
        let cred = Self.makeCredential()
        let credStore = InMemoryHubCredentialStore(initialCredential: cred)
        let store = KotoStore(credentialStore: credStore)
        let failLiveActivityOnce = AtomicFlag(true)
        let liveActivityPostCount = AtomicCounter()
        let devicePostCount = AtomicCounter()

        let transport = ClosureHTTPTransport { request in
            let path = request.url?.path ?? ""
            let method = request.httpMethod ?? "GET"
            if method == "POST", path == "/api/v1/apns/devices" {
                devicePostCount.increment()
                let params = try JSONDecoder().decode(KotoApnsDeviceRegisterParams.self, from: request.httpBody ?? Data())
                return try ClosureHTTPTransport.json(
                    request: request,
                    body: KotoApnsDeviceRegisterResult(
                        registered: true,
                        apnsEnabled: true,
                        registration: KotoApnsDeviceRegistration(
                            deviceId: cred.deviceId,
                            deviceToken: params.deviceToken,
                            environment: .sandbox,
                            pushToStartToken: params.pushToStartToken,
                            preferences: params.preferences,
                            registeredAt: "2026-12-25T10:00:00Z",
                            updatedAt: "2026-12-25T10:00:00Z"
                        )
                    )
                )
            }
            if method == "POST", path == "/api/v1/apns/live-activity" {
                liveActivityPostCount.increment()
                if failLiveActivityOnce.takeIfTrue() {
                    throw KotoCoreError.wire(KotoError(code: .internalError, message: "transient 500", retryable: true))
                }
                let params = try JSONDecoder().decode(KotoApnsLiveActivityRegisterParams.self, from: request.httpBody ?? Data())
                return try ClosureHTTPTransport.json(
                    request: request,
                    body: KotoApnsLiveActivityRegisterResult(
                        registered: true,
                        apnsEnabled: true,
                        deviceId: cred.deviceId,
                        activityPushToken: params.activityPushToken,
                        activityId: params.activityId,
                        environment: .sandbox,
                        bundleId: params.bundleId,
                        updatedAt: "2026-12-25T10:01:00Z"
                    )
                )
            }
            if method == "GET", path == "/api/v1/apns/activity" {
                return try ClosureHTTPTransport.json(
                    request: request,
                    body: KotoApnsActivitySnapshotResult(
                        apnsEnabled: true,
                        aggregate: KotoApnsActivityAggregateState(
                            activeCount: 1,
                            updatedAt: "2026-12-25T10:01:00Z",
                            activities: []
                        ),
                        epochId: "epoch-1",
                        hubSeq: 5,
                        fetchedAt: "2026-12-25T10:01:00Z"
                    )
                )
            }
            throw KotoCoreError.transportClosed("Unexpected \(method) \(path)")
        }

        let actToken = String(repeating: "ee", count: 32)
        let liveController = SpyLiveActivityController(
            isEnabled: true,
            initialActiveIds: ["act-1"],
            tokensById: ["act-1": actToken]
        )
        let coordinator = ApnsNotificationCoordinator(
            store: store,
            httpClient: HubApprovalsHTTPClient(credentialStore: credStore, transport: transport),
            notificationCenter: StubAuthorizedNotificationCenter(),
            liveActivityController: liveController,
            preferenceStore: InMemoryApnsPreferenceStore()
        )

        let devToken = String(repeating: "11", count: 32)
        let ptsToken = String(repeating: "22", count: 32)
        await coordinator.bootstrap()
        await coordinator.handleDidRegisterForRemoteNotifications(hexToken: devToken)
        let postsAfterFirstDevice = devicePostCount.value

        // Emit identical device token again -> deduplicated!
        await coordinator.handleDidRegisterForRemoteNotifications(hexToken: devToken)
        #expect(devicePostCount.value == postsAfterFirstDevice)

        // Emit push-to-start token twice -> only 1 additional POST
        liveController.emitPushToStartToken(ptsToken)
        #expect(await waitForCondition { devicePostCount.value == postsAfterFirstDevice + 1 })
        liveController.emitPushToStartToken(ptsToken)
        try? await Task.sleep(for: .milliseconds(40))
        #expect(devicePostCount.value == postsAfterFirstDevice + 1)

        // Emit activity push token -> first POST fails transiently, then foreground reconcile retries and succeeds, then duplicate emit is skipped
        liveController.emitActivityPushToken(activityId: "act-1", token: actToken)
        #expect(await waitForCondition { liveActivityPostCount.value == 1 })

        await coordinator.reconcileLiveActivityOnForeground()
        #expect(liveActivityPostCount.value == 2)

        liveController.emitActivityPushToken(activityId: "act-1", token: actToken)
        try? await Task.sleep(for: .milliseconds(40))
        #expect(liveActivityPostCount.value == 2)
    }

    @Test("Foreground reconcile dismisses ended activities, fetches snapshot, starts fallback Live Activity when activeCount > 0, and registers token")
    @MainActor
    func foregroundReconcileStartsFallbackAndLocalWorkArmingAvoidsDuplicates() async throws {
        let cred = Self.makeCredential()
        let credStore = InMemoryHubCredentialStore(initialCredential: cred)
        let store = KotoStore(credentialStore: credStore)
        let recorded = RecordedRequestsBox()

        let transport = ClosureHTTPTransport { request in
            recorded.append(request)
            let path = request.url?.path ?? ""
            let method = request.httpMethod ?? "GET"
            if method == "GET", path == "/api/v1/apns/activity" {
                return try ClosureHTTPTransport.json(
                    request: request,
                    body: KotoApnsActivitySnapshotResult(
                        apnsEnabled: true,
                        aggregate: KotoApnsActivityAggregateState(
                            activeCount: 1,
                            updatedAt: "2026-12-25T10:05:00Z",
                            activities: [
                                KotoApnsActivityRow(
                                    rowKey: "session:sess-1",
                                    kind: .codingSession,
                                    machineId: "m-1",
                                    projectName: "Koto",
                                    sessionId: "sess-1",
                                    title: "编写单测",
                                    phase: .running,
                                    statusLabel: "运行中",
                                    updatedAt: "2026-12-25T10:05:00Z",
                                    deepLink: "koto://session/sess-1"
                                ),
                            ]
                        ),
                        epochId: "epoch-1",
                        hubSeq: 9,
                        fetchedAt: "2026-12-25T10:05:01Z"
                    )
                )
            }
            if method == "POST", path == "/api/v1/apns/live-activity" {
                let params = try JSONDecoder().decode(KotoApnsLiveActivityRegisterParams.self, from: request.httpBody ?? Data())
                return try ClosureHTTPTransport.json(
                    request: request,
                    body: KotoApnsLiveActivityRegisterResult(
                        registered: true,
                        apnsEnabled: true,
                        deviceId: cred.deviceId,
                        activityPushToken: params.activityPushToken,
                        activityId: params.activityId,
                        environment: .sandbox,
                        bundleId: params.bundleId,
                        updatedAt: "2026-12-25T10:05:02Z"
                    )
                )
            }
            throw KotoCoreError.transportClosed("Unexpected \(method) \(path)")
        }

        let liveController = SpyLiveActivityController(
            isEnabled: true,
            nextStartedActivityId: "act-local-1",
            nextStartedPushToken: String(repeating: "ff", count: 32)
        )
        let coordinator = ApnsNotificationCoordinator(
            store: store,
            httpClient: HubApprovalsHTTPClient(credentialStore: credStore, transport: transport),
            notificationCenter: StubAuthorizedNotificationCenter(),
            liveActivityController: liveController,
            preferenceStore: InMemoryApnsPreferenceStore()
        )

        // 1. Reconcile on foreground: dismisses ended, fetches snapshot, starts 1 fallback activity, registers push token
        await coordinator.reconcileLiveActivityOnForeground()
        #expect(liveController.dismissEndedCount == 1)
        #expect(liveController.startedProps.count == 1)
        #expect(coordinator.activeLiveActivityId == "act-local-1")
        #expect(recorded.paths.contains("GET /api/v1/apns/activity"))
        #expect(recorded.paths.contains("POST /api/v1/apns/live-activity"))

        // 2. armLiveActivityForLocalWork when an activity is ALREADY active does NOT start a second card
        await coordinator.armLiveActivityForLocalWork(
            title: "续写会话",
            projectName: "Koto",
            sessionId: "sess-2"
        )
        #expect(liveController.startedProps.count == 1)

        let update = try #require(liveController.updatedProps.last)
        #expect(update.0 == "act-local-1")
        let current = KotoLiveActivityPresentationModel(propsJSON: update.1)
        #expect(current.activeCount == 2)
        #expect(current.rows.contains { $0.title == "编写单测" })
        #expect(current.rows.contains { $0.title == "续写会话" && $0.phase == .starting })

        // 3. When no activity is active, armLiveActivityForLocalWork starts a local fallback immediately (with "会话" fallback title when empty)
        await liveController.endAllActivities()
        await coordinator.armLiveActivityForLocalWork(
            title: "   ",
            projectName: nil,
            sessionId: "sess-3"
        )
        #expect(liveController.startedProps.count == 2)
        let decodedModel = KotoLiveActivityPresentationModel(propsJSON: try #require(liveController.startedProps.last))
        #expect(decodedModel.activeCount == 1)
        #expect(decodedModel.rows.first?.title == "会话")
        #expect(decodedModel.rows.first?.deepLink == "koto://session/sess-3")
    }

    @Test("Foreground banner suppression matches exact focused session only, and tap routes to session callback")
    @MainActor
    func foregroundSuppressionAndTurnNotificationTapRouting() async {
        let credStore = InMemoryHubCredentialStore(initialCredential: Self.makeCredential())
        let store = KotoStore(credentialStore: credStore)
        let coordinator = ApnsNotificationCoordinator(
            store: store,
            httpClient: HubApprovalsHTTPClient(
                credentialStore: credStore,
                transport: ClosureHTTPTransport { _ in throw KotoCoreError.transportClosed("no http") }
            ),
            notificationCenter: StubAuthorizedNotificationCenter(),
            preferenceStore: InMemoryApnsPreferenceStore()
        )

        let codingPayload = KotoApnsTurnNotificationPayload(
            eventKind: .turnCompleted,
            sessionKind: .coding,
            machineId: "m-1",
            projectName: "Koto",
            sessionId: "sess-1",
            title: "实现通知",
            body: "已完成 · Koto",
            deepLink: "koto://session/sess-1",
            updatedAt: "2026-12-25T10:00:00Z",
            timestamp: "2026-12-25T10:00:01Z"
        )
        let otherCodingPayload = KotoApnsTurnNotificationPayload(
            eventKind: .turnFailed,
            sessionKind: .coding,
            machineId: "m-1",
            projectName: "Koto",
            sessionId: "sess-2",
            title: "其他会话",
            body: "执行失败 · Koto",
            deepLink: "koto://session/sess-2",
            updatedAt: "2026-12-25T10:00:00Z",
            timestamp: "2026-12-25T10:00:01Z"
        )
        let mindSameIdPayload = KotoApnsTurnNotificationPayload(
            eventKind: .turnCompleted,
            sessionKind: .mind,
            sessionId: "sess-1",
            title: "助理",
            body: "已完成",
            deepLink: "koto://mind/sess-1",
            updatedAt: "2026-12-25T10:00:00Z",
            timestamp: "2026-12-25T10:00:01Z"
        )

        // Not viewing any session -> never suppress
        #expect(coordinator.shouldSuppressForegroundBanner(for: codingPayload) == false)

        // Viewing coding sess-1 -> suppress ONLY coding sess-1
        coordinator.setFocusedSession(kind: .coding, sessionId: "sess-1")
        #expect(coordinator.shouldSuppressForegroundBanner(for: codingPayload) == true)
        #expect(coordinator.shouldSuppressForegroundBanner(for: otherCodingPayload) == false)
        #expect(coordinator.shouldSuppressForegroundBanner(for: mindSameIdPayload) == false)

        // Viewing mind sess-1 -> suppress ONLY mind sess-1
        coordinator.setFocusedSession(kind: .mind, sessionId: "sess-1")
        #expect(coordinator.shouldSuppressForegroundBanner(for: mindSameIdPayload) == true)
        #expect(coordinator.shouldSuppressForegroundBanner(for: codingPayload) == false)

        // Tap routing invokes onOpenSessionForNotification
        var routed: [KotoNotificationDeepLink] = []
        coordinator.onOpenSessionForNotification = { routed.append($0) }

        let outcome = await coordinator.handleNotificationAction(
            actionIdentifier: KotoApnsConstants.defaultNotificationTapActionIdentifier,
            payload: .turn(otherCodingPayload)
        )
        #expect(outcome == .openedSession(
            sessionKind: .coding,
            sessionId: "sess-2",
            deepLink: "koto://session/sess-2"
        ))
        #expect(routed == [.codingSession(sessionId: "sess-2")])
        _ = await coordinator.handleNotificationAction(
            actionIdentifier: KotoApnsConstants.defaultNotificationTapActionIdentifier,
            payload: .turn(mindSameIdPayload)
        )
        #expect(routed.last == .mindSession(sessionId: "sess-1"))

        let grouped = KotoApnsTurnNotificationPayload(
            eventKind: .turnCompleted, sessionKind: .coding, sessionId: "sess-1",
            title: "2 个会话已完成", body: "会话一，会话二", deepLink: "koto://sessions",
            updatedAt: codingPayload.updatedAt, timestamp: codingPayload.timestamp
        )
        coordinator.setFocusedSession(kind: .coding, sessionId: "sess-1")
        #expect(!coordinator.shouldSuppressForegroundBanner(for: grouped))
        let groupedOutcome = await coordinator.handleNotificationAction(
            actionIdentifier: KotoApnsConstants.defaultNotificationTapActionIdentifier,
            payload: .turn(grouped)
        )
        #expect(groupedOutcome == .openedSessionsList)
        #expect(routed.last == .sessionsList)
    }

    @Test("Live-Activity-only Push-to-Start registers without deviceToken, disabling Live Activity syncs preferences, and unpair sends full unregister")
    @MainActor
    func liveActivityOnlyRegistrationWithoutDeviceTokenAndDisableSync() async throws {
        let cred = Self.makeCredential()
        let credStore = InMemoryHubCredentialStore(initialCredential: cred)
        let store = KotoStore(credentialStore: credStore)
        let recorded = RecordedRequestsBox()
        let deviceRegistrations = DeviceRegisterPayloadsBox()

        let transport = ClosureHTTPTransport { request in
            recorded.append(request)
            let path = request.url?.path ?? ""
            let method = request.httpMethod ?? "GET"
            if method == "POST", path == "/api/v1/apns/devices" {
                let params = try JSONDecoder().decode(KotoApnsDeviceRegisterParams.self, from: request.httpBody ?? Data())
                deviceRegistrations.append(params)
                return try ClosureHTTPTransport.json(
                    request: request,
                    body: KotoApnsDeviceRegisterResult(
                        registered: true,
                        apnsEnabled: true,
                        registration: KotoApnsDeviceRegistration(
                            deviceId: cred.deviceId,
                            deviceToken: params.deviceToken,
                            environment: params.environment ?? .sandbox,
                            bundleId: params.bundleId,
                            appVersion: params.appVersion,
                            pushToStartToken: params.pushToStartToken,
                            preferences: params.preferences,
                            registeredAt: "2026-12-25T10:00:00Z",
                            updatedAt: "2026-12-25T10:00:00Z"
                        )
                    )
                )
            }
            if method == "DELETE", path.hasPrefix("/api/v1/apns/live-activity") {
                return try ClosureHTTPTransport.json(
                    request: request,
                    body: KotoApnsLiveActivityUnregisterResult(unregistered: true, removedCount: 1)
                )
            }
            if method == "DELETE", path.hasPrefix("/api/v1/apns/devices") {
                return try ClosureHTTPTransport.json(
                    request: request,
                    body: KotoApnsDeviceUnregisterResult(unregistered: true, removedCount: 1)
                )
            }
            if method == "GET", path == "/api/v1/apns/activity" {
                return try ClosureHTTPTransport.json(
                    request: request,
                    body: KotoApnsActivitySnapshotResult(
                        apnsEnabled: true,
                        aggregate: KotoApnsActivityAggregateState(
                            activeCount: 0,
                            updatedAt: "2026-12-25T10:00:00Z",
                            activities: []
                        ),
                        epochId: "epoch-1",
                        hubSeq: 1,
                        fetchedAt: "2026-12-25T10:00:00Z"
                    )
                )
            }
            throw KotoCoreError.transportClosed("Unexpected \(method) \(path)")
        }

        // Case 1: User has notifications disabled (isPushEnabledByUser == false) and NO deviceToken,
        //         while Live Activities are enabled -> pushToStartToken MUST upload to Hub!
        let liveController = SpyLiveActivityController(
            isEnabled: true,
            initialActiveIds: ["act-la-only"],
            tokensById: ["act-la-only": String(repeating: "cc", count: 32)]
        )
        let prefs = InMemoryApnsPreferenceStore(
            isPushEnabled: false,
            onlyWhenNeeded: false,
            liveActivitiesEnabled: true
        )
        let coordinator = ApnsNotificationCoordinator(
            store: store,
            httpClient: HubApprovalsHTTPClient(credentialStore: credStore, transport: transport),
            notificationCenter: StubDeniedNotificationCenter(),
            liveActivityController: liveController,
            preferenceStore: prefs,
            environment: .sandbox,
            bundleId: "dev.koto.ios",
            appVersion: "1.0.2"
        )

        let ptsToken = String(repeating: "77", count: 32)
        await coordinator.bootstrap()
        liveController.emitPushToStartToken(ptsToken)
        #expect(await waitForCondition { deviceRegistrations.count == 1 })
        #expect(deviceRegistrations.last?.deviceToken == nil)
        #expect(deviceRegistrations.last?.pushToStartToken == ptsToken)
        #expect(deviceRegistrations.last?.preferences == KotoApnsNotificationPreferences(
            notificationsEnabled: false,
            onlyWhenNeeded: false,
            liveActivitiesEnabled: true
        ))

        // Case 2: Disable Live Activities while 设备通知 is OFF ->
        //         MUST unregister live-activity token AND sync preferences (liveActivitiesEnabled: false) to Hub!
        await coordinator.setLiveActivitiesEnabled(false)
        #expect(coordinator.liveActivitiesEnabled == false)
        #expect(liveController.endAllCount == 1)
        #expect(recorded.paths.contains { $0.hasPrefix("DELETE /api/v1/apns/live-activity") })
        #expect(deviceRegistrations.count == 2)
        #expect(deviceRegistrations.last?.deviceToken == nil)
        #expect(deviceRegistrations.last?.preferences == KotoApnsNotificationPreferences(
            notificationsEnabled: false,
            onlyWhenNeeded: false,
            liveActivitiesEnabled: false
        ))

        // Case 3: prepareForHubUnpair calls full DELETE /api/v1/apns/devices (without token path)
        await coordinator.prepareForHubUnpair()
        #expect(recorded.paths.last == "DELETE /api/v1/apns/devices")
    }

    @Test("Rapid optimistic toggle flips update UI immediately and serialize Hub sync to converge on the latest state")
    @MainActor
    func rapidOptimisticToggleFlipsSerializeAndConverge() async throws {
        let cred = Self.makeCredential()
        let credStore = InMemoryHubCredentialStore(initialCredential: cred)
        let store = KotoStore(credentialStore: credStore)
        let deviceRegistrations = DeviceRegisterPayloadsBox()
        let gate = AsyncGate()
        let isFirstPost = AtomicFlag(true)

        let transport = ClosureHTTPTransport { request in
            let path = request.url?.path ?? ""
            let method = request.httpMethod ?? "GET"
            if method == "POST", path == "/api/v1/apns/devices" {
                let params = try JSONDecoder().decode(KotoApnsDeviceRegisterParams.self, from: request.httpBody ?? Data())
                if isFirstPost.takeIfTrue() {
                    await gate.wait()
                }
                deviceRegistrations.append(params)
                return try ClosureHTTPTransport.json(
                    request: request,
                    body: KotoApnsDeviceRegisterResult(
                        registered: true,
                        apnsEnabled: true,
                        registration: KotoApnsDeviceRegistration(
                            deviceId: cred.deviceId,
                            deviceToken: params.deviceToken,
                            environment: .sandbox,
                            pushToStartToken: params.pushToStartToken,
                            preferences: params.preferences,
                            registeredAt: "2026-12-25T10:00:00Z",
                            updatedAt: "2026-12-25T10:00:00Z"
                        )
                    )
                )
            }
            if method == "DELETE", path.hasPrefix("/api/v1/apns/live-activity") {
                return try ClosureHTTPTransport.json(
                    request: request,
                    body: KotoApnsLiveActivityUnregisterResult(unregistered: true, removedCount: 1)
                )
            }
            if method == "GET", path == "/api/v1/apns/activity" {
                return try ClosureHTTPTransport.json(
                    request: request,
                    body: KotoApnsActivitySnapshotResult(
                        apnsEnabled: true,
                        aggregate: KotoApnsActivityAggregateState(
                            activeCount: 0,
                            updatedAt: "2026-12-25T10:00:00Z",
                            activities: []
                        ),
                        epochId: "epoch-1",
                        hubSeq: 1,
                        fetchedAt: "2026-12-25T10:00:00Z"
                    )
                )
            }
            throw KotoCoreError.transportClosed("Unexpected \(method) \(path)")
        }

        let coordinator = ApnsNotificationCoordinator(
            store: store,
            httpClient: HubApprovalsHTTPClient(credentialStore: credStore, transport: transport),
            notificationCenter: StubAuthorizedNotificationCenter(),
            liveActivityController: SpyLiveActivityController(isEnabled: true),
            preferenceStore: InMemoryApnsPreferenceStore(
                isPushEnabled: true,
                onlyWhenNeeded: false,
                liveActivitiesEnabled: true,
                cachedDeviceToken: String(repeating: "aa", count: 32)
            )
        )

        // Flip OFF then immediately flip ON while first Hub POST is in-flight
        let flipOff = Task { @MainActor in
            await coordinator.setOnlyWhenNeeded(true)
        }
        await Task.yield()
        #expect(coordinator.onlyWhenNeeded == true)

        let flipBackOff = Task { @MainActor in
            await coordinator.setOnlyWhenNeeded(false)
        }
        await Task.yield()
        // Optimistic state updates immediately without waiting for first network call!
        #expect(coordinator.onlyWhenNeeded == false)

        await gate.open()
        await flipOff.value
        await flipBackOff.value

        #expect(coordinator.onlyWhenNeeded == false)
        #expect(deviceRegistrations.last?.preferences?.onlyWhenNeeded == false)
    }

    private static func makeCredential() -> HubCredential {
        HubCredential(
            hubId: "hub-1",
            deviceId: "ios-dev-1",
            role: .client,
            credential: "secret-token",
            hubUrl: "https://hub.koto.test",
            wsUrl: "wss://hub.koto.test/ws",
            epochId: "epoch-1",
            enrolledAt: "2026-12-25T08:00:00Z"
        )
    }
}

private func waitForCondition(
    timeoutSeconds: Double = 2.0,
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

private final class AtomicCounter: @unchecked Sendable {
    private let lock = NSLock()
    private var _value = 0
    var value: Int { lock.withLock { _value } }
    func increment() { lock.withLock { _value += 1 } }
}

private final class AtomicFlag: @unchecked Sendable {
    private let lock = NSLock()
    private var _value: Bool
    init(_ value: Bool) { self._value = value }
    func takeIfTrue() -> Bool {
        lock.withLock {
            if _value {
                _value = false
                return true
            }
            return false
        }
    }
}

private final class DeviceRegisterPayloadsBox: @unchecked Sendable {
    private let lock = NSLock()
    private var _items: [KotoApnsDeviceRegisterParams] = []
    func append(_ item: KotoApnsDeviceRegisterParams) { lock.withLock { _items.append(item) } }
    var count: Int { lock.withLock { _items.count } }
    var last: KotoApnsDeviceRegisterParams? { lock.withLock { _items.last } }
}

private struct StubDeniedNotificationCenter: ApnsNotificationCenterControlling, Sendable {
    func registerCategories(_ categories: [KotoApnsNotificationCategorySpec]) async {}
    func authorizationStatus() async -> ApnsAuthorizationStatus { .denied }
    func requestAuthorization() async throws -> Bool { false }
    func registerForRemoteNotifications() async {}
    func deliveredNotifications() async -> [ApnsDeliveredNotificationRecord] { [] }
    func removeDeliveredNotifications(withIdentifiers identifiers: [String]) async {}
}

private actor AsyncGate {
    private var isOpen = false
    private var waiters: [CheckedContinuation<Void, Never>] = []

    func wait() async {
        if isOpen { return }
        await withCheckedContinuation { continuation in
            waiters.append(continuation)
        }
    }

    func open() {
        isOpen = true
        let toResume = waiters
        waiters.removeAll()
        for waiter in toResume {
            waiter.resume()
        }
    }
}

private struct StubAuthorizedNotificationCenter: ApnsNotificationCenterControlling, Sendable {
    func registerCategories(_ categories: [KotoApnsNotificationCategorySpec]) async {}
    func authorizationStatus() async -> ApnsAuthorizationStatus { .authorized }
    func requestAuthorization() async throws -> Bool { true }
    func registerForRemoteNotifications() async {}
    func deliveredNotifications() async -> [ApnsDeliveredNotificationRecord] { [] }
    func removeDeliveredNotifications(withIdentifiers identifiers: [String]) async {}
}

private final class SpyLiveActivityController: LiveActivityControlling, @unchecked Sendable {
    private let lock = NSLock()
    private var _isEnabled: Bool
    private var _activeIds: [String]
    private var _tokensById: [String: String]
    private var _nextStartedActivityId: String
    private var _nextStartedPushToken: String?
    private var _pushToStartHandler: (@Sendable (String) -> Void)?
    private var _activityPushHandler: (@Sendable (String, String) -> Void)?
    private var _startedProps: [String] = []
    private var _updatedProps: [(String, String)] = []
    private var _endAllCount = 0
    private var _dismissEndedCount = 0

    init(
        isEnabled: Bool = true,
        initialActiveIds: [String] = [],
        tokensById: [String: String] = [:],
        nextStartedActivityId: String = "act-new",
        nextStartedPushToken: String? = nil
    ) {
        self._isEnabled = isEnabled
        self._activeIds = initialActiveIds
        self._tokensById = tokensById
        self._nextStartedActivityId = nextStartedActivityId
        self._nextStartedPushToken = nextStartedPushToken
    }

    var updatedProps: [(String, String)] { lock.withLock { _updatedProps } }
    var startedProps: [String] { lock.withLock { _startedProps } }
    var endAllCount: Int { lock.withLock { _endAllCount } }
    var dismissEndedCount: Int { lock.withLock { _dismissEndedCount } }

    func emitPushToStartToken(_ token: String) {
        let handler = lock.withLock { _pushToStartHandler }
        handler?(token)
    }

    func emitActivityPushToken(activityId: String, token: String) {
        let handler = lock.withLock { () -> (@Sendable (String, String) -> Void)? in
            _tokensById[activityId] = token
            if !_activeIds.contains(activityId) {
                _activeIds.append(activityId)
            }
            return _activityPushHandler
        }
        handler?(activityId, token)
    }

    func areLiveActivitiesEnabled() -> Bool {
        lock.withLock { _isEnabled }
    }

    func observePushToStartTokens(_ handler: @escaping @Sendable (String) -> Void) {
        lock.withLock { _pushToStartHandler = handler }
    }

    func observeActivityPushTokens(_ handler: @escaping @Sendable (String, String) -> Void) {
        lock.withLock { _activityPushHandler = handler }
    }

    func activeActivityIds() -> [String] {
        lock.withLock { _activeIds }
    }

    func currentProps(for activityId: String) -> String? {
        lock.withLock { _updatedProps.last?.1 ?? _startedProps.last }
    }

    func pushToken(for activityId: String) -> String? {
        lock.withLock { _tokensById[activityId] }
    }

    func startActivity(propsJson: String, staleDate: Date?) async -> String? {
        lock.withLock {
            guard _isEnabled else { return nil }
            _startedProps.append(propsJson)
            let id = _nextStartedActivityId
            if !_activeIds.contains(id) {
                _activeIds.append(id)
            }
            if let token = _nextStartedPushToken {
                _tokensById[id] = token
            }
            return id
        }
    }

    func updateActivity(activityId: String, propsJson: String, staleDate: Date?) async {
        lock.withLock {
            _updatedProps.append((activityId, propsJson))
        }
    }

    func endAllActivities() async {
        lock.withLock {
            _endAllCount += 1
            _activeIds.removeAll()
            _tokensById.removeAll()
        }
    }

    func dismissEndedActivities() async {
        lock.withLock {
            _dismissEndedCount += 1
        }
    }
}

private final class RecordedRequestsBox: @unchecked Sendable {
    private let lock = NSLock()
    private var _items: [(method: String, path: String, body: Data?)] = []

    func append(_ request: URLRequest) {
        lock.withLock {
            _items.append((request.httpMethod ?? "GET", request.url?.path ?? "", request.httpBody))
        }
    }

    var paths: [String] {
        lock.withLock { _items.map { "\($0.method) \($0.path)" } }
    }
}

private final class ClosureHTTPTransport: KotoAttachmentHTTPTransport, @unchecked Sendable {
    private let handler: @Sendable (URLRequest) async throws -> (Data, HTTPURLResponse)

    init(handler: @escaping @Sendable (URLRequest) async throws -> (Data, HTTPURLResponse)) {
        self.handler = handler
    }

    func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        try await handler(request)
    }

    static func json<T: Encodable>(request: URLRequest, statusCode: Int = 200, body: T) throws -> (Data, HTTPURLResponse) {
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
