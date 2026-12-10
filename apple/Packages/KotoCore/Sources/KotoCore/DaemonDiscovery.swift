import Foundation
import KotoProtocol

public struct ValidatedLoopbackEndpoint: Sendable, Equatable {
    public let discovery: KotoDaemonDiscoveryInfo
    public let wsURL: URL

    public init(discovery: KotoDaemonDiscoveryInfo, wsURL: URL) {
        self.discovery = discovery
        self.wsURL = wsURL
    }
}

public protocol DaemonDiscoveryReader: Sendable {
    func readEndpoint() throws -> ValidatedLoopbackEndpoint
}

public enum LoopbackDiscoveryValidator {
    public static let strictLoopbackHost = "127.0.0.1"

    public static func validate(_ discovery: KotoDaemonDiscoveryInfo) throws -> ValidatedLoopbackEndpoint {
        guard !discovery.ownerId.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            throw KotoCoreError.invalidLoopbackDiscovery("ownerId must not be empty")
        }
        guard !discovery.machineId.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            throw KotoCoreError.invalidLoopbackDiscovery("machineId must not be empty")
        }
        guard !discovery.epochId.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            throw KotoCoreError.invalidLoopbackDiscovery("epochId must not be empty")
        }
        guard !discovery.loopbackToken.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            throw KotoCoreError.invalidLoopbackDiscovery("loopbackToken must not be empty")
        }
        guard discovery.host == strictLoopbackHost else {
            throw KotoCoreError.invalidLoopbackDiscovery(
                "Local loopback host must be \(strictLoopbackHost), got \(discovery.host)"
            )
        }
        guard (1...65535).contains(discovery.port) else {
            throw KotoCoreError.invalidLoopbackDiscovery("Invalid loopback port: \(discovery.port)")
        }
        guard let url = URL(string: discovery.wsUrl) else {
            throw KotoCoreError.invalidLoopbackDiscovery("Malformed wsUrl: \(discovery.wsUrl)")
        }
        guard url.scheme?.lowercased() == "ws" else {
            throw KotoCoreError.invalidLoopbackDiscovery(
                "Local loopback wsUrl must use ws:// scheme, got \(url.scheme ?? "nil")"
            )
        }
        guard url.host == strictLoopbackHost else {
            throw KotoCoreError.invalidLoopbackDiscovery(
                "Local loopback wsUrl host must be \(strictLoopbackHost), got \(url.host ?? "nil")"
            )
        }
        guard url.port == discovery.port else {
            throw KotoCoreError.invalidLoopbackDiscovery(
                "wsUrl port (\(url.port.map(String.init) ?? "nil")) does not match discovery.port (\(discovery.port))"
            )
        }
        return ValidatedLoopbackEndpoint(discovery: discovery, wsURL: url)
    }
}

public struct FileDaemonDiscoveryReader: DaemonDiscoveryReader, Sendable {
    public let daemonJSONURL: URL

    public init(daemonJSONURL: URL = FileDaemonDiscoveryReader.defaultDaemonJSONURL()) {
        self.daemonJSONURL = daemonJSONURL
    }

    public static func defaultDaemonJSONURL(homeDirectory: URL = URL.homeDirectory) -> URL {
        homeDirectory
            .appendingPathComponent(".koto", isDirectory: true)
            .appendingPathComponent("userdata", isDirectory: true)
            .appendingPathComponent("daemon.json", isDirectory: false)
    }

    public func readEndpoint() throws -> ValidatedLoopbackEndpoint {
        guard FileManager.default.fileExists(atPath: daemonJSONURL.path) else {
            throw KotoCoreError.discoveryNotFound(daemonJSONURL.path)
        }
        let data: Data
        do {
            data = try Data(contentsOf: daemonJSONURL)
        } catch {
            throw KotoCoreError.invalidLoopbackDiscovery(
                "Unable to read \(daemonJSONURL.path): \(error.localizedDescription)"
            )
        }
        let discovery: KotoDaemonDiscoveryInfo
        do {
            discovery = try JSONDecoder().decode(KotoDaemonDiscoveryInfo.self, from: data)
        } catch {
            throw KotoCoreError.invalidLoopbackDiscovery(
                "Unable to decode daemon.json: \(error.localizedDescription)"
            )
        }
        return try LoopbackDiscoveryValidator.validate(discovery)
    }
}
