import Foundation
import KotoProtocol

// MARK: - Composer Mentions & Per-Harness Skill Catalog Cache Types

internal struct HarnessSkillCacheKey: Hashable, Sendable {
    let machineKey: String
    let harnessKey: String
    let cwd: String

    init(machineKey: String, harnessId: KotoHarnessId, cwd: String) {
        self.machineKey = machineKey
        self.harnessKey = Self.canonicalHarnessKey(harnessId)
        self.cwd = cwd
    }

    private static func canonicalHarnessKey(_ harnessId: KotoHarnessId) -> String {
        switch harnessId {
        case .antigravity:
            return "antigravity"
        case .codex:
            return "codex"
        case .claude:
            return "claude"
        case .cursor:
            return "cursor"
        case .acp:
            return "acp"
        case .unknown(let raw):
            return "unknown:\(raw)"
        }
    }
}

internal struct CachedHarnessSkillsEntry: Sendable, Equatable {
    let skills: [KotoHarnessSkillEntry]
    let fetchedAt: Date
    var needsRefresh = false
}

internal struct ProjectImageThumbnailCacheKey: Hashable, Sendable {
    let machineKey: String
    let cwd: String
    let relativePath: String
}

internal struct ProjectImageThumbnailCache: Sendable, Equatable {
    let maxEntries: Int
    private var entries: [ProjectImageThumbnailCacheKey: Data] = [:]
    private var accessOrder: [ProjectImageThumbnailCacheKey] = []

    init(maxEntries: Int = 128) {
        self.maxEntries = max(1, maxEntries)
    }

    func peek(_ key: ProjectImageThumbnailCacheKey) -> Data? {
        entries[key]
    }

    mutating func get(_ key: ProjectImageThumbnailCacheKey) -> Data? {
        guard let value = entries[key] else {
            return nil
        }
        touch(key)
        return value
    }

    mutating func set(_ value: Data, for key: ProjectImageThumbnailCacheKey) {
        entries[key] = value
        touch(key)
        while accessOrder.count > maxEntries {
            let evicted = accessOrder.removeFirst()
            entries.removeValue(forKey: evicted)
        }
    }

    private mutating func touch(_ key: ProjectImageThumbnailCacheKey) {
        if let idx = accessOrder.firstIndex(of: key) {
            accessOrder.remove(at: idx)
        }
        accessOrder.append(key)
    }
}

// MARK: - KotoStore Composer Mentions, Skills & Thumbnails

extension KotoStore {
    internal static let localComposerMachineCacheKey = "__local__"
    internal static let maxLocalProjectImageBytes = 10 * 1024 * 1024

    internal func isTargetingLocalMachine(_ machineId: String?) -> Bool {
        let normalizedTarget = machineId?.trimmingCharacters(in: .whitespacesAndNewlines)
        let effectiveTarget = (normalizedTarget?.isEmpty == false) ? normalizedTarget : nil
        let resolvedLocalId = effectiveLocalMachineId ?? Self.discoverMachineId(from: localDiscoveryReader)
        return effectiveTarget == nil || (resolvedLocalId != nil && effectiveTarget == resolvedLocalId)
    }

    internal func composerMachineCacheKey(for machineId: String?) -> String {
        if isTargetingLocalMachine(machineId) {
            return Self.localComposerMachineCacheKey
        }
        return machineId?.trimmingCharacters(in: .whitespacesAndNewlines) ?? Self.localComposerMachineCacheKey
    }

    internal static func normalizeComposerCwd(_ cwd: String) -> String {
        var trimmed = cwd.trimmingCharacters(in: .whitespacesAndNewlines)
        while trimmed.count > 1 && trimmed.hasSuffix("/") {
            trimmed.removeLast()
        }
        return trimmed
    }

    // MARK: - Per-Harness Skill Catalog

    func invalidateRemoteSkills(machineID: String? = nil, clear: Bool) {
        func matches(_ key: HarnessSkillCacheKey) -> Bool {
            key.machineKey != Self.localComposerMachineCacheKey && (machineID == nil || machineID == key.machineKey)
        }
        skillRequests = skillRequests.filter { !matches($0.key) }
        for (key, entry) in harnessSkillsCache where matches(key) {
            harnessSkillsCache[key] = clear ? nil : CachedHarnessSkillsEntry(skills: entry.skills, fetchedAt: entry.fetchedAt, needsRefresh: true)
        }
    }

