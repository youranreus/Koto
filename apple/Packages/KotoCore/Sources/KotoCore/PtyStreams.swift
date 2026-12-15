import Foundation
import KotoProtocol

/// Confined to the owning connection actor. One buffer and credit window per PTY.
final class PtyStreams {
    private static let maxPendingPtyEventsPerStream = 256
    private static let maxPendingPtyBytesPerStream = 256 * 1024
    private static let maxPendingPtyStreams = 64

    private var ptySubscribers: [String: [UUID: AsyncStream<PtyStreamEvent>.Continuation]] = [:]
    private var pendingPtyEvents: [String: [PtyStreamEvent]] = [:]
    private var pendingPtyBufferedBytes: [String: Int] = [:]
    private var ptyUncreditedBytes: [String: UInt32] = [:]

    func subscribePty(ptyId: String, remove: @escaping @Sendable (UUID) -> Void) -> AsyncStream<PtyStreamEvent> {
        let id = UUID()
        return AsyncStream { continuation in
            let buffered = self.pendingPtyEvents.removeValue(forKey: ptyId) ?? []
            self.pendingPtyBufferedBytes.removeValue(forKey: ptyId)

            var alreadyClosed = false
            for event in buffered {
                continuation.yield(event)
                if case .closed = event {
                    alreadyClosed = true
                }
            }

            if alreadyClosed {
                continuation.finish()
                return
            }

            var map = self.ptySubscribers[ptyId] ?? [:]
            map[id] = continuation
            self.ptySubscribers[ptyId] = map
            continuation.onTermination = { _ in remove(id) }
        }
    }

    static func sendPtyInput(ptyId: String, data: Data, connection: (any LoopbackWebSocketConnection)?) async throws {
        guard let connection else {
            throw KotoCoreError.readOnlyDisconnected
        }
        guard !data.isEmpty else { return }

        let maxChunk = PtyBinaryFrameCodec.defaultMaxChunkBytes
        var offset = data.startIndex
        while offset < data.endIndex {
            let end = data.index(offset, offsetBy: maxChunk, limitedBy: data.endIndex) ?? data.endIndex
            let chunk = Data(data[offset..<end])
            let encoded = try PtyBinaryFrameCodec.encodeData(ptyId: ptyId, payload: chunk)
            try await connection.send(.binary(encoded))
            offset = end
        }
    }

    func receive(_ ephemeralFrame: KotoEphemeralFrame) {
        if let ptyId = PtyBinaryFrameCodec.parsePtyId(from: ephemeralFrame.channel),
           ephemeralFrame.event == "pty.exited",
           let payload = try? KotoJSONCodec.decode(
               KotoPtyExitedPayload.self,
               from: .object(ephemeralFrame.payload)
           ) {
            yieldPtyEvent(.exited(payload), for: ptyId)
        }
    }

    func handleIncomingBinaryFrame(_ data: Data, connection: (any LoopbackWebSocketConnection)?) {
        guard let decoded = try? PtyBinaryFrameCodec.decode(data) else {
            return
        }
        switch decoded {
        case .data(let ptyId, let payload):
            yieldPtyEvent(.data(payload), for: ptyId)
            replenishPtyCreditIfNeeded(ptyId: ptyId, consumedBytes: UInt32(payload.count), connection: connection)
        case .credit:
            // Client-side keyboard input is low-volume; credit frames from machine are accepted cleanly.
            break
        case .close(let ptyId, let error):
            handleIncomingPtyClose(ptyId: ptyId, error: error)
        }
    }

    private func replenishPtyCreditIfNeeded(ptyId: String, consumedBytes: UInt32, connection: (any LoopbackWebSocketConnection)?) {
        guard consumedBytes > 0, let connection else { return }
        let accumulated = (ptyUncreditedBytes[ptyId] ?? 0) &+ consumedBytes
        if accumulated >= PtyBinaryFrameCodec.defaultCreditReplenishThreshold {
            ptyUncreditedBytes[ptyId] = 0
            if let creditFrame = try? PtyBinaryFrameCodec.encodeCredit(ptyId: ptyId, creditBytes: accumulated) {
                Task {
                    try? await connection.send(.binary(creditFrame))
                }
            }
        } else {
            ptyUncreditedBytes[ptyId] = accumulated
        }
    }

