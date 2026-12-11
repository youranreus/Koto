import Foundation
import KotoProtocol
import Security

/// Per-device Hub Client credential persisted in local Keychain (strictly non-iCloud-synced).
public struct HubCredential: Codable, Sendable, Equatable {
    public let hubId: String
    public let deviceId: String
    public let role: KotoEnrollRole
    public let credential: String
    public let hubUrl: String
    public let wsUrl: String
    public let epochId: String
    public let enrolledAt: String

    public init(
        hubId: String,
        deviceId: String,
        role: KotoEnrollRole = .client,
        credential: String,
        hubUrl: String,
        wsUrl: String,
        epochId: String,
        enrolledAt: String
    ) {
        self.hubId = hubId
        self.deviceId = deviceId
        self.role = role
        self.credential = credential
        self.hubUrl = hubUrl
        self.wsUrl = wsUrl
        self.epochId = epochId
        self.enrolledAt = enrolledAt
    }

    public init(from response: KotoHubEnrollResponse) {
        self.hubId = response.hubId
        self.deviceId = response.deviceId
        self.role = response.role
        self.credential = response.credential
        self.hubUrl = response.hubUrl
        self.wsUrl = response.wsUrl
        self.epochId = response.epochId
        self.enrolledAt = response.enrolledAt
    }

    public var httpBaseURL: URL? {
        URL(string: hubUrl)
    }

    public var wsEndpointURL: URL? {
        URL(string: wsUrl)
    }

    public var attachmentEndpoint: KotoHubAttachmentEndpoint? {
        guard let url = httpBaseURL, !credential.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            return nil
        }
        return KotoHubAttachmentEndpoint(baseURL: url, bearerToken: credential)
    }
}

public protocol HubCredentialStore: Sendable {
    func loadCredential() throws -> HubCredential?
    func saveCredential(_ credential: HubCredential) throws
    func clearCredential() throws
}

/// Bridges any `HubCredentialStore` into `KotoAttachmentClient`'s `KotoHubAttachmentEndpointProvider`.
public struct HubCredentialAttachmentEndpointProvider: KotoHubAttachmentEndpointProvider, Sendable {
    private let credentialStore: any HubCredentialStore

    public init(credentialStore: any HubCredentialStore) {
        self.credentialStore = credentialStore
    }

    public func readHubEndpoint() throws -> KotoHubAttachmentEndpoint? {
        try credentialStore.loadCredential()?.attachmentEndpoint
    }
}

/// Thread-safe in-memory credential store for deterministic headless Swift tests.
public final class InMemoryHubCredentialStore: HubCredentialStore, @unchecked Sendable {
    private let lock = NSLock()
    private var stored: HubCredential?

    public init(initialCredential: HubCredential? = nil) {
        self.stored = initialCredential
    }

    public func loadCredential() throws -> HubCredential? {
        lock.withLock { stored }
    }

    public func saveCredential(_ credential: HubCredential) throws {
        lock.withLock { stored = credential }
    }

    public func clearCredential() throws {
        lock.withLock { stored = nil }
    }
}

/// Cross-platform (macOS 26 + iOS 26) Keychain store for per-device Hub Client credentials.
///
/// Architectural invariant (ADR-0006 / ADR-0009):
/// - Strictly disables iCloud Keychain sync (`kSecAttrSynchronizable = kCFBooleanFalse`).
/// - Uses `kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly` so every Client device holds
///   an independent revocable credential that never replicates across devices.
public struct KotoKeychainStore: HubCredentialStore, Sendable {
    public static let defaultService = "dev.koto.client.hub"
    public static let defaultAccount = "hub-client-credential"

    public let service: String
    public let account: String

    public init(
        service: String = KotoKeychainStore.defaultService,
        account: String = KotoKeychainStore.defaultAccount
    ) {
        self.service = service
        self.account = account
    }

