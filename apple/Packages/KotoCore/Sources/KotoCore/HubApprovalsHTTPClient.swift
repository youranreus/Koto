import CryptoKit
import Foundation
import KotoProtocol

// MARK: - APNs Protocol Constants & Helpers (ADR-0005 / ADR-0008 / Invariant 9)

/// Shared APNs notification identifiers and deterministic helpers matching `@koto/protocol`
/// (`packages/protocol/src/apns.ts`) and Hub (`apps/hub/src/apns/service.ts` & `collapse-id.ts`).
public enum KotoApnsConstants: Sendable {
    /// Exact `aps.category` sent by Hub for pending Dispatch Proposals.
    public static let categoryDispatchProposal = "KOTO_APPROVAL_DISPATCH_PROPOSAL"
    /// Exact `aps.category` sent by Hub for pending Runtime Requests.
    public static let categoryRuntimeRequest = "KOTO_APPROVAL_RUNTIME_REQUEST"
    public static let categoryMindApproval = "KOTO_APPROVAL_MIND_APPROVAL"
    public static let categoryMindQuestion = "KOTO_APPROVAL_MIND_QUESTION"
    /// Exact `aps.category` sent by Hub for turn completion / failure notifications.
    public static let categoryTurnNotification = "KOTO_TURN_NOTIFICATION"

    /// Lock-screen action #1: unlocks device and opens the Approval Sheet focused on the target item.
    public static let actionOpenReview = "KOTO_ACTION_OPEN_REVIEW"
    /// Lock-screen action #2: background 1-RTT `POST /api/v1/approvals/quick-decline` (destructive, no foreground).
    public static let actionQuickDecline = "KOTO_ACTION_QUICK_DECLINE"

    /// Matches Apple's `UNNotificationDefaultActionIdentifier` without importing `UserNotifications` in core tests.
    public static let defaultNotificationTapActionIdentifier = "com.apple.UNNotificationDefaultActionIdentifier"

    /// Apple APNs `apns-collapse-id` UTF-8 byte ceiling.
    public static let collapseIdMaxBytes = 64

    /// Default APNs environment for the current build configuration.
    public static var defaultEnvironment: KotoApnsEnvironment {
        #if DEBUG
        return .sandbox
        #else
        return .production
        #endif
    }

    /// Formats Apple's raw APNs device token `Data` into a lowercase hexadecimal string
    /// matching `apnsDeviceTokenSchema` (`^[0-9a-fA-F]+$`, length 32..512).
    public static func hexString(fromDeviceTokenData data: Data) -> String {
        data.map { String(format: "%02x", $0) }.joined()
    }

    /// Deterministically computes the exact `apns-collapse-id` used by Hub's `buildApnsCollapseId`
    public static func buildCollapseId(kind: KotoApprovalKind, approvalId: String) -> String {
        let prefix = switch kind {
        case .dispatchProposal: "koto-dp-"
        case .mindApproval: "koto-ma-"
        case .mindQuestion: "koto-mq-"
        default: "koto-rr-"
        }
        let direct = "\(prefix)\(approvalId)"
        if direct.utf8.count <= collapseIdMaxBytes {
            return direct
        }
        let digest = SHA256.hash(data: Data(approvalId.utf8))
        let digestHex = digest.map { String(format: "%02x", $0) }.joined()
        let hashPrefix = "\(prefix)h-"
        let maxHashChars = max(0, collapseIdMaxBytes - hashPrefix.utf8.count)
        return "\(hashPrefix)\(digestHex.prefix(maxHashChars))"
    }

    /// Wire path segment for `GET /api/v1/approvals/:kind/:id`.
    public static func wireKindSegment(for kind: KotoApprovalKind) throws -> String {
        switch kind {
        case .dispatchProposal:
            return "dispatch_proposal"
        case .runtimeRequest:
            return "runtime_request"
        case .mindApproval: return "mind_approval"
        case .mindQuestion: return "mind_question"
        case .unknown(let raw):
            throw KotoCoreError.wire(
                KotoError(
                    code: .invalidRequest,
                    message: "Unsupported approval kind \"\(raw)\"",
                    retryable: false
                )
            )
        }
    }
}

// MARK: - APNs Payload Parsing

