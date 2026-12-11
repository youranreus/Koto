import Foundation
import KotoProtocol

/// Real URLSessionWebSocketTask-based transport for connecting Clients to self-hosted Hub.
///
/// Security invariants (ADR-0001 / ADR-0006):
/// - Requires `wss://` for all non-loopback hosts (allows `ws://` strictly for loopback
///   `127.0.0.1` / `localhost` / `::1` unless `allowInsecureWS` is explicitly enabled).
/// - Authenticates via per-device `Authorization: Bearer <credential>`.
/// - Enforces the 4 MiB wire frame limit (`maximumMessageSize`).
public final class URLSessionHubWebSocketDialer: LoopbackWebSocketDialer, Sendable {
    private let configuration: URLSessionConfiguration
    private let allowInsecureWS: Bool

    public init(
        configuration: URLSessionConfiguration = .ephemeral,
        allowInsecureWS: Bool = false
    ) {
        self.configuration = (configuration.copy() as? URLSessionConfiguration) ?? .default
        self.allowInsecureWS = allowInsecureWS
    }

    public static func isLoopbackHost(_ host: String) -> Bool {
        let normalized = host.lowercased()
        return normalized == "127.0.0.1"
            || normalized == "localhost"
            || normalized == "::1"
            || normalized == "[::1]"
    }

    public func dial(url: URL, headers: [String: String]) async throws -> any LoopbackWebSocketConnection {
        try Self.validateHubWSURL(url, allowInsecureWS: allowInsecureWS)

        var request = URLRequest(url: url)
        for (key, value) in headers {
            request.setValue(value, forHTTPHeaderField: key)
        }

        let session = URLSession(configuration: configuration)
        let webSocketTask = session.webSocketTask(with: request)
        webSocketTask.maximumMessageSize = 4 * 1024 * 1024 // 4 MiB wire limit
        webSocketTask.resume()

        return URLSessionHubWebSocketConnection(session: session, task: webSocketTask)
    }

    public static func validateHubWSURL(_ url: URL, allowInsecureWS: Bool = false) throws {
        guard let scheme = url.scheme?.lowercased() else {
            throw KotoCoreError.invalidHubEndpoint("Hub WebSocket URL missing scheme: \(url.absoluteString)")
        }
        guard let host = url.host?.lowercased(), !host.isEmpty else {
            throw KotoCoreError.invalidHubEndpoint("Hub WebSocket URL missing host: \(url.absoluteString)")
        }
        if scheme == "wss" {
            return
        }
        if scheme == "ws" {
            if Self.isLoopbackHost(host) || allowInsecureWS {
                return
            }
            throw KotoCoreError.invalidHubEndpoint(
                "Refusing insecure ws:// connection to non-loopback Hub host \(host); use wss://"
            )
        }
        throw KotoCoreError.invalidHubEndpoint(
            "Hub WebSocket URL must use wss:// (or loopback ws://), got \(scheme)://"
        )
    }
}

private final class URLSessionHubWebSocketConnection: LoopbackWebSocketConnection, @unchecked Sendable {
    private let session: URLSession
    private let task: URLSessionWebSocketTask
    let incomingMessages: AsyncThrowingStream<LoopbackTransportMessage, Error>

    init(session: URLSession, task: URLSessionWebSocketTask) {
        self.session = session
        self.task = task

        var continuationBox: AsyncThrowingStream<LoopbackTransportMessage, Error>.Continuation?
        self.incomingMessages = AsyncThrowingStream { continuation in
            continuationBox = continuation
        }

        guard let continuation = continuationBox else { return }

        let receiveLoopTask = Task { [weak task] in
            while !Task.isCancelled {
                guard let task else {
                    continuation.finish()
                    return
                }
                do {
                    let message = try await task.receive()
                    switch message {
                    case .string(let text):
                        continuation.yield(.text(text))
                    case .data(let data):
                        continuation.yield(.binary(data))
                    @unknown default:
                        break
                    }
                } catch {
                    let mapped = Self.classifyTransportError(
                        statusCode: (task.response as? HTTPURLResponse)?.statusCode,
                        closeCode: task.closeCode,
                        closeReason: task.closeReason.flatMap { String(data: $0, encoding: .utf8) },
                        underlyingError: error
                    )
                    continuation.finish(throwing: mapped)
                    return
                }
            }
            continuation.finish()
        }

        continuation.onTermination = { _ in
            receiveLoopTask.cancel()
        }
    }

    deinit {
        task.cancel(with: .goingAway, reason: nil)
        session.invalidateAndCancel()
    }

    func send(_ message: LoopbackTransportMessage) async throws {
        do {
            switch message {
            case .text(let text):
                try await task.send(.string(text))
            case .binary(let data):
                try await task.send(.data(data))
            }
        } catch {
            throw Self.classifyTransportError(
                statusCode: (task.response as? HTTPURLResponse)?.statusCode,
                closeCode: task.closeCode,
                closeReason: task.closeReason.flatMap { String(data: $0, encoding: .utf8) },
                underlyingError: error
            )
        }
    }

    func sendPing() async throws {
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            task.sendPing { [task] error in
                if let error {
                    let mapped = Self.classifyTransportError(
                        statusCode: (task.response as? HTTPURLResponse)?.statusCode,
                        closeCode: task.closeCode,
                        closeReason: task.closeReason.flatMap { String(data: $0, encoding: .utf8) },
                        underlyingError: error
                    )
                    continuation.resume(throwing: mapped)
                } else {
                    continuation.resume()
                }
            }
        }
    }

    func close(code: Int, reason: String?) async {
        let wsCode = URLSessionWebSocketTask.CloseCode(rawValue: code) ?? .normalClosure
        task.cancel(with: wsCode, reason: reason?.data(using: .utf8))
        session.invalidateAndCancel()
    }

    static func classifyTransportError(
        statusCode: Int?,
        closeCode: URLSessionWebSocketTask.CloseCode,
        closeReason: String?,
        underlyingError: Error
    ) -> KotoCoreError {
        if closeCode == .policyViolation, let closeReason, closeReason.contains("protocol_incompatible") {
            return .protocolIncompatible(
                KotoError(
                    code: .protocolIncompatible,
                    message: closeReason,
                    retryable: false
                )
            )
        }
        if statusCode == 401 || statusCode == 403 {
            let code: KotoErrorCode = statusCode == 401 ? .unauthorized : .forbidden
            return .hubUnauthorized(
                KotoError(
                    code: code,
                    message: closeReason ?? "Hub rejected client credential (HTTP \(statusCode!))",
                    retryable: false
                )
            )
        }
        if closeCode.rawValue == 4001 || closeCode.rawValue == 4003 {
            return .hubUnauthorized(
                KotoError(
                    code: closeCode.rawValue == 4001 ? .unauthorized : .forbidden,
                    message: closeReason ?? "Hub rejected client credential",
                    retryable: false
                )
            )
        }
        return .transportClosed(closeReason ?? underlyingError.localizedDescription)
    }
}