    public static func buildBaseQuery(service: String, account: String) -> [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecAttrSynchronizable as String: kCFBooleanFalse!,
        ]
    }

    public static func buildAddAttributes(service: String, account: String, data: Data) -> [String: Any] {
        var attrs = buildBaseQuery(service: service, account: account)
        attrs[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        attrs[kSecValueData as String] = data
        return attrs
    }

    public func loadCredential() throws -> HubCredential? {
        var query = Self.buildBaseQuery(service: service, account: account)
        query[kSecReturnData as String] = kCFBooleanTrue!
        query[kSecMatchLimit as String] = kSecMatchLimitOne

        var result: AnyObject?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        if status == errSecItemNotFound {
            return nil
        }
        guard status == errSecSuccess else {
            throw KotoCoreError.credentialStorageFailed(
                "Keychain read failed with OSStatus \(status)"
            )
        }
        guard let data = result as? Data else {
            throw KotoCoreError.credentialStorageFailed("Keychain returned non-Data payload")
        }
        do {
            return try JSONDecoder().decode(HubCredential.self, from: data)
        } catch {
            throw KotoCoreError.decodingFailed("Failed to decode HubCredential from Keychain: \(error)")
        }
    }

    public func saveCredential(_ credential: HubCredential) throws {
        let data: Data
        do {
            data = try JSONEncoder().encode(credential)
        } catch {
            throw KotoCoreError.encodingFailed("Failed to encode HubCredential for Keychain: \(error)")
        }

        let baseQuery = Self.buildBaseQuery(service: service, account: account)
        let addAttributes = Self.buildAddAttributes(service: service, account: account, data: data)

        let addStatus = SecItemAdd(addAttributes as CFDictionary, nil)
        if addStatus == errSecSuccess {
            return
        }
        if addStatus == errSecDuplicateItem {
            let updateAttributes: [String: Any] = [
                kSecValueData as String: data,
                kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
            ]
            let updateStatus = SecItemUpdate(baseQuery as CFDictionary, updateAttributes as CFDictionary)
            guard updateStatus == errSecSuccess else {
                throw KotoCoreError.credentialStorageFailed(
                    "Keychain update failed with OSStatus \(updateStatus)"
                )
            }
            return
        }
        throw KotoCoreError.credentialStorageFailed(
            "Keychain save failed with OSStatus \(addStatus)"
        )
    }

    public func clearCredential() throws {
        let query = Self.buildBaseQuery(service: service, account: account)
        let status = SecItemDelete(query as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else {
            throw KotoCoreError.credentialStorageFailed(
                "Keychain delete failed with OSStatus \(status)"
            )
        }
    }
}

// MARK: - koto://enroll & Context Reference URI Parsing

public struct KotoEnrollURI: Sendable, Equatable {
    public let hubURL: URL
    public let code: String
    public let role: KotoEnrollRole

    public init(hubURL: URL, code: String, role: KotoEnrollRole) {
        self.hubURL = hubURL
        self.code = code
        self.role = role
    }

    public var formattedString: String {
        let allowed = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "-._~"))
        let hubEncoded = hubURL.absoluteString.addingPercentEncoding(withAllowedCharacters: allowed) ?? hubURL.absoluteString
        let codeEncoded = code.addingPercentEncoding(withAllowedCharacters: allowed) ?? code
        let roleRaw: String
        switch role {
        case .client: roleRaw = "client"
        case .machine: roleRaw = "machine"
        case .unknown(let raw): roleRaw = raw
        }
        return "koto://enroll?hub=\(hubEncoded)&code=\(codeEncoded)&role=\(roleRaw)"
    }

    /// Parses any valid `koto://enroll?hub=<url>&code=<oneTimeCode>&role=<client|machine>` URI.
    public static func parse(_ input: String) throws -> KotoEnrollURI {
        let trimmed = input.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else {
            throw KotoCoreError.invalidEnrollURI("Enroll URI must not be empty")
        }
        guard !trimmed.contains("#") else {
            throw KotoCoreError.invalidEnrollURI("Enroll URI must not contain a fragment")
        }
        guard trimmed.lowercased().hasPrefix("koto://") else {
            throw KotoCoreError.invalidEnrollURI("Unsupported URI scheme: expected koto://")
        }

        let remainder = String(trimmed.dropFirst("koto://".count))
        let queryParts = remainder.split(separator: "?", maxSplits: 1, omittingEmptySubsequences: false)
        let authorityAndPath = String(queryParts[0])
        let rawQuery = queryParts.count > 1 ? String(queryParts[1]) : ""

        guard authorityAndPath.lowercased() == "enroll" else {
            if authorityAndPath.lowercased().hasPrefix("enroll/") {
                throw KotoCoreError.invalidEnrollURI("koto://enroll must not include a path")
            }
            throw KotoCoreError.invalidEnrollURI("Expected koto://enroll authority, got \(authorityAndPath)")
        }

        guard !rawQuery.isEmpty else {
            throw KotoCoreError.invalidEnrollURI("koto://enroll requires hub, code, and role query parameters")
        }

        let allowedKeys: Set<String> = ["hub", "code", "role"]
        var params: [String: String] = [:]

        for pair in rawQuery.split(separator: "&", omittingEmptySubsequences: false) {
            let pairStr = String(pair)
            guard let eqIdx = pairStr.firstIndex(of: "="), eqIdx > pairStr.startIndex else {
                throw KotoCoreError.invalidEnrollURI("Malformed query parameter: \(pairStr)")
            }
            let rawKey = String(pairStr[..<eqIdx])
            let rawVal = String(pairStr[pairStr.index(after: eqIdx)...])

            guard let key = rawKey.removingPercentEncoding,
                  let value = rawVal.removingPercentEncoding else {
                throw KotoCoreError.invalidEnrollURI("Malformed percent-encoding in query parameter \(rawKey)")
            }
            guard allowedKeys.contains(key) else {
                throw KotoCoreError.invalidEnrollURI("Unexpected query parameter \"\(key)\" in koto://enroll URI")
            }
            guard params[key] == nil else {
                throw KotoCoreError.invalidEnrollURI("Duplicate query parameter \"\(key)\" in koto://enroll URI")
            }
            params[key] = value
        }

        guard let hubRaw = params["hub"], let code = params["code"], let roleRaw = params["role"] else {
            throw KotoCoreError.invalidEnrollURI("koto://enroll requires hub, code, and role query parameters")
        }
        guard !code.isEmpty else {
            throw KotoCoreError.invalidEnrollURI("Enrollment code must not be empty")
        }

        guard let hubURL = URL(string: hubRaw),
              let scheme = hubURL.scheme?.lowercased(),
              scheme == "https" || scheme == "http",
              let host = hubURL.host, !host.isEmpty else {
            throw KotoCoreError.invalidEnrollURI("Enrollment hub must be a valid http(s) URL")
        }
        if scheme == "http", !URLSessionHubWebSocketDialer.isLoopbackHost(host) {
            throw KotoCoreError.invalidEnrollURI(
                "Refusing insecure http:// Hub URL for non-loopback host \(host); use https://"
            )
        }

        let role: KotoEnrollRole
        switch roleRaw {
        case "client":
            role = .client
        case "machine":
            role = .machine
        default:
            throw KotoCoreError.invalidEnrollURI("Invalid enroll role \"\(roleRaw)\": expected client or machine")
        }

        return KotoEnrollURI(hubURL: hubURL, code: code, role: role)
    }

    /// Parses a `koto://enroll` URI and strictly requires `role == .client`.
    public static func parseClient(_ input: String) throws -> KotoEnrollURI {
        let parsed = try parse(input)
        guard parsed.role == .client else {
            throw KotoCoreError.invalidEnrollRole(expected: .client, actual: parsed.role)
        }
        return parsed
    }
}

