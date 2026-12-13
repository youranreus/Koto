import Foundation
import KotoProtocol
import Security
import Testing
@testable import KotoCore

private final class MockPairingHTTPTransport: KotoAttachmentHTTPTransport, @unchecked Sendable {
    private let lock = NSLock()
    private var _requests: [URLRequest] = []
    private let handler: @Sendable (URLRequest) async throws -> (Data, HTTPURLResponse)

    var requests: [URLRequest] {
        lock.withLock { _requests }
    }

    init(handler: @escaping @Sendable (URLRequest) async throws -> (Data, HTTPURLResponse)) {
        self.handler = handler
    }

    func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        lock.withLock { _requests.append(request) }
        return try await handler(request)
    }
}

@Suite("Hub Keychain Pairing & koto://enroll")
struct HubPairingTests {
    @Test func keychainQueryAndAddAttributesStrictlyDisableICloudSyncAndUseThisDeviceOnly() throws {
        let baseQuery = KotoKeychainStore.buildBaseQuery(
            service: "dev.koto.test.hub",
            account: "hub-client"
        )
        #expect(baseQuery[kSecClass as String] as? String == (kSecClassGenericPassword as String))
        #expect(baseQuery[kSecAttrService as String] as? String == "dev.koto.test.hub")
        #expect(baseQuery[kSecAttrAccount as String] as? String == "hub-client")

        let syncFlag = baseQuery[kSecAttrSynchronizable as String] as? Bool
        #expect(syncFlag == false)

        let payload = Data("{\"secret\":\"token\"}".utf8)
        let addAttrs = KotoKeychainStore.buildAddAttributes(
            service: "dev.koto.test.hub",
            account: "hub-client",
            data: payload
        )
        #expect(addAttrs[kSecAttrSynchronizable as String] as? Bool == false)
        #expect(
            addAttrs[kSecAttrAccessible as String] as? String
                == (kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly as String)
        )
        #expect(addAttrs[kSecValueData as String] as? Data == payload)

        #if os(macOS)
        let dpQuery = KotoKeychainStore.buildBaseQuery(
            service: "dev.koto.test.hub",
            account: "hub-client",
            useDataProtectionKeychain: true
        )
        #expect(dpQuery[kSecUseDataProtectionKeychain as String] as? Bool == true)
        #expect(dpQuery[kSecAttrSynchronizable as String] as? Bool == false)
        #endif