/// Discriminated union of all Koto APNs custom notification payloads carried under `userInfo["koto"]`.
public enum KotoApnsNotificationPayload: Sendable, Equatable {
    case approval(KotoApnsApprovalNotificationPayload)
    case turn(KotoApnsTurnNotificationPayload)
}

/// Parses the `koto` custom payload dictionary carried in APNs remote notifications
/// (`apps/hub/src/apns/service.ts`).
public enum KotoApnsPayloadParser: Sendable {
    public static func parse(userInfo: [AnyHashable: Any]) -> KotoApnsApprovalNotificationPayload? {
        if let kotoObject = userInfo["koto"] {
            return decodePayloadObject(kotoObject, as: KotoApnsApprovalNotificationPayload.self)
        }
        return decodePayloadObject(userInfo, as: KotoApnsApprovalNotificationPayload.self)
    }

    public static func parse(jsonData: Data) -> KotoApnsApprovalNotificationPayload? {
        decodePayloadData(jsonData, as: KotoApnsApprovalNotificationPayload.self)
    }

    public static func parseTurn(userInfo: [AnyHashable: Any]) -> KotoApnsTurnNotificationPayload? {
        if let kotoObject = userInfo["koto"] {
            return decodePayloadObject(kotoObject, as: KotoApnsTurnNotificationPayload.self)
        }
        return decodePayloadObject(userInfo, as: KotoApnsTurnNotificationPayload.self)
    }

    public static func parseTurn(jsonData: Data) -> KotoApnsTurnNotificationPayload? {
        decodePayloadData(jsonData, as: KotoApnsTurnNotificationPayload.self)
    }

    public static func parseAny(userInfo: [AnyHashable: Any]) -> KotoApnsNotificationPayload? {
        if let approval = parse(userInfo: userInfo) {
            return .approval(approval)
        }
        if let turn = parseTurn(userInfo: userInfo) {
            return .turn(turn)
        }
        return nil
    }

    public static func parseAny(jsonData: Data) -> KotoApnsNotificationPayload? {
        if let approval = parse(jsonData: jsonData) {
            return .approval(approval)
        }
        if let turn = parseTurn(jsonData: jsonData) {
            return .turn(turn)
        }
        return nil
    }

    private static func decodePayloadData<T: Decodable>(_ jsonData: Data, as type: T.Type) -> T? {
        if let direct = try? JSONDecoder().decode(type, from: jsonData) {
            return direct
        }
        guard let root = try? JSONSerialization.jsonObject(with: jsonData) as? [String: Any],
              let kotoObject = root["koto"] else {
            return nil
        }
        return decodePayloadObject(kotoObject, as: type)
    }

    private static func decodePayloadObject<T: Decodable>(_ object: Any, as type: T.Type) -> T? {
        guard JSONSerialization.isValidJSONObject(object),
              let data = try? JSONSerialization.data(withJSONObject: object) else {
            return nil
        }
        return try? JSONDecoder().decode(type, from: data)
    }
}

// MARK: - 1-RTT Hub APNs & Approval HTTP Client

public struct KotoHubHTTPErrorEnvelope: Codable, Sendable, Equatable {
    public let error: KotoError

    public init(error: KotoError) {
        self.error = error
    }
}

/// 1-RTT HTTP(S) client for self-hosted Hub APNs device registration, lock-screen quick-decline,
/// and unlock Phase-1 instant approval snapshot retrieval (`apps/hub/src/daemon.ts`).
///
/// Architectural invariants:
/// - Authenticates every request with the per-device Client Bearer token from `HubCredentialStore`
///   (non-iCloud Keychain in production; `InMemoryHubCredentialStore` in headless tests).
/// - Strictly enforces HTTPS for non-loopback Hub URLs via `HubEnrollmentClient.validateHubHTTPURL`.
/// - Strictly NEVER provides a lock-screen approve endpoint (ADR-0005 / Invariant 9).
public struct HubApprovalsHTTPClient: Sendable {
    public let credentialStore: any HubCredentialStore
    private let transport: any KotoAttachmentHTTPTransport