public enum KotoURIFormatter {
    private static let segmentAllowed = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "-._~"))

    public static func machine(machineId: String) -> String {
        "koto://machine/\(encodeSegment(machineId))"
    }

    public static func project(machineId: String, projectId: String) -> String {
        "koto://machine/\(encodeSegment(machineId))/project/\(encodeSegment(projectId))"
    }

    public static func session(machineId: String, projectId: String, sessionId: String) -> String {
        "koto://machine/\(encodeSegment(machineId))/project/\(encodeSegment(projectId))/session/\(encodeSegment(sessionId))"
    }

    public static func kanban(taskId: String) -> String {
        "koto://kanban/\(encodeSegment(taskId))"
    }

    private static func encodeSegment(_ value: String) -> String {
        value.addingPercentEncoding(withAllowedCharacters: segmentAllowed) ?? value
    }
}

public enum KotoURIParser {
    /// Extracts unique valid `koto://...` context reference URIs mentioned inline in a message
    /// (supporting `@koto://...` and bare `koto://...`, rejecting `koto://enroll`).
    /// Preserves first-seen order.
    public static func extractInlineContextReferenceURIs(from text: String) -> [String] {
        guard !text.isEmpty else { return [] }
        guard let regex = try? NSRegularExpression(pattern: #"@?koto://[^\s<>"'`)\]}]+"#, options: [.caseInsensitive]) else {
            return []
        }
        let nsRange = NSRange(text.startIndex..<text.endIndex, in: text)
        let matches = regex.matches(in: text, options: [], range: nsRange)

        var seen = Set<String>()
        var result: [String] = []
        let trailingPunct = CharacterSet(charactersIn: ".,;:!?")

        for match in matches {
            guard let range = Range(match.range, in: text) else { continue }
            var token = String(text[range])
            while let last = token.unicodeScalars.last, trailingPunct.contains(last) {
                token.removeLast()
            }
            if token.hasPrefix("@") {
                token.removeFirst()
            }
            guard let canonical = canonicalizeContextReferenceURI(token) else { continue }
            if seen.insert(canonical).inserted {
                result.append(canonical)
            }
        }
        return result
    }