        #expect(KotoKeychainStore.shouldFallbackFromDataProtectionKeychain(status: errSecMissingEntitlement) == true)
        #expect(KotoKeychainStore.shouldFallbackFromDataProtectionKeychain(status: errSecUserCanceled) == false)
    }

    @Test func parsesValidClientEnrollURIAndRejectsMalformedOrMachineRoleURIs() throws {
        let validURI = "koto://enroll?hub=https%3A%2F%2Fhub.example.com%3A8443&code=koto_otc_12345&role=client"
        let parsed = try KotoEnrollURI.parseClient(validURI)
        #expect(parsed.hubURL.absoluteString == "https://hub.example.com:8443")
        #expect(parsed.code == "koto_otc_12345")
        #expect(parsed.role == .client)

        let machineURI = "koto://enroll?hub=https://hub.example.com&code=koto_otc_999&role=machine"
        let parsedAny = try KotoEnrollURI.parse(machineURI)
        #expect(parsedAny.role == .machine)

        #expect(throws: KotoCoreError.invalidEnrollRole(expected: .client, actual: .machine)) {
            _ = try KotoEnrollURI.parseClient(machineURI)
        }

        let invalidURIs = [
            "",
            "https://hub.example.com",
            "koto://enroll",
            "koto://enroll/extra?hub=https://hub.example.com&code=abc&role=client",
            "koto://enroll?hub=https://hub.example.com&code=abc&role=client#frag",
            "koto://enroll?hub=ftp://hub.example.com&code=abc&role=client",
            "koto://enroll?hub=https://hub.example.com&code=&role=client",
            "koto://enroll?hub=https://hub.example.com&code=abc&role=admin",
            "koto://enroll?hub=https://hub.example.com&code=abc&role=client&extra=1",
            "koto://enroll?hub=https://hub.example.com&hub=https://evil.com&code=abc&role=client",
        ]
        for raw in invalidURIs {
            #expect(throws: (any Error).self, "Expected invalid URI to fail: \(raw)") {
                _ = try KotoEnrollURI.parseClient(raw)
            }
        }
    }

    @Test func extractsInlineKotoContextReferenceURIsAndFormatsCanonicalURIs() {
        #expect(KotoURIFormatter.kanban(taskId: "task-42") == "koto://kanban/task-42")
        #expect(
            KotoURIFormatter.session(machineId: "m-1", projectId: "p-1", sessionId: "s-1")
                == "koto://machine/m-1/project/p-1/session/s-1"
        )

        let text = "Please check @koto://machine/m-1/project/p-1/session/s-1, also koto://kanban/t-9! Ignore koto://enroll?hub=https://h&code=c&role=client and duplicate @koto://kanban/t-9."
        let uris = KotoURIParser.extractInlineContextReferenceURIs(from: text)
        #expect(uris == [
            "koto://machine/m-1/project/p-1/session/s-1",
            "koto://kanban/t-9",
        ])
    }

    @Test func enrollClientPostsToEnrollEndpointPersistsCredentialAndUnpairClearsStore() async throws {
        let credentialStore = InMemoryHubCredentialStore()
        let transport = MockPairingHTTPTransport { request in
            #expect(request.httpMethod == "POST")
            #expect(request.url?.absoluteString == "https://hub.example.com/api/v1/enroll")
            #expect(request.value(forHTTPHeaderField: "Content-Type")?.contains("application/json") == true)

            let body = try #require(request.httpBody)
            let enrollReq = try JSONDecoder().decode(KotoHubEnrollRequest.self, from: body)
            #expect(enrollReq.code == "otc-secret")
            #expect(enrollReq.role == .client)
            #expect(enrollReq.deviceName == "My Mac")

            let responsePayload = KotoHubEnrollResponse(
                deviceId: "client-mac-1",
                role: .client,
                credential: "hub-bearer-token-xyz",
                hubId: "hub-main",
                epochId: "hub-epoch-1",
                hubUrl: "https://hub.example.com",
                wsUrl: "wss://hub.example.com/ws",
                enrolledAt: "2026-12-11T12:00:00Z"
            )
            let data = try JSONEncoder().encode(responsePayload)
            let http = HTTPURLResponse(
                url: request.url!,
                statusCode: 200,
                httpVersion: nil,
                headerFields: ["Content-Type": "application/json"]
            )!
            return (data, http)
        }

        let client = HubEnrollmentClient(credentialStore: credentialStore, transport: transport)
        let enrolled = try await client.enroll(
            uriString: "koto://enroll?hub=https%3A%2F%2Fhub.example.com&code=otc-secret&role=client",
            deviceName: "My Mac"
        )

        #expect(enrolled.hubId == "hub-main")
        #expect(enrolled.deviceId == "client-mac-1")
        #expect(enrolled.role == .client)
        #expect(enrolled.credential == "hub-bearer-token-xyz")
        #expect(enrolled.wsUrl == "wss://hub.example.com/ws")

        let stored = try credentialStore.loadCredential()
        #expect(stored == enrolled)

        let attachmentProvider = HubCredentialAttachmentEndpointProvider(credentialStore: credentialStore)
        let attEndpoint = try attachmentProvider.readHubEndpoint()
        #expect(attEndpoint?.baseURL.absoluteString == "https://hub.example.com")
        #expect(attEndpoint?.bearerToken == "hub-bearer-token-xyz")

        // Unpair clears persisted credential
        try client.unpair()
        #expect(try credentialStore.loadCredential() == nil)
        #expect(try attachmentProvider.readHubEndpoint() == nil)
    }

    @Test func enrollRejectsMachineRoleWithoutSendingHTTPAndSurfacesWireErrors() async throws {
        let credentialStore = InMemoryHubCredentialStore()
        let transport = MockPairingHTTPTransport { request in
            let errBody = KotoHubEnrollErrorResponse(
                error: KotoError(
                    code: .unauthorized,
                    message: "Enrollment code expired or already used",
                    retryable: false
                )
            )
            let data = try JSONEncoder().encode(errBody)
            let http = HTTPURLResponse(
                url: request.url!,
                statusCode: 401,
                httpVersion: nil,
                headerFields: ["Content-Type": "application/json"]
            )!
            return (data, http)
        }

        let client = HubEnrollmentClient(credentialStore: credentialStore, transport: transport)

        await #expect(throws: KotoCoreError.invalidEnrollRole(expected: .client, actual: .machine)) {
            _ = try await client.enroll(
                uriString: "koto://enroll?hub=https://hub.example.com&code=otc-m&role=machine",
                deviceName: "My Mac"
            )
        }
        #expect(transport.requests.isEmpty)

        do {
            _ = try await client.enroll(
                uriString: "koto://enroll?hub=https://hub.example.com&code=otc-expired&role=client",
                deviceName: "My Mac"
            )
            Issue.record("Expected enroll to fail with 401 wire error")
        } catch let error as KotoCoreError {
            #expect(error.kotoError?.code == .unauthorized)
        }
        #expect(transport.requests.count == 1)
        #expect(try credentialStore.loadCredential() == nil)
    }

    @Test func parseRejectsNonLoopbackHTTPAndAllowsLoopbackHTTPAndRemoteHTTPS() throws {
        // Remote https:// is allowed
        let remoteHTTPS = try KotoEnrollURI.parseClient(
            "koto://enroll?hub=https%3A%2F%2Fhub.example.com&code=otc-1&role=client"
        )
        #expect(remoteHTTPS.hubURL.absoluteString == "https://hub.example.com")

        // Loopback http:// is allowed for local development & tests
        for loopback in [
            "http://127.0.0.1:8787",
            "http://localhost:8787",
            "http://[::1]:8787",
        ] {
            let encoded = loopback.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? loopback
            let parsed = try KotoEnrollURI.parseClient("koto://enroll?hub=\(encoded)&code=otc-local&role=client")
            #expect(parsed.hubURL.scheme == "http")
        }

        // Non-loopback http:// MUST be rejected so enroll codes never travel in plaintext
        for insecureRemote in [
            "koto://enroll?hub=http://hub.example.com&code=otc-secret&role=client",
            "koto://enroll?hub=http://10.0.0.5:8787&code=otc-secret&role=client",
            "koto://enroll?hub=http://192.168.1.20:8787&code=otc-secret&role=machine",
        ] {
            do {
                _ = try KotoEnrollURI.parse(insecureRemote)
                Issue.record("Expected non-loopback http:// URI to be rejected: \(insecureRemote)")
            } catch let error as KotoCoreError {
                if case .invalidEnrollURI = error {} else {
                    Issue.record("Expected invalidEnrollURI for \(insecureRemote), got \(error)")
                }
            }
        }
    }

    @Test func enrollRejectsInsecureHTTPURIAndInsecureReturnedEndpointsBeforePersisting() async throws {
        let credentialStore = InMemoryHubCredentialStore()
        final class ModeBox: @unchecked Sendable {
            private let lock = NSLock()
            var wsUrl = "ws://hub.example.com/ws"
            var hubUrl = "https://hub.example.com"
            func set(hubUrl: String, wsUrl: String) {
                lock.withLock {
                    self.hubUrl = hubUrl
                    self.wsUrl = wsUrl
                }
            }
            func get() -> (String, String) {
                lock.withLock { (hubUrl, wsUrl) }
            }
        }
        let modeBox = ModeBox()

        let transport = MockPairingHTTPTransport { request in
            let (returnedHub, returnedWS) = modeBox.get()
            let responsePayload = KotoHubEnrollResponse(
                deviceId: "client-mac-1",
                role: .client,
                credential: "hub-bearer-token-xyz",
                hubId: "hub-main",
                epochId: "hub-epoch-1",
                hubUrl: returnedHub,
                wsUrl: returnedWS,
                enrolledAt: "2026-12-11T12:00:00Z"
            )
            let data = try JSONEncoder().encode(responsePayload)
            let http = HTTPURLResponse(
                url: request.url!,
                statusCode: 200,
                httpVersion: nil,
                headerFields: ["Content-Type": "application/json"]
            )!
            return (data, http)
        }

        let client = HubEnrollmentClient(credentialStore: credentialStore, transport: transport)

        // 1. Directly constructed KotoEnrollURI with non-loopback http:// MUST fail before any HTTP call
        let directInsecure = KotoEnrollURI(
            hubURL: URL(string: "http://hub.example.com")!,
            code: "otc-plaintext",
            role: .client
        )
        do {
            _ = try await client.enroll(directInsecure, deviceName: "My Mac")
            Issue.record("Expected non-loopback http:// enroll to fail")
        } catch let error as KotoCoreError {
            if case .invalidHubEndpoint = error {} else {
                Issue.record("Expected invalidHubEndpoint, got \(error)")
            }
        }
        #expect(transport.requests.isEmpty)
        #expect(try credentialStore.loadCredential() == nil)

        // 2. Returned insecure non-loopback ws:// MUST fail via URLSessionHubWebSocketDialer.validateHubWSURL before Keychain save
        modeBox.set(hubUrl: "https://hub.example.com", wsUrl: "ws://hub.example.com/ws")
        do {
            _ = try await client.enroll(
                uriString: "koto://enroll?hub=https://hub.example.com&code=otc-1&role=client",
                deviceName: "My Mac"
            )
            Issue.record("Expected insecure non-loopback wsUrl in response to be rejected")
        } catch let error as KotoCoreError {
            if case .invalidHubEndpoint = error {} else {
                Issue.record("Expected invalidHubEndpoint, got \(error)")
            }
        }
        #expect(try credentialStore.loadCredential() == nil)

        // 3. Returned insecure non-loopback http:// hubUrl MUST also be rejected before Keychain save
        modeBox.set(hubUrl: "http://hub.example.com", wsUrl: "wss://hub.example.com/ws")
        do {
            _ = try await client.enroll(
                uriString: "koto://enroll?hub=https://hub.example.com&code=otc-2&role=client",
                deviceName: "My Mac"
            )
            Issue.record("Expected insecure non-loopback hubUrl in response to be rejected")
        } catch let error as KotoCoreError {
            if case .invalidHubEndpoint = error {} else {
                Issue.record("Expected invalidHubEndpoint, got \(error)")
            }
        }
        #expect(try credentialStore.loadCredential() == nil)

        // 4. Loopback http:// + ws:// succeeds and persists cleanly
        modeBox.set(hubUrl: "http://127.0.0.1:8787", wsUrl: "ws://127.0.0.1:8787/ws")
        let enrolled = try await client.enroll(
            uriString: "koto://enroll?hub=http%3A%2F%2F127.0.0.1%3A8787&code=otc-local&role=client",
            deviceName: "My Mac"
        )
        #expect(enrolled.wsUrl == "ws://127.0.0.1:8787/ws")
        #expect(try credentialStore.loadCredential() == enrolled)
    }
}
