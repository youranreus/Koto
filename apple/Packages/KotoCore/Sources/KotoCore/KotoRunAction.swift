import Foundation
import KotoProtocol

public struct KotoRunAction: Codable, Equatable, Sendable {
    public let name: String
    public let command: String
    public let directory: String?

    /// Replace the fresh interactive shell so its exit event carries the action's status.
    public var launchInput: Data {
        let literal = command.replacingOccurrences(of: "'", with: "'\\''")
        return Data("exec /bin/sh -c '\(literal)'\r".utf8)
    }

    public init?(name: String, command: String, directory: String = "") {
        let name = name.trimmingCharacters(in: .whitespacesAndNewlines)
        let directory = directory.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !name.isEmpty, !command.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              !command.contains("\0") else { return nil }
        self.name = name
        self.command = command
        self.directory = directory.isEmpty ? nil : directory
    }
}

extension KotoStore {
    /// Read only the manifest of the target worktree. Never invoke a package manager for discovery.
    public func discoverRunActions(sessionID: String) async throws -> [KotoRunAction] {
        struct Manifest: Decodable {
            let packageManager: String?
            let scripts: [String: String]?
        }
        guard let session = sessionsById[sessionID] else { throw KotoCoreError.readOnlyDisconnected }
        let result: KotoProjectFileReadResult = try await sendRoutedMachineRequest(
            targetMachineId: session.machineId, method: "project.file.read",
            params: KotoProjectFileReadParams(projectId: session.projectId, path: "package.json", sessionId: sessionID)
        )
        try Task.checkCancellation()
        guard result.machineId == session.machineId, result.projectId == session.projectId,
              result.path == "package.json", !result.truncated else { return [] }
        let manifest = try JSONDecoder().decode(Manifest.self, from: Data(result.content.utf8))
        guard let scripts = manifest.scripts else { return [] }
        let requested = manifest.packageManager?.components(separatedBy: "@").first ?? ""
        let manager = ["npm", "pnpm", "yarn", "bun"].contains(requested) ? requested : "npm"
        return scripts.keys.sorted().compactMap { name in
            guard name.wholeMatch(of: /[A-Za-z0-9_][A-Za-z0-9_.:-]*/) != nil else { return nil }
            return KotoRunAction(name: name, command: "\(manager) run \(name)")
        }
    }
}