    /// Synchronously returns cached skills for `(machineId, harnessId, cwd)` so UI parsers can
    /// validate `$skill-name` mentions without awaiting an RPC round-trip.
    public func cachedHarnessSkills(
        machineId: String?,
        harnessId: KotoHarnessId,
        cwd: String
    ) -> [KotoHarnessSkillEntry] {
        harnessSkillCatalog(machineId: machineId, harnessId: harnessId, cwd: cwd) ?? []
    }

    /// nil until the first successful response, including when discovery failed.
    public func harnessSkillCatalog(
        machineId: String?,
        harnessId: KotoHarnessId,
        cwd: String
    ) -> [KotoHarnessSkillEntry]? {
        let normalizedCwd = Self.normalizeComposerCwd(cwd)
        guard !normalizedCwd.isEmpty else { return nil }
        let key = HarnessSkillCacheKey(
            machineKey: composerMachineCacheKey(for: machineId),
            harnessId: harnessId,
            cwd: normalizedCwd
        )
        return harnessSkillsCache[key]?.skills
    }

    /// Fetches discovered skills for `(machineId, harnessId, cwd)` via local loopback or remote Hub proxy.
    ///
    /// Uses a short in-memory TTL cache (30s by default) unless `forceRefresh` is `true`, and
    /// degrades gracefully to cached skills (or `[]`) on offline/RPC error without throwing.
    public func fetchHarnessSkills(
        machineId: String?,
        harnessId: KotoHarnessId,
        cwd: String,
        forceRefresh: Bool = false
    ) async -> [KotoHarnessSkillEntry] {
        let normalizedCwd = Self.normalizeComposerCwd(cwd)
        guard !normalizedCwd.isEmpty else { return [] }

        // Resolve local identity before constructing the key used by synchronous readers.
        await syncLocalMachineIdFromDualRouter()
        let key = HarnessSkillCacheKey(
            machineKey: composerMachineCacheKey(for: machineId),
            harnessId: harnessId,
            cwd: normalizedCwd
        )

        if !forceRefresh,
           let cached = harnessSkillsCache[key], !cached.needsRefresh,
           Date().timeIntervalSince(cached.fetchedAt) < harnessSkillsCacheTTL {
            return cached.skills
        }

        let request = UUID()
        skillRequests[key] = request
        defer {
            if skillRequests[key] == request { skillRequests[key] = nil }
        }
        do {
            let result: KotoHarnessSkillsListResult = try await sendRoutedMachineRequest(
                targetMachineId: machineId,
                method: "harness.skills.list",
                params: KotoHarnessSkillsListParams(
                    harnessId: harnessId,
                    cwd: normalizedCwd,
                    forceRefresh: forceRefresh || harnessSkillsCache[key]?.needsRefresh == true
                )
            )
            guard skillRequests[key] == request, result.harnessId == harnessId,
                  Self.normalizeComposerCwd(result.cwd) == normalizedCwd else {
                return harnessSkillsCache[key]?.skills ?? []
            }
            harnessSkillsCache[key] = CachedHarnessSkillsEntry(
                skills: result.skills,
                fetchedAt: Date()
            )
            return result.skills
        } catch {
            return harnessSkillsCache[key]?.skills ?? []
        }
    }

    // MARK: - Workspace File Search

    /// Searches workspace files for `@` mentions via local loopback or remote Hub proxy.
    ///
    /// Degrades gracefully to `[]` on offline/RPC error without interrupting typing.
    public func searchProjectFiles(
        machineId: String?,
        cwd: String,
        query: String,
        limit: Int = 50
    ) async -> [KotoProjectFileSearchEntry] {
        let normalizedCwd = Self.normalizeComposerCwd(cwd)
        guard !normalizedCwd.isEmpty else { return [] }

        let clampedLimit = max(1, min(limit, 200))
        do {
            let result: KotoProjectFilesSearchResult = try await sendRoutedMachineRequest(
                targetMachineId: machineId,
                method: "project.files.search",
                params: KotoProjectFilesSearchParams(
                    cwd: normalizedCwd,
                    query: query,
                    limit: clampedLimit
                )
            )
            guard result.query == query, Self.normalizeComposerCwd(result.cwd) == normalizedCwd else { return [] }
            return result.files
        } catch {
            return []
        }
    }

    // MARK: - Workspace Image Thumbnails

