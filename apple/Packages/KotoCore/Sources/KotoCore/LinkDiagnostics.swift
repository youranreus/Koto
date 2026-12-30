import Foundation

public struct RemoteRequestTiming: Codable, Sendable, Equatable {
    public let at: Int
    public let totalMs: Double
    public let hubMs: Double?
    public let machineMs: Double?
}

public struct LinkDiagnostics: Codable, Sendable {
    public struct Sample: Codable, Sendable {
        public let at: Int
        public let ms: Double
    }

    public struct Event: Codable, Sendable {
        public enum Kind: String, Codable, Sendable {
            case connected, disconnected, recovered, retry, network, suspended, closed
        }
        public enum Reason: String, Codable, Sendable {
            case heartbeat_timeout, unknown, manual
        }
        public let at: Int
        public let kind: Kind
        public let reason: Reason?
        public let durationMs: Int?
    }

    public var request: RemoteRequestTiming?
    public var connectedAt: Int?
    public var disconnectedAt: Int?
    public var lastCommunicationAt: Int?
    public var latest: Sample?
    public var samples: [Sample] = []
    public var events: [Event] = []
    public var timeouts = 0
    public var disconnects24h = 0
    public var reconnects1h = 0
    public var averageMs: Double?
    public var peakMs: Double?
    public enum Quality: String, Codable, Sendable {
        case excellent, good, fair, poor
    }
    public var quality: Quality?
}

struct LinkHistory {
    static var now: Int { Int(Date.now.timeIntervalSince1970 * 1000) }
    var key = ""
    var snapshot = LinkDiagnostics()
    var missed: [Int] = []
    var timeout = false
    var requests: [String: RemoteRequestTiming] = [:]

    mutating func load(_ credential: HubCredential) {
        let namespace = "links." + [credential.hubId, credential.deviceId, credential.enrolledAt].joined(separator: "|")
        guard namespace != key else { return }
        self = .init()
        key = namespace
        if let data = UserDefaults.standard.data(forKey: key),
           let events = try? JSONDecoder().decode([LinkDiagnostics.Event].self, from: data) {
            snapshot.events = events
        }
    }

    mutating func record(_ kind: LinkDiagnostics.Event.Kind, reason: LinkDiagnostics.Event.Reason? = nil) {
        let now = Self.now
        prune(now)
        var kind = kind
        var duration: Int?
        switch kind {
        case .connected:
            if let last = snapshot.events.last(where: { $0.kind != .network && $0.kind != .retry }),
               last.kind == .disconnected {
                kind = .recovered
                duration = max(0, now - last.at)
            }
            snapshot.connectedAt = now
            snapshot.lastCommunicationAt = now
            snapshot.disconnectedAt = nil
            timeout = false
        case .disconnected, .closed:
            snapshot.disconnectedAt = now
        default: break
        }
        snapshot.events.append(.init(at: now, kind: kind, reason: reason, durationMs: duration))
        UserDefaults.standard.set(try? JSONEncoder().encode(snapshot.events), forKey: key)
    }

    mutating func prune(_ now: Int) {
        snapshot.events.removeAll { now - $0.at >= 86_400_000 }
        snapshot.samples.removeAll { now - $0.at >= 60_000 }
        missed.removeAll { now - $0 >= 60_000 }
    }

    mutating func read() -> LinkDiagnostics {
        let now = Self.now
        prune(now)
        var result = snapshot
        result.reconnects1h = result.events.filter { $0.kind == .recovered && now - $0.at < 3_600_000 }.count
        result.disconnects24h = result.events.filter { $0.kind == .disconnected }.count
        result.timeouts = missed.count
        let values = result.samples.map(\.ms)
        guard let peak = values.max() else { return result }
        let mean = values.reduce(0, +) / Double(values.count)
        result.averageMs = mean
        result.peakMs = peak
        if values.count >= 2 && result.disconnectedAt == nil {
            let base = mean < 80 ? 0 : mean < 200 ? 1 : mean < 500 ? 2 : 3
            let unstable = missed.count >= 2 || result.reconnects1h >= 3 || values.filter { abs($0 - mean) > max(80, mean / 2) }.count >= 2
            let ranks: [LinkDiagnostics.Quality] = [.excellent, .good, .fair, .poor]
            result.quality = ranks[min(3, base + (unstable ? 1 : 0))]
        }
        return result
    }
}

public struct HubLinkReport: Decodable, Sendable {
    public internal(set) var machines: [String: LinkDiagnostics]
    public let mind: LinkDiagnostics?
}

extension KotoStore {
    public func localLink() async -> LinkDiagnostics? { await hubRouter?.diagnostics() }
    public func remoteLinks() async -> HubLinkReport? {
        guard isHubConnected else { return nil }
        let pairing = hubCredential
        var links: HubLinkReport? = try? await hubRouter?.sendRequest(method: "hub.connection.diagnostics", params: [String:String](), timeout: .seconds(3))
        if links == nil { links = HubLinkReport(machines: [:], mind: nil) }
        for machine in machines {
            let timing = await hubRouter?.requestTiming(for: machine.machineId)
            if let timing {
                links?.machines[machine.machineId, default: LinkDiagnostics()].request = timing
            }
        }
        return pairing == hubCredential && isHubConnected ? links : nil
    }
}
