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
    /// (`apps/hub/src/apns/collapse-id.ts`) so client-side banner cleanup always matches Hub pushes.
    public static func buildCollapseId(kind: KotoApprovalKind, approvalId: String) -> String {
        let prefix = (kind == .dispatchProposal) ? "koto-dp-" : "koto-rr-"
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

/// Parses the `koto` custom payload dictionary carried in APNs remote notifications
/// (`apps/hub/src/apns/service.ts`).
public enum KotoApnsPayloadParser: Sendable {
    public static func parse(userInfo: [AnyHashable: Any]) -> KotoApnsApprovalNotificationPayload? {
        if let kotoObject = userInfo["koto"] {
            return decodePayloadObject(kotoObject)
        }
        return decodePayloadObject(userInfo)
    }

    public static func parse(jsonData: Data) -> KotoApnsApprovalNotificationPayload? {
        if let direct = try? JSONDecoder().decode(KotoApnsApprovalNotificationPayload.self, from: jsonData) {
            return direct
        }
        guard let root = try? JSONSerialization.jsonObject(with: jsonData) as? [String: Any],
              let kotoObject = root["koto"] else {
            return nil
        }
        return decodePayloadObject(kotoObject)
    }

    private static func decodePayloadObject(_ object: Any) -> KotoApnsApprovalNotificationPayload? {
        guard JSONSerialization.isValidJSONObject(object),
              let data = try? JSONSerialization.data(withJSONObject: object) else {
            return nil
        }
        return try? JSONDecoder().decode(KotoApnsApprovalNotificationPayload.self, from: data)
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

    /// Registers or refreshes this iOS Client's APNs device token with the paired self-hosted Hub
    /// via `POST /api/v1/apns/devices`.
    @discardableResult
    public func registerDeviceToken(
        _ deviceToken: String,
        environment: KotoApnsEnvironment? = KotoApnsConstants.defaultEnvironment,
        bundleId: String? = Bundle.main.bundleIdentifier,
        appVersion: String? = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String
    ) async throws -> KotoApnsDeviceRegisterResult {
        let trimmedToken = deviceToken.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmedToken.isEmpty else {
            throw KotoCoreError.wire(
                KotoError(code: .invalidRequest, message: "APNs deviceToken must not be empty", retryable: false)
            )
        }
        let endpoint = try loadValidatedEndpoint()
        let url = try buildEndpointURL(baseURL: endpoint.baseURL, relativePath: "/api/v1/apns/devices")

        let payload = KotoApnsDeviceRegisterParams(
            deviceToken: trimmedToken,
            environment: environment,
            bundleId: bundleId?.isEmpty == false ? bundleId : nil,
            appVersion: appVersion?.isEmpty == false ? appVersion : nil
        )
        let bodyData = try encodeJSON(payload)

        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.httpBody = bodyData
        request.setValue("Bearer \(endpoint.bearerToken)", forHTTPHeaderField: "Authorization")
        request.setValue("application/json; charset=utf-8", forHTTPHeaderField: "Content-Type")
        request.setValue("application/json", forHTTPHeaderField: "Accept")

        return try await sendAndDecode(request, as: KotoApnsDeviceRegisterResult.self)
    }

    /// Unregisters a specific APNs device token (`DELETE /api/v1/apns/devices/:token`) or all
    /// APNs tokens belonging to this paired Client device (`DELETE /api/v1/apns/devices`).
    @discardableResult
    public func unregisterDeviceToken(
        _ deviceToken: String? = nil
    ) async throws -> KotoApnsDeviceUnregisterResult {
        let endpoint = try loadValidatedEndpoint()
        let trimmed = deviceToken?.trimmingCharacters(in: .whitespacesAndNewlines)
        let relativePath: String
        if let trimmed, !trimmed.isEmpty {
            let encodedToken = encodePathSegment(trimmed)
            relativePath = "/api/v1/apns/devices/\(encodedToken)"
        } else {
            relativePath = "/api/v1/apns/devices"
        }
        let url = try buildEndpointURL(baseURL: endpoint.baseURL, relativePath: relativePath)

        var request = URLRequest(url: url)
        request.httpMethod = "DELETE"
        request.setValue("Bearer \(endpoint.bearerToken)", forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Accept")

        return try await sendAndDecode(request, as: KotoApnsDeviceUnregisterResult.self)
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

        let endpoint = try loadValidatedEndpoint()
        let url = try buildEndpointURL(baseURL: endpoint.baseURL, relativePath: "/api/v1/approvals/quick-decline")

        let payload = KotoApprovalQuickDeclineRequest(
            kind: kind,
            approvalId: trimmedId,
            clientActionId: clientActionId,
            sessionId: sessionId,
            machineId: machineId,
            reason: reason
        )
        let bodyData = try encodeJSON(payload)

        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.httpBody = bodyData
        request.setValue("Bearer \(endpoint.bearerToken)", forHTTPHeaderField: "Authorization")
        request.setValue("application/json; charset=utf-8", forHTTPHeaderField: "Content-Type")
        request.setValue("application/json", forHTTPHeaderField: "Accept")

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

        let endpoint = try loadValidatedEndpoint()
        let url = try buildEndpointURL(
            baseURL: endpoint.baseURL,
            relativePath: "/api/v1/approvals/\(kindSegment)/\(encodedId)"
        )

        var request = URLRequest(url: url)
        request.httpMethod = "GET"
        request.setValue("Bearer \(endpoint.bearerToken)", forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Accept")

        return try await sendAndDecode(request, as: KotoApprovalSnapshotResponse.self)
    }

    // MARK: - Internal Request Helpers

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