    public static func canonicalizeContextReferenceURI(_ raw: String) -> String? {
        var trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.hasPrefix("@") {
            trimmed.removeFirst()
        }
        guard !trimmed.isEmpty,
              !trimmed.contains("#"),
              !trimmed.contains("?"),
              trimmed.lowercased().hasPrefix("koto://") else {
            return nil
        }

        let remainder = String(trimmed.dropFirst("koto://".count))
        let parts = remainder.split(separator: "/", omittingEmptySubsequences: false).map(String.init)
        guard let kind = parts.first?.lowercased(), !kind.isEmpty, kind != "enroll" else {
            return nil
        }
        let segments = Array(parts.dropFirst())
        guard !segments.isEmpty, segments.allSatisfy({ isSafeSegment($0) }) else {
            return nil
        }

        switch kind {
        case "kanban":
            guard segments.count == 1, let taskId = decodeSafeSegment(segments[0]) else { return nil }
            return KotoURIFormatter.kanban(taskId: taskId)
        case "machine":
            if segments.count == 1, let machineId = decodeSafeSegment(segments[0]) {
                return KotoURIFormatter.machine(machineId: machineId)
            }
            if segments.count == 3,
               segments[1] == "project",
               let machineId = decodeSafeSegment(segments[0]),
               let projectId = decodeSafeSegment(segments[2]) {
                return KotoURIFormatter.project(machineId: machineId, projectId: projectId)
            }
            if segments.count == 5,
               segments[1] == "project",
               segments[3] == "session",
               let machineId = decodeSafeSegment(segments[0]),
               let projectId = decodeSafeSegment(segments[2]),
               let sessionId = decodeSafeSegment(segments[4]) {
                return KotoURIFormatter.session(machineId: machineId, projectId: projectId, sessionId: sessionId)
            }
            return nil
        case "project":
            if segments.count == 1, let projectId = decodeSafeSegment(segments[0]) {
                let encoded = projectId.addingPercentEncoding(withAllowedCharacters: .alphanumerics.union(CharacterSet(charactersIn: "-._~"))) ?? projectId
                return "koto://project/\(encoded)"
            }
            if segments.count == 2,
               let machineId = decodeSafeSegment(segments[0]),
               let projectId = decodeSafeSegment(segments[1]) {
                return KotoURIFormatter.project(machineId: machineId, projectId: projectId)
            }
            return nil
        case "session":
            guard segments.count == 1, let sessionId = decodeSafeSegment(segments[0]) else { return nil }
            let encoded = sessionId.addingPercentEncoding(withAllowedCharacters: .alphanumerics.union(CharacterSet(charactersIn: "-._~"))) ?? sessionId
            return "koto://session/\(encoded)"
        default:
            return nil
        }
    }

