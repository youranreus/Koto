import Foundation
import KotoProtocol

public enum LoopbackTransportMessage: Sendable, Equatable {
    case text(String)
    case binary(Data)
}

public protocol LoopbackWebSocketConnection: Sendable {
    var incomingMessages: AsyncThrowingStream<LoopbackTransportMessage, Error> { get }
    func send(_ message: LoopbackTransportMessage) async throws
    func sendPing() async throws
    func close(code: Int, reason: String?) async
}

public protocol LoopbackWebSocketDialer: Sendable {
    func dial(url: URL, headers: [String: String]) async throws -> any LoopbackWebSocketConnection
}

/// Real URLSessionWebSocketTask-based local loopback transport.
/// Enforces `ws://127.0.0.1` strictly and never routes to Hub.
public final class URLSessionLoopbackDialer: LoopbackWebSocketDialer, Sendable {
    private let configuration: URLSessionConfiguration

    public init(configuration: URLSessionConfiguration = .ephemeral) {
        self.configuration = configuration
    }

    public func dial(url: URL, headers: [String: String]) async throws -> any LoopbackWebSocketConnection {
        guard url.scheme?.lowercased() == "ws", url.host == LoopbackDiscoveryValidator.strictLoopbackHost else {
            throw KotoCoreError.invalidLoopbackDiscovery(
                "Refusing to dial non-loopback URL: \(url.absoluteString)"
            )
        }

        var request = URLRequest(url: url)
        for (key, value) in headers {
            request.setValue(value, forHTTPHeaderField: key)
        }

        let session = URLSession(configuration: configuration)
        let webSocketTask = session.webSocketTask(with: request)
        webSocketTask.maximumMessageSize = 4 * 1024 * 1024 // 4 MiB wire limit
        webSocketTask.resume()

        return URLSessionLoopbackConnection(session: session, task: webSocketTask)
    }
}

private final class URLSessionLoopbackConnection: LoopbackWebSocketConnection, @unchecked Sendable {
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
                    let closeCode = task.closeCode
                    let closeReason = task.closeReason.flatMap { String(data: $0, encoding: .utf8) }
                    if closeCode == .policyViolation, let closeReason, closeReason.contains("protocol_incompatible") {
                        continuation.finish(
                            throwing: KotoCoreError.protocolIncompatible(
                                KotoError(
                                    code: .protocolIncompatible,
                                    message: closeReason,
                                    retryable: false
                                )
                            )
                        )
                    } else {
                        continuation.finish(
                            throwing: KotoCoreError.transportClosed(
                                closeReason ?? error.localizedDescription
                            )
                        )
                    }
                    return
                }
            }
            continuation.finish()
        }

        continuation.onTermination = { _ in
            receiveLoopTask.cancel()
        }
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
            throw KotoCoreError.transportClosed(error.localizedDescription)
        }
    }

    func sendPing() async throws {
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            task.sendPing { error in
                if let error {
                    continuation.resume(throwing: KotoCoreError.transportClosed(error.localizedDescription))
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
}