    private func yieldPtyEvent(_ event: PtyStreamEvent, for ptyId: String) {
        guard let subscribers = ptySubscribers[ptyId], !subscribers.isEmpty else {
            bufferPendingPtyEvent(event, for: ptyId)
            return
        }
        for (_, continuation) in subscribers {
            continuation.yield(event)
        }
    }

    private func handleIncomingPtyClose(ptyId: String, error: KotoError?) {
        ptyUncreditedBytes.removeValue(forKey: ptyId)
        if let subscribers = ptySubscribers.removeValue(forKey: ptyId), !subscribers.isEmpty {
            clearPendingPtyEvents(for: ptyId)
            for (_, continuation) in subscribers {
                continuation.yield(.closed(error))
                continuation.finish()
            }
        } else {
            bufferPendingPtyEvent(.closed(error), for: ptyId)
        }
    }

    private func bufferPendingPtyEvent(_ event: PtyStreamEvent, for ptyId: String) {
        if pendingPtyEvents[ptyId] == nil && pendingPtyEvents.count >= Self.maxPendingPtyStreams {
            return
        }
        var events = pendingPtyEvents[ptyId] ?? []
        var bufferedBytes = pendingPtyBufferedBytes[ptyId] ?? 0

        switch event {
        case .data(let payload):
            events.append(event)
            bufferedBytes += payload.count
            while events.count > Self.maxPendingPtyEventsPerStream || bufferedBytes > Self.maxPendingPtyBytesPerStream {
                if let dropIdx = events.firstIndex(where: {
                    if case .data = $0 { return true }
                    return false
                }) {
                    if case .data(let dropped) = events.remove(at: dropIdx) {
                        bufferedBytes = max(0, bufferedBytes - dropped.count)
                    }
                } else {
                    break
                }
            }
        case .exited, .closed:
            if events.count >= Self.maxPendingPtyEventsPerStream,
               let dropIdx = events.firstIndex(where: {
                   if case .data = $0 { return true }
                   return false
               }) {
                if case .data(let dropped) = events.remove(at: dropIdx) {
                    bufferedBytes = max(0, bufferedBytes - dropped.count)
                }
            }
            events.append(event)
        }

        pendingPtyEvents[ptyId] = events
        pendingPtyBufferedBytes[ptyId] = bufferedBytes
    }

    func clearPendingPtyEvents(for ptyId: String) {
        pendingPtyEvents.removeValue(forKey: ptyId)
        pendingPtyBufferedBytes.removeValue(forKey: ptyId)
    }

    func finishPtySubscribers(ptyId: String, error: KotoError?) {
        ptyUncreditedBytes.removeValue(forKey: ptyId)
        clearPendingPtyEvents(for: ptyId)
        guard let subscribers = ptySubscribers.removeValue(forKey: ptyId) else { return }
        for (_, continuation) in subscribers {
            continuation.yield(.closed(error))
            continuation.finish()
        }
    }

    func closeAllPtyStreams(with error: KotoError) {
        let allIds = Array(ptySubscribers.keys)
        for ptyId in allIds {
            finishPtySubscribers(ptyId: ptyId, error: error)
        }
        pendingPtyEvents.removeAll()
        pendingPtyBufferedBytes.removeAll()
        ptyUncreditedBytes.removeAll()
    }

    func removePtySubscriber(ptyId: String, subscriberId: UUID) {
        guard var subscribers = ptySubscribers[ptyId] else { return }
        subscribers.removeValue(forKey: subscriberId)
        if subscribers.isEmpty {
            ptySubscribers.removeValue(forKey: ptyId)
            ptyUncreditedBytes.removeValue(forKey: ptyId)
        } else {
            ptySubscribers[ptyId] = subscribers
        }
    }
}