    private static func isSafeSegment(_ raw: String) -> Bool {
        !raw.isEmpty && raw != "." && raw != ".."
    }

    private static func decodeSafeSegment(_ raw: String) -> String? {
        guard let decoded = raw.removingPercentEncoding,
              !decoded.isEmpty,
              decoded != ".",
              decoded != "..",
              !decoded.contains("/"),
              !decoded.contains("\\"),
              decoded.rangeOfCharacter(from: .whitespacesAndNewlines) == nil else {
            return nil
        }
        return decoded
    }
}

// MARK: - Hub Client Enrollment & Unpair

public struct KotoHubEnrollErrorResponse: Codable, Sendable, Equatable {
    public let error: KotoError

    public init(error: KotoError) {
        self.error = error
    }
}

/// Handles `koto://enroll?hub=...&code=...&role=client` pairing via `POST /api/v1/enroll`,
/// local Keychain persistence, and unpair cleanup.
public struct HubEnrollmentClient: Sendable {
    public let credentialStore: any HubCredentialStore
    private let transport: any KotoAttachmentHTTPTransport

    public init(
        credentialStore: any HubCredentialStore = KotoKeychainStore(),
        transport: any KotoAttachmentHTTPTransport = URLSessionAttachmentHTTPTransport()
    ) {
        self.credentialStore = credentialStore
        self.transport = transport
    }

    public static var defaultPlatform: String {
        #if os(macOS)
        return "darwin"
        #elseif os(iOS)
        return "ios"
        #else
        return "apple"
        #endif
    }

    public static var defaultArch: String {
        #if arch(arm64)
        return "arm64"
        #elseif arch(x86_64)
        return "x86_64"
        #else
        return "unknown"
        #endif
    }

    @discardableResult
    public func enroll(
        uriString: String,
        deviceName: String,
        deviceId: String? = nil,
        platform: String? = defaultPlatform,
        arch: String? = defaultArch
    ) async throws -> HubCredential {
        let parsed = try KotoEnrollURI.parseClient(uriString)
        return try await enroll(
            parsed,
            deviceName: deviceName,
            deviceId: deviceId,
            platform: platform,
            arch: arch
        )
    }

