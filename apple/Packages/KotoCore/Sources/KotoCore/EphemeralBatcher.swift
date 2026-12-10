import Foundation
import KotoProtocol

/// Batches high-frequency ephemeral stream frames to a frame-rate cadence (~60fps)
/// so SwiftUI `@Observable` views do not re-render on every single delta packet.
@MainActor
public final class EphemeralStreamBatcher {
    private static let turnDraftSnapshotEventName: String = {
        if let data = try? JSONEncoder().encode(KotoSessionEphemeralEventType.turnDraftSnapshot),
           let decoded = try? JSONDecoder().decode(String.self, from: data) {
            return decoded
        }
        return "turn_draft_snapshot"
    }()

    private let flushInterval: Duration
    private let onFlush: @MainActor ([KotoEphemeralFrame]) -> Void

    private var buffer: [KotoEphemeralFrame] = []
    private var scheduledFlushTask: Task<Void, Never>?

    public var bufferedCount: Int {
        buffer.count
    }

    public init(
        flushInterval: Duration = .milliseconds(16),
        onFlush: @escaping @MainActor ([KotoEphemeralFrame]) -> Void
    ) {
        self.flushInterval = flushInterval
        self.onFlush = onFlush
    }

    public func enqueue(_ frame: KotoEphemeralFrame) {
        buffer.append(frame)

        // Flush immediately on turn_draft_snapshot so resuming a turn renders without delay
        if frame.event == Self.turnDraftSnapshotEventName {
            flushNow()
            return
        }

        guard scheduledFlushTask == nil else { return }

        if flushInterval <= .zero {
            flushNow()
            return
        }

        scheduledFlushTask = Task { @MainActor [weak self, flushInterval] in
            do {
                try await Task.sleep(for: flushInterval)
            } catch {
                return
            }
            self?.flushNow()
        }
    }

    public func flushNow() {
        scheduledFlushTask?.cancel()
        scheduledFlushTask = nil
        guard !buffer.isEmpty else { return }
        let batch = buffer
        buffer.removeAll(keepingCapacity: true)
        onFlush(batch)
    }

    public func cancel() {
        scheduledFlushTask?.cancel()
        scheduledFlushTask = nil
        buffer.removeAll()
    }
}