    /// Synchronously returns a cached workspace image thumbnail if already loaded.
    public func cachedProjectImageThumbnail(
        machineId: String?,
        cwd: String,
        relativePath: String
    ) -> Data? {
        let normalizedCwd = Self.normalizeComposerCwd(cwd)
        let normalizedPath = relativePath.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !normalizedCwd.isEmpty, !normalizedPath.isEmpty else { return nil }

        let key = ProjectImageThumbnailCacheKey(
            machineKey: composerMachineCacheKey(for: machineId),
            cwd: normalizedCwd,
            relativePath: normalizedPath
        )
        return projectImageThumbnailCache.peek(key)
    }

    /// Loads a workspace image thumbnail for inline chip rendering.
    ///
    /// - Local Machine fast path: reads the file directly from `cwd/relativePath` after verifying
    ///   symlink-resolved root containment and a 10 MB upper size bound, avoiding an RPC round-trip.
    /// - Remote Machine path: routes `project.image.thumbnail` via `sendRoutedMachineRequest`,
    ///   base64-decodes the payload, and stores it in a bounded in-memory LRU cache.
    /// - Graceful degradation: returns `nil` on any validation, I/O, decode, or RPC failure.
    public func loadProjectImageThumbnail(
        machineId: String?,
        cwd: String,
        relativePath: String,
        maxDimension: Int = 64
    ) async -> Data? {
        let normalizedCwd = Self.normalizeComposerCwd(cwd)
        let normalizedPath = relativePath.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !normalizedCwd.isEmpty, !normalizedPath.isEmpty else { return nil }

        let key = ProjectImageThumbnailCacheKey(
            machineKey: composerMachineCacheKey(for: machineId),
            cwd: normalizedCwd,
            relativePath: normalizedPath
        )

        if let cached = projectImageThumbnailCache.get(key) {
            return cached
        }

        if isTargetingLocalMachine(machineId) {
            guard let data = Self.readLocalProjectImageFile(
                cwd: normalizedCwd,
                relativePath: normalizedPath,
                maxBytes: Self.maxLocalProjectImageBytes
            ) else {
                return nil
            }
            projectImageThumbnailCache.set(data, for: key)
            return data
        }

        let clampedDimension = max(16, min(maxDimension, 256))
        do {
            let result: KotoProjectImageThumbnailResult = try await sendRoutedMachineRequest(
                targetMachineId: machineId,
                method: "project.image.thumbnail",
                params: KotoProjectImageThumbnailParams(
                    cwd: normalizedCwd,
                    relativePath: normalizedPath,
                    maxDimension: clampedDimension
                )
            )
            guard !result.base64Data.isEmpty,
                  let decoded = Data(base64Encoded: result.base64Data, options: .ignoreUnknownCharacters),
                  !decoded.isEmpty else {
                return nil
            }
            projectImageThumbnailCache.set(decoded, for: key)
            return decoded
        } catch {
            return nil
        }
    }

    internal nonisolated static func readLocalProjectImageFile(
        cwd: String,
        relativePath: String,
        maxBytes: Int
    ) -> Data? {
        guard !relativePath.hasPrefix("/"),
              !relativePath.contains("\0") else {
            return nil
        }

        let rootURL = URL(fileURLWithPath: cwd, isDirectory: true)
            .standardizedFileURL
            .resolvingSymlinksInPath()
        let candidateURL = rootURL
            .appendingPathComponent(relativePath)
            .standardizedFileURL
            .resolvingSymlinksInPath()

        let rootPrefix = rootURL.path.hasSuffix("/") ? rootURL.path : rootURL.path + "/"
        guard candidateURL.path.hasPrefix(rootPrefix),
              candidateURL.path != rootURL.path else {
            return nil
        }

        var isDirectory: ObjCBool = false
        guard FileManager.default.fileExists(atPath: candidateURL.path, isDirectory: &isDirectory),
              !isDirectory.boolValue else {
            return nil
        }

        guard let attributes = try? FileManager.default.attributesOfItem(atPath: candidateURL.path),
              let fileSize = attributes[.size] as? NSNumber,
              fileSize.intValue > 0,
              fileSize.intValue <= maxBytes else {
            return nil
        }

        guard let data = try? Data(contentsOf: candidateURL),
              !data.isEmpty,
              data.count <= maxBytes else {
            return nil
        }
        return data
    }
}