    @discardableResult
    public func enroll(
        _ enrollURI: KotoEnrollURI,
        deviceName: String,
        deviceId: String? = nil,
        platform: String? = defaultPlatform,
        arch: String? = defaultArch
    ) async throws -> HubCredential {
        guard enrollURI.role == .client else {
            throw KotoCoreError.invalidEnrollRole(expected: .client, actual: enrollURI.role)
        }
        let trimmedName = deviceName.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmedName.isEmpty else {
            throw KotoCoreError.wire(
                KotoError(code: .invalidRequest, message: "deviceName must not be empty", retryable: false)
            )
        }

        let endpointURL = try Self.buildEnrollEndpointURL(baseURL: enrollURI.hubURL)
        let payload = KotoHubEnrollRequest(
            code: enrollURI.code,
            role: .client,
            deviceName: trimmedName,
            deviceId: deviceId,
            platform: platform,
            arch: arch
        )
        let bodyData: Data
        do {
            bodyData = try JSONEncoder().encode(payload)
        } catch {
            throw KotoCoreError.encodingFailed("Failed to encode KotoHubEnrollRequest: \(error)")
        }

        var request = URLRequest(url: endpointURL)
        request.httpMethod = "POST"
        request.httpBody = bodyData
        request.setValue("application/json; charset=utf-8", forHTTPHeaderField: "Content-Type")
        request.setValue("application/json", forHTTPHeaderField: "Accept")

        let (responseData, httpResponse) = try await transport.send(request)
        guard (200...299).contains(httpResponse.statusCode) else {
            if let errResp = try? JSONDecoder().decode(KotoHubEnrollErrorResponse.self, from: responseData) {
                throw KotoCoreError.wire(errResp.error)
            }
            let code: KotoErrorCode
            switch httpResponse.statusCode {
            case 400: code = .invalidRequest
            case 401: code = .unauthorized
            case 403: code = .forbidden
            case 404: code = .notFound
            case 409: code = .conflict
            case 429: code = .rateLimited
            default: code = .internalError
            }
            throw KotoCoreError.wire(
                KotoError(
                    code: code,
                    message: "Hub enrollment failed (HTTP \(httpResponse.statusCode))",
                    retryable: httpResponse.statusCode >= 500 || httpResponse.statusCode == 429
                )
            )
        }

        let enrollResponse: KotoHubEnrollResponse
        do {
            enrollResponse = try JSONDecoder().decode(KotoHubEnrollResponse.self, from: responseData)
        } catch {
            throw KotoCoreError.decodingFailed("Failed to decode KotoHubEnrollResponse: \(error)")
        }

        guard enrollResponse.role == .client else {
            throw KotoCoreError.invalidEnrollRole(expected: .client, actual: enrollResponse.role)
        }
        guard let returnedHubURL = URL(string: enrollResponse.hubUrl) else {
            throw KotoCoreError.invalidHubEndpoint("Hub returned invalid hubUrl: \(enrollResponse.hubUrl)")
        }
        try Self.validateHubHTTPURL(returnedHubURL)
        guard let wsURL = URL(string: enrollResponse.wsUrl) else {
            throw KotoCoreError.invalidHubEndpoint("Hub returned invalid wsUrl: \(enrollResponse.wsUrl)")
        }
        try URLSessionHubWebSocketDialer.validateHubWSURL(wsURL)

        let credential = HubCredential(from: enrollResponse)
        try credentialStore.saveCredential(credential)
        return credential
    }

    public func unpair() throws {
        try credentialStore.clearCredential()
    }

    public static func validateHubHTTPURL(_ url: URL) throws {
        guard let scheme = url.scheme?.lowercased(), scheme == "https" || scheme == "http" else {
            throw KotoCoreError.invalidHubEndpoint("Hub URL scheme must be https (or loopback http)")
        }
        guard let host = url.host, !host.isEmpty else {
            throw KotoCoreError.invalidHubEndpoint("Hub URL must include a host")
        }
        if scheme == "http", !URLSessionHubWebSocketDialer.isLoopbackHost(host) {
            throw KotoCoreError.invalidHubEndpoint(
                "Refusing insecure http:// Hub URL for non-loopback host \(host); use https://"
            )
        }
    }

    private static func buildEnrollEndpointURL(baseURL: URL) throws -> URL {
        try validateHubHTTPURL(baseURL)
        guard var components = URLComponents(url: baseURL, resolvingAgainstBaseURL: false) else {
            throw KotoCoreError.invalidHubEndpoint("Malformed Hub URL: \(baseURL.absoluteString)")
        }
        let trimmedBase = components.path.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        components.path = trimmedBase.isEmpty ? "/api/v1/enroll" : "/\(trimmedBase)/api/v1/enroll"
        components.query = nil
        components.fragment = nil
        guard let url = components.url else {
            throw KotoCoreError.invalidHubEndpoint("Failed to construct Hub enroll URL")
        }
        return url
    }
}