    private static let pathSegmentAllowed = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "-._~"))

    public init(
        credentialStore: any HubCredentialStore = KotoKeychainStore(),
        transport: any KotoAttachmentHTTPTransport = URLSessionAttachmentHTTPTransport()
    ) {
        self.credentialStore = credentialStore
        self.transport = transport
    }

    // MARK: - APNs Device Token Registration / Unregistration

    /// Registers or refreshes this iOS Client's APNs device token, optional Push-to-Start token,
    /// and notification preferences with the paired self-hosted Hub via `POST /api/v1/apns/devices`.
    @discardableResult
    public func registerDeviceToken(
        _ deviceToken: String? = nil,
        environment: KotoApnsEnvironment? = KotoApnsConstants.defaultEnvironment,
        bundleId: String? = Bundle.main.bundleIdentifier,
        appVersion: String? = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String,
        pushToStartToken: String? = nil,
        preferences: KotoApnsNotificationPreferences? = nil
    ) async throws -> KotoApnsDeviceRegisterResult {
        let normalizedDeviceToken: String?
        if let deviceToken {
            let trimmed = deviceToken.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !trimmed.isEmpty else {
                throw KotoCoreError.wire(
                    KotoError(code: .invalidRequest, message: "APNs deviceToken must not be empty", retryable: false)
                )
            }
            normalizedDeviceToken = trimmed
        } else {
            normalizedDeviceToken = nil
        }
        let normalizedPushToStart = pushToStartToken?.trimmingCharacters(in: .whitespacesAndNewlines)
        let validPushToStart = normalizedPushToStart?.isEmpty == false ? normalizedPushToStart : nil
        guard normalizedDeviceToken != nil || validPushToStart != nil || preferences != nil else {
            throw KotoCoreError.wire(
                KotoError(
                    code: .invalidRequest,
                    message: "At least one of deviceToken, pushToStartToken, or preferences must be provided",
                    retryable: false
                )
            )
        }
        let payload = KotoApnsDeviceRegisterParams(
            deviceToken: normalizedDeviceToken,
            environment: environment,
            bundleId: bundleId?.isEmpty == false ? bundleId : nil,
            appVersion: appVersion?.isEmpty == false ? appVersion : nil,
            pushToStartToken: validPushToStart,
            preferences: preferences
        )
        let bodyData = try encodeJSON(payload)
        let request = try makeAuthorizedRequest(
            method: "POST",
            relativePath: "/api/v1/apns/devices",
            body: bodyData
        )

        return try await sendAndDecode(request, as: KotoApnsDeviceRegisterResult.self)
    }

    /// Unregisters a specific APNs device token (`DELETE /api/v1/apns/devices/:token`) or all
    /// APNs tokens belonging to this paired Client device (`DELETE /api/v1/apns/devices`).
    @discardableResult
    public func unregisterDeviceToken(
        _ deviceToken: String? = nil
    ) async throws -> KotoApnsDeviceUnregisterResult {
        let trimmed = deviceToken?.trimmingCharacters(in: .whitespacesAndNewlines)
        let relativePath: String
        if let trimmed, !trimmed.isEmpty {
            let encodedToken = encodePathSegment(trimmed)
            relativePath = "/api/v1/apns/devices/\(encodedToken)"
        } else {
            relativePath = "/api/v1/apns/devices"
        }
        let request = try makeAuthorizedRequest(method: "DELETE", relativePath: relativePath)

        return try await sendAndDecode(request, as: KotoApnsDeviceUnregisterResult.self)
    }

    // MARK: - APNs Live Activity Token Registration & Activity Snapshot

    /// Registers or refreshes the active Live Activity's APNs update token via `POST /api/v1/apns/live-activity`.
    @discardableResult
    public func registerLiveActivityToken(
        _ activityPushToken: String,
        activityId: String? = nil,
        environment: KotoApnsEnvironment? = KotoApnsConstants.defaultEnvironment,
        bundleId: String? = Bundle.main.bundleIdentifier
    ) async throws -> KotoApnsLiveActivityRegisterResult {
        let trimmedToken = activityPushToken.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmedToken.isEmpty else {
            throw KotoCoreError.wire(
                KotoError(code: .invalidRequest, message: "APNs activityPushToken must not be empty", retryable: false)
            )
        }
        let normalizedActivityId = activityId?.trimmingCharacters(in: .whitespacesAndNewlines)
        let payload = KotoApnsLiveActivityRegisterParams(
            activityPushToken: trimmedToken,
            activityId: normalizedActivityId?.isEmpty == false ? normalizedActivityId : nil,
            environment: environment,
            bundleId: bundleId?.isEmpty == false ? bundleId : nil
        )
        let bodyData = try encodeJSON(payload)
        let request = try makeAuthorizedRequest(
            method: "POST",
            relativePath: "/api/v1/apns/live-activity",
            body: bodyData
        )
        return try await sendAndDecode(request, as: KotoApnsLiveActivityRegisterResult.self)
    }

    /// Unregisters a Live Activity update token via `DELETE /api/v1/apns/live-activity/:token` or `DELETE /api/v1/apns/live-activity`.
    @discardableResult
    public func unregisterLiveActivityToken(
        _ activityPushToken: String? = nil,
        activityId: String? = nil
    ) async throws -> KotoApnsLiveActivityUnregisterResult {
        let trimmedToken = activityPushToken?.trimmingCharacters(in: .whitespacesAndNewlines)
        if let trimmedToken, !trimmedToken.isEmpty {
            let encoded = encodePathSegment(trimmedToken)
            let request = try makeAuthorizedRequest(
                method: "DELETE",
                relativePath: "/api/v1/apns/live-activity/\(encoded)"
            )
            return try await sendAndDecode(request, as: KotoApnsLiveActivityUnregisterResult.self)
        }
        let trimmedId = activityId?.trimmingCharacters(in: .whitespacesAndNewlines)
        let bodyData: Data?
        if let trimmedId, !trimmedId.isEmpty {
            bodyData = try encodeJSON(KotoApnsLiveActivityUnregisterParams(activityId: trimmedId))
        } else {
            bodyData = nil
        }
        let request = try makeAuthorizedRequest(
            method: "DELETE",
            relativePath: "/api/v1/apns/live-activity",
            body: bodyData
        )
        return try await sendAndDecode(request, as: KotoApnsLiveActivityUnregisterResult.self)
    }

    /// Fetches the read-only Hub aggregate activity snapshot via `GET /api/v1/apns/activity`
    /// for foreground local Live Activity fallback reconciliation.
    public func fetchActivitySnapshot() async throws -> KotoApnsActivitySnapshotResult {
        let request = try makeAuthorizedRequest(
            method: "GET",
            relativePath: "/api/v1/apns/activity"
        )
        return try await sendAndDecode(request, as: KotoApnsActivitySnapshotResult.self)
    }

    // MARK: - Lock-Screen 1-RTT Quick-Decline (ADR-0005 / Invariant 9)

    /// Executes an atomic 1-RTT lock-screen decline via `POST /api/v1/approvals/quick-decline`.
    ///
    /// Strictly decline-only — NEVER approves a Dispatch Proposal or Runtime Request.
    /// Carries a client-generated `clientActionId` for 24h Hub idempotency.
    @discardableResult
    public func quickDecline(
        kind: KotoApprovalKind,
        approvalId: String,
        clientActionId: String = UUID().uuidString,
        sessionId: String? = nil,
        machineId: String? = nil,
        reason: String? = nil
    ) async throws -> KotoApprovalQuickDeclineResponse {
        let trimmedId = approvalId.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmedId.isEmpty else {
            throw KotoCoreError.wire(
                KotoError(code: .invalidRequest, message: "approvalId must not be empty", retryable: false)
            )
        }
        _ = try KotoApnsConstants.wireKindSegment(for: kind)

        let payload = KotoApprovalQuickDeclineRequest(
            kind: kind,
            approvalId: trimmedId,
            clientActionId: clientActionId,
            sessionId: sessionId,
            machineId: machineId,
            reason: reason
        )
        let bodyData = try encodeJSON(payload)
        let request = try makeAuthorizedRequest(
            method: "POST",
            relativePath: "/api/v1/approvals/quick-decline",
            body: bodyData
        )

        return try await sendAndDecode(request, as: KotoApprovalQuickDeclineResponse.self)
    }

    // MARK: - Unlock Phase-1 Instant 1-RTT Approval Snapshot

    /// Fetches the authoritative latest snapshot of a single Dispatch Proposal or Runtime Request
    /// via `GET /api/v1/approvals/:kind/:id` without waiting for WebSocket reconnect or `lastHubSeq` replay.
    public func fetchApprovalSnapshot(
        kind: KotoApprovalKind,
        approvalId: String
    ) async throws -> KotoApprovalSnapshotResponse {
        let trimmedId = approvalId.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmedId.isEmpty else {
            throw KotoCoreError.wire(
                KotoError(code: .invalidRequest, message: "approvalId must not be empty", retryable: false)
            )
        }
        let kindSegment = try KotoApnsConstants.wireKindSegment(for: kind)
        let encodedId = encodePathSegment(trimmedId)
        let request = try makeAuthorizedRequest(
            method: "GET",
            relativePath: "/api/v1/approvals/\(kindSegment)/\(encodedId)"
        )

        return try await sendAndDecode(request, as: KotoApprovalSnapshotResponse.self)
    }

    // MARK: - Internal Request Helpers

    private func makeAuthorizedRequest(
        method: String,
        relativePath: String,
        body: Data? = nil
    ) throws -> URLRequest {
        let endpoint = try loadValidatedEndpoint()
        let url = try buildEndpointURL(baseURL: endpoint.baseURL, relativePath: relativePath)
        var request = URLRequest(url: url)
        request.httpMethod = method
        request.setValue("Bearer \(endpoint.bearerToken)", forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        if let body {
            request.httpBody = body
            request.setValue("application/json; charset=utf-8", forHTTPHeaderField: "Content-Type")
        }
        return request
    }

    private struct ValidatedEndpoint {
        let baseURL: URL
        let bearerToken: String
    }

    private func loadValidatedEndpoint() throws -> ValidatedEndpoint {
        guard let credential = try credentialStore.loadCredential() else {
            throw KotoCoreError.hubNotConfigured("No paired Hub credential found in Keychain")
        }
        guard let baseURL = credential.httpBaseURL else {
            throw KotoCoreError.invalidHubEndpoint("Invalid Hub HTTP URL: \(credential.hubUrl)")
        }
        try HubEnrollmentClient.validateHubHTTPURL(baseURL)
        let token = credential.credential.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !token.isEmpty else {
            throw KotoCoreError.hubNotConfigured("Paired Hub credential token is empty")
        }
        return ValidatedEndpoint(baseURL: baseURL, bearerToken: token)
    }

    private func buildEndpointURL(baseURL: URL, relativePath: String) throws -> URL {
        guard var components = URLComponents(url: baseURL, resolvingAgainstBaseURL: false) else {
            throw KotoCoreError.invalidHubEndpoint("Malformed Hub URL: \(baseURL.absoluteString)")
        }
        let trimmedBase = components.path.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        let normalizedRelative = relativePath.hasPrefix("/") ? relativePath : "/\(relativePath)"
        components.percentEncodedPath = trimmedBase.isEmpty
            ? normalizedRelative
            : "/\(trimmedBase)\(normalizedRelative)"
        components.query = nil
        components.fragment = nil
        guard let url = components.url else {
            throw KotoCoreError.invalidHubEndpoint("Failed to construct Hub API URL for \(relativePath)")
        }
        return url
    }

    private func encodePathSegment(_ segment: String) -> String {
        segment.addingPercentEncoding(withAllowedCharacters: Self.pathSegmentAllowed) ?? segment
    }

    private func encodeJSON<T: Encodable>(_ value: T) throws -> Data {
        do {
            return try JSONEncoder().encode(value)
        } catch {
            throw KotoCoreError.encodingFailed("Failed to encode \(T.self): \(error)")
        }
    }

    private func sendAndDecode<T: Decodable>(_ request: URLRequest, as type: T.Type) async throws -> T {
        let (data, httpResponse) = try await transport.send(request)
        guard (200...299).contains(httpResponse.statusCode) else {
            if let envelope = try? JSONDecoder().decode(KotoHubHTTPErrorEnvelope.self, from: data) {
                throw KotoCoreError.wire(envelope.error)
            }
            let code: KotoErrorCode
            switch httpResponse.statusCode {
            case 400: code = .invalidRequest
            case 401: code = .unauthorized
            case 403: code = .forbidden
            case 404: code = .notFound
            case 409: code = .conflict
            case 429: code = .rateLimited
            case 503: code = .machineDisconnected
            default: code = .internalError
            }
            throw KotoCoreError.wire(
                KotoError(
                    code: code,
                    message: "Hub HTTP request failed (HTTP \(httpResponse.statusCode))",
                    retryable: httpResponse.statusCode >= 500 || httpResponse.statusCode == 429
                )
            )
        }

        do {
            return try JSONDecoder().decode(T.self, from: data)
        } catch {
            throw KotoCoreError.decodingFailed("Failed to decode \(T.self): \(error)")
        }
    }
}
