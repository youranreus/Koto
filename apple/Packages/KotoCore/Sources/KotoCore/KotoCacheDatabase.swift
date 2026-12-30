import Foundation
import GRDB
import KotoProtocol

/// GRDB-backed read-only cache for cold-start hydration and offline browsing.
///
/// Persists:
/// - Sync cursor metadata (`epochId`, `lastMachineSeq`, `KotoMachineState`)
/// - Normalized `Project` and `CodingSession` directory entities
/// - Per-session detail snapshots (`lastSessionSeq`, `isStale`, transcript/events, pending `RuntimeRequest`s)
/// - Composer drafts (preserved across disconnects and restarts)
public final class KotoCacheDatabase: Sendable {
    private let dbQueue: DatabaseQueue
    private let waitingDirectory: URL

    public init(path: String) throws {
        let url = URL(fileURLWithPath: path)
        waitingDirectory = url.appendingPathExtension("pending")
        let parentDir = url.deletingLastPathComponent()
        try FileManager.default.createDirectory(at: parentDir, withIntermediateDirectories: true)

        var config = Configuration()
        config.prepareDatabase { db in
            try db.execute(sql: "PRAGMA journal_mode = WAL")
            try db.execute(sql: "PRAGMA synchronous = NORMAL")
        }
        self.dbQueue = try DatabaseQueue(path: path, configuration: config)
        try migrate()
    }

    public init(inMemory: Bool = true) throws {
        precondition(inMemory, "Use init(path:) for on-disk databases")
        waitingDirectory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        self.dbQueue = try DatabaseQueue()
        try migrate()
    }

    private func migrate() throws {
        var migrator = DatabaseMigrator()

        migrator.registerMigration("v1_initial_cache") { db in
            try db.create(table: "sync_metadata") { t in
                t.primaryKey("id", .text)
                t.column("machineId", .text)
                t.column("epochId", .text)
                t.column("lastMachineSeq", .integer).notNull().defaults(to: 0)
                t.column("machineJson", .blob)
                t.column("updatedAt", .text).notNull()
            }

            try db.create(table: "cached_projects") { t in
                t.primaryKey("projectId", .text)
                t.column("machineId", .text).notNull()
                t.column("payloadJson", .blob).notNull()
                t.column("updatedAt", .text).notNull()
            }

            try db.create(table: "cached_sessions") { t in
                t.primaryKey("sessionId", .text)
                t.column("projectId", .text).notNull()
                t.column("machineId", .text).notNull()
                t.column("payloadJson", .blob).notNull()
                t.column("lastActivityAt", .text).notNull()
                t.column("updatedAt", .text).notNull()
            }

            try db.create(table: "cached_session_details") { t in
                t.primaryKey("sessionId", .text)
                t.column("epochId", .text)
                t.column("lastSessionSeq", .integer).notNull().defaults(to: 0)
                t.column("isStale", .boolean).notNull().defaults(to: false)
                t.column("detailJson", .blob).notNull()
                t.column("updatedAt", .text).notNull()
            }

            try db.create(table: "composer_drafts") { t in
                t.primaryKey("sessionId", .text)
                t.column("text", .text).notNull()
                t.column("updatedAt", .text).notNull()
            }
        }

        migrator.registerMigration("v2_cached_worktrees") { db in
            try db.create(table: "cached_worktrees") { t in
                t.primaryKey("worktreeId", .text)
                t.column("projectId", .text).notNull()
                t.column("machineId", .text).notNull()
                t.column("payloadJson", .blob).notNull()
                t.column("updatedAt", .text).notNull()
            }
        }

        migrator.registerMigration("v3_cached_harness_catalog") { db in
            try db.create(table: "cached_harness_catalog") { t in
                t.primaryKey("id", .text)
                t.column("payloadJson", .blob).notNull()
                t.column("updatedAt", .text).notNull()
            }
        }

        migrator.registerMigration("v4_multi_machine_hub_mind_kanban") { db in
            try db.alter(table: "cached_session_details") { t in
                t.add(column: "machineId", .text)
            }
            try db.execute(
                sql: """
                UPDATE cached_session_details
                SET machineId = (
                    SELECT machineId FROM cached_sessions
                    WHERE cached_sessions.sessionId = cached_session_details.sessionId
                )
                WHERE machineId IS NULL
                """
            )

            try db.create(table: "hub_sync_metadata") { t in
                t.primaryKey("id", .text)
                t.column("hubId", .text)
                t.column("epochId", .text)
                t.column("lastHubSeq", .integer).notNull().defaults(to: 0)
                t.column("hubJson", .blob)
                t.column("updatedAt", .text).notNull()
            }

            try db.create(table: "cached_machines") { t in
                t.primaryKey("machineId", .text)
                t.column("isLocal", .boolean).notNull().defaults(to: false)
                t.column("payloadJson", .blob).notNull()
                t.column("updatedAt", .text).notNull()
            }

            try db.create(table: "cached_machine_harness_catalogs") { t in
                t.primaryKey("machineId", .text)
                t.column("payloadJson", .blob).notNull()
                t.column("updatedAt", .text).notNull()
            }

            try db.create(table: "cached_mind_sessions") { t in
                t.primaryKey("sessionId", .text)
                t.column("payloadJson", .blob).notNull()
                t.column("updatedAt", .text).notNull()
            }

            try db.create(table: "cached_mind_session_details") { t in
                t.primaryKey("sessionId", .text)
                t.column("isStale", .boolean).notNull().defaults(to: false)
                t.column("detailJson", .blob).notNull()
                t.column("updatedAt", .text).notNull()
            }

            try db.create(table: "cached_kanban_board") { t in
                t.primaryKey("id", .text)
                t.column("boardJson", .blob).notNull()
                t.column("updatedAt", .text).notNull()
            }
        }

        migrator.registerMigration("v5_dispatch_proposals") { db in
            try db.create(table: "cached_dispatch_proposals") { t in
                t.primaryKey("proposalId", .text)
                t.column("sourceMindSessionId", .text).notNull()
                t.column("targetMachineId", .text).notNull()
                t.column("status", .text).notNull()
                t.column("payloadJson", .blob).notNull()
                t.column("createdAt", .text).notNull()
                t.column("updatedAt", .text).notNull()
            }
        }

        migrator.registerMigration("v6_ordered_timeline") { db in
            try db.execute(sql: """
                DELETE FROM cached_session_details;
                DELETE FROM cached_sessions;
                DELETE FROM cached_mind_session_details;
                DELETE FROM sync_metadata;
                DELETE FROM hub_sync_metadata;
                """)
        }
        migrator.registerMigration("v7_mobile_pairing") { db in
            try db.execute(sql: "CREATE TABLE mobile_pairing (id INTEGER PRIMARY KEY, owner BLOB NOT NULL, binding BLOB, outbox BLOB)")
        }
        try migrator.migrate(dbQueue)
    }

    func selectPairing(_ credential: HubCredential) throws {
        let owner = try JSONEncoder().encode([credential.hubUrl, credential.hubId, credential.deviceId, credential.enrolledAt])
        let (previous, hub) = try dbQueue.read { db in
            (try Data.fetchOne(db, sql: "SELECT owner FROM mobile_pairing"),
             try String.fetchOne(db, sql: "SELECT hubId FROM hub_sync_metadata"))
        }
        if previous == owner { return }
        if previous != nil || (hub != nil && hub != credential.hubId) {
            try clearHubCachedState(preservingLocalMachineId: nil)
        }
        try dbQueue.write { db in
            _ = try db.execute(sql: "INSERT OR REPLACE INTO mobile_pairing(id, owner) VALUES(1, ?)", arguments: [owner])
        }
    }

    func waitingFileURL(_ file: WaitingFile) -> URL {
        waitingDirectory.appendingPathComponent(file.id.uuidString)
    }

    // Copy before committing the manifest. Never store a caller-supplied path.
    func stageWaitingFiles(_ files: [(WaitingFile, URL)]) throws {
        guard !files.isEmpty else { return }
        let manager = FileManager.default
        try manager.createDirectory(at: waitingDirectory, withIntermediateDirectories: true,
                                    attributes: [.posixPermissions: 0o700])
        var directory = waitingDirectory
        var options = URLResourceValues()
        options.isExcludedFromBackup = true
        try directory.setResourceValues(options)
        for (file, source) in files {
            let destination = waitingFileURL(file)
            try manager.copyItem(at: source, to: destination)
            #if os(iOS)
            try manager.setAttributes([.protectionKey: FileProtectionType.complete], ofItemAtPath: destination.path)
            #endif
        }
    }

    func pruneWaitingFiles(keeping messages: [WaitingText]) {
        let manager = FileManager.default
        let keep = Set(messages.flatMap { $0.files ?? [] }.map { $0.id.uuidString })
        let files = try? manager.contentsOfDirectory(at: waitingDirectory, includingPropertiesForKeys: nil)
        for file in files ?? [] where !keep.contains(file.lastPathComponent) {
            try? manager.removeItem(at: file)
        }
    }

    func saveOutbox(_ messages: [WaitingText], clearing draft: String? = nil) throws {
        let data = try JSONEncoder().encode(messages)
        try dbQueue.write { db in
            try db.execute(sql: "UPDATE mobile_pairing SET outbox = ?", arguments: [data])
            guard db.changesCount == 1 else { throw KotoCoreError.readOnlyDisconnected }
            if let draft {
                try db.execute(sql: "DELETE FROM composer_drafts WHERE sessionId = ?", arguments: [draft])
            }
        }
        pruneWaitingFiles(keeping: messages)
    }

    func cachedOutbox() throws -> [WaitingText] {
        try dbQueue.read { db in
            try Data.fetchOne(db, sql: "SELECT outbox FROM mobile_pairing").map {
                try JSONDecoder().decode([WaitingText].self, from: $0)
            } ?? []
        }
    }

    func saveBinding(_ value: KotoMindBindingStatus?) throws {
        let data = try value.map { try JSONEncoder().encode($0) }
        try dbQueue.write { db in
            try db.execute(sql: "UPDATE mobile_pairing SET binding = ?", arguments: [data])
        }
    }

    func cachedBinding() throws -> KotoMindBindingStatus? {
        try dbQueue.read { db in
            try Data.fetchOne(db, sql: "SELECT binding FROM mobile_pairing").map {
                try JSONDecoder().decode(KotoMindBindingStatus.self, from: $0)
            }
        }
    }

    // MARK: - Cold-Start Hydration

    public func loadHydrationState() throws -> CachedHydrationState {
        try dbQueue.read { db in
            let decoder = JSONDecoder()

            var epochId: String?
            var lastMachineSeq = 0
            var machine: KotoMachineState?

            if let metaRow = try Row.fetchOne(db, sql: "SELECT epochId, lastMachineSeq, machineJson FROM sync_metadata WHERE id = 'local'") {
                epochId = metaRow["epochId"]
                lastMachineSeq = metaRow["lastMachineSeq"]
                if let machineData: Data = metaRow["machineJson"] {
                    machine = try? decoder.decode(KotoMachineState.self, from: machineData)
                }
            }

            let projectRows = try Row.fetchAll(db, sql: "SELECT payloadJson FROM cached_projects ORDER BY updatedAt DESC")
            let projects: [KotoProject] = projectRows.compactMap { row in
                guard let data: Data = row["payloadJson"] else { return nil }
                return try? decoder.decode(KotoProject.self, from: data)
            }

            let sessionRows = try Row.fetchAll(db, sql: "SELECT payloadJson FROM cached_sessions ORDER BY lastActivityAt DESC")
            let sessions: [KotoCodingSession] = sessionRows.compactMap { row in
                guard let data: Data = row["payloadJson"] else { return nil }
                return try? decoder.decode(KotoCodingSession.self, from: data)
            }

            let worktreeRows = try Row.fetchAll(db, sql: "SELECT payloadJson FROM cached_worktrees ORDER BY updatedAt DESC")
            let worktrees: [KotoManagedWorktree] = worktreeRows.compactMap { row in
                guard let data: Data = row["payloadJson"] else { return nil }
                return try? decoder.decode(KotoManagedWorktree.self, from: data)
            }

            var harnessCatalog: KotoHarnessCatalogSnapshot?
            if let catalogRow = try Row.fetchOne(db, sql: "SELECT payloadJson FROM cached_harness_catalog WHERE id = 'local'"),
               let data: Data = catalogRow["payloadJson"] {
                harnessCatalog = try? decoder.decode(KotoHarnessCatalogSnapshot.self, from: data)
            }

            let detailRows = try Row.fetchAll(db, sql: "SELECT sessionId, isStale, detailJson FROM cached_session_details")
            var sessionDetails: [String: SessionDetailState] = [:]
            for row in detailRows {
                guard let sessionId: String = row["sessionId"],
                      let data: Data = row["detailJson"],
                      var detail = try? decoder.decode(SessionDetailState.self, from: data) else {
                    continue
                }
                let isStale: Bool = row["isStale"]
                detail.isStale = isStale
                detail.isSubscribed = false
                detail.activeDraft = nil
                if isStale {
                    detail.pendingRuntimeRequests = []
                }
                sessionDetails[sessionId] = detail
            }

            let draftRows = try Row.fetchAll(db, sql: "SELECT sessionId, text FROM composer_drafts")
            var composerDrafts: [String: String] = [:]
            for row in draftRows {
                if let sessionId: String = row["sessionId"], let text: String = row["text"] {
                    composerDrafts[sessionId] = text
                }
            }

            // Hub metadata
            var hubEpochId: String?
            var lastHubSeq = 0
            var hubState: KotoHubState?
            if let hubRow = try Row.fetchOne(db, sql: "SELECT epochId, lastHubSeq, hubJson FROM hub_sync_metadata WHERE id = 'hub'") {
                hubEpochId = hubRow["epochId"]
                lastHubSeq = hubRow["lastHubSeq"]
                if let hubData: Data = hubRow["hubJson"] {
                    hubState = try? decoder.decode(KotoHubState.self, from: hubData)
                }
            }

            // Cached machines (local + remote)
            let machineRows = try Row.fetchAll(db, sql: "SELECT payloadJson FROM cached_machines ORDER BY isLocal DESC, updatedAt DESC")
            var machines: [KotoMachineState] = machineRows.compactMap { row in
                guard let data: Data = row["payloadJson"] else { return nil }
                return try? decoder.decode(KotoMachineState.self, from: data)
            }
            if let localMachine = machine, !machines.contains(where: { $0.machineId == localMachine.machineId }) {
                machines.insert(localMachine, at: 0)
            }

            // Per-machine harness catalogs
            let catalogRows = try Row.fetchAll(db, sql: "SELECT machineId, payloadJson FROM cached_machine_harness_catalogs")
            var harnessCatalogsByMachineId: [String: KotoHarnessCatalogSnapshot] = [:]
            for row in catalogRows {
                if let machineId: String = row["machineId"],
                   let data: Data = row["payloadJson"],
                   let cat = try? decoder.decode(KotoHarnessCatalogSnapshot.self, from: data) {
                    harnessCatalogsByMachineId[machineId] = cat
                }
            }
            if let localMachineId = machine?.machineId, let harnessCatalog, harnessCatalogsByMachineId[localMachineId] == nil {
                harnessCatalogsByMachineId[localMachineId] = harnessCatalog
            }

            // Mind sessions & details & settings
            let mindSessionRows = try Row.fetchAll(db, sql: "SELECT payloadJson FROM cached_mind_sessions ORDER BY updatedAt DESC")
            let mindSessions: [KotoMindSession] = mindSessionRows.compactMap { row in
                guard let data: Data = row["payloadJson"] else { return nil }
                return try? decoder.decode(KotoMindSession.self, from: data)
            }

            let mindDetailRows = try Row.fetchAll(db, sql: "SELECT sessionId, isStale, detailJson FROM cached_mind_session_details")
            var mindSessionDetails: [String: MindSessionDetailState] = [:]
            for row in mindDetailRows {
                guard let sessionId: String = row["sessionId"],
                      let data: Data = row["detailJson"],
                      var detail = try? decoder.decode(MindSessionDetailState.self, from: data) else {
                    continue
                }
                let isStale: Bool = row["isStale"]
                detail.isStale = isStale
                detail.isSubscribed = false
                detail.activeDraft = nil
                mindSessionDetails[sessionId] = detail
            }

            // Kanban board snapshot
            var kanbanBoard: KotoKanbanBoardSnapshot?
            if let boardRow = try Row.fetchOne(db, sql: "SELECT boardJson FROM cached_kanban_board WHERE id = 'primary'"),
               let data: Data = boardRow["boardJson"] {
                kanbanBoard = try? decoder.decode(KotoKanbanBoardSnapshot.self, from: data)
            }

            // Hub-owned cross-machine Dispatch Proposals
            let proposalRows = try Row.fetchAll(db, sql: "SELECT payloadJson FROM cached_dispatch_proposals ORDER BY createdAt DESC")
            let dispatchProposals: [KotoDispatchProposal] = proposalRows.compactMap { row in
                guard let data: Data = row["payloadJson"] else { return nil }
                return try? decoder.decode(KotoDispatchProposal.self, from: data)
            }

            return CachedHydrationState(
                epochId: epochId,
                lastMachineSeq: lastMachineSeq,
                machine: machine,
                projects: projects,
                sessions: sessions,
                worktrees: worktrees,
                harnessCatalog: harnessCatalog,
                sessionDetails: sessionDetails,
                composerDrafts: composerDrafts,
                hubEpochId: hubEpochId,
                lastHubSeq: lastHubSeq,
                hubState: hubState,
                machines: machines,
                harnessCatalogsByMachineId: harnessCatalogsByMachineId,
                mindSessions: mindSessions,
                mindSessionDetails: mindSessionDetails,
                kanbanBoard: kanbanBoard,
                dispatchProposals: dispatchProposals
            )
        }
    }

    // MARK: - Write Operations (Mirroring Authoritative Machine & Hub State)

    public func saveDirectoryState(
        epochId: String?,
        lastMachineSeq: Int,
        machine: KotoMachineState?,
        projects: [KotoProject],
        sessions: [KotoCodingSession],
        worktrees: [KotoManagedWorktree] = [],
        harnessCatalog: KotoHarnessCatalogSnapshot? = nil,
        replaceAll: Bool
    ) throws {
        let encoder = JSONEncoder()
        let now = ISO8601DateFormatter().string(from: Date())
        let machineData = try machine.map { try encoder.encode($0) }
        let encodedProjects = try projects.map { ($0, try encoder.encode($0)) }
        let encodedSessions = try sessions.map { ($0, try encoder.encode($0)) }
        let encodedWorktrees = try worktrees.map { ($0, try encoder.encode($0)) }
        let encodedCatalog = try harnessCatalog.map { try encoder.encode($0) }

        try dbQueue.write { db in
            try Self.upsertSyncMetadata(
                in: db,
                epochId: epochId,
                lastMachineSeq: lastMachineSeq,
                machine: machine,
                machineData: machineData,
                updatedAt: now
            )

            if let machine, let machineData {
                try Self.upsertMachine(machine, isLocal: true, payloadData: machineData, updatedAt: now, in: db)
            }

            if replaceAll {
                if let localMachineId = machine?.machineId {
                    // Scope replacement strictly to local Machine so cached remote Machines are preserved!
                    try db.execute(sql: "DELETE FROM cached_projects WHERE machineId = ?", arguments: [localMachineId])
                    try db.execute(sql: "DELETE FROM cached_sessions WHERE machineId = ?", arguments: [localMachineId])
                    try db.execute(sql: "DELETE FROM cached_worktrees WHERE machineId = ?", arguments: [localMachineId])
                } else {
                    try db.execute(sql: "DELETE FROM cached_projects")
                    try db.execute(sql: "DELETE FROM cached_sessions")
                    try db.execute(sql: "DELETE FROM cached_worktrees")
                }
            }

            for (project, data) in encodedProjects {
                try Self.upsertProject(project, payloadData: data, in: db)
            }

            for (session, data) in encodedSessions {
                try Self.upsertSession(session, payloadData: data, in: db)
            }

            for (worktree, data) in encodedWorktrees {
                try Self.upsertWorktree(worktree, payloadData: data, in: db)
            }

            if let encodedCatalog {
                try Self.upsertHarnessCatalog(payloadData: encodedCatalog, updatedAt: harnessCatalog?.updatedAt ?? now, in: db)
                if let localMachineId = machine?.machineId {
                    try Self.upsertMachineHarnessCatalog(
                        machineId: localMachineId,
                        payloadData: encodedCatalog,
                        updatedAt: harnessCatalog?.updatedAt ?? now,
                        in: db
                    )
                }
            }
        }
    }

    public func saveHubDirectoryState(
        hubEpochId: String?,
        lastHubSeq: Int,
        hubState: KotoHubState?,
        machines: [KotoMachineState],
        projects: [KotoProject],
        sessions: [KotoCodingSession],
        excludingLocalMachineId localMachineId: String?,
        replaceRemote: Bool
    ) throws {
        let encoder = JSONEncoder()
        let now = ISO8601DateFormatter().string(from: Date())
        let hubData = try hubState.map { try encoder.encode($0) }
        let remoteMachines = machines.filter { $0.machineId != localMachineId }
        let remoteProjects = projects.filter { $0.machineId != localMachineId }
        let remoteSessions = sessions.filter { $0.machineId != localMachineId }

        let encodedMachines = try remoteMachines.map { ($0, try encoder.encode($0)) }
        let encodedProjects = try remoteProjects.map { ($0, try encoder.encode($0)) }
        let encodedSessions = try remoteSessions.map { ($0, try encoder.encode($0)) }

        try dbQueue.write { db in
            try Self.upsertHubSyncMetadata(
                in: db,
                hubEpochId: hubEpochId,
                lastHubSeq: lastHubSeq,
                hubState: hubState,
                hubData: hubData,
                updatedAt: now
            )

            if replaceRemote {
                if let localMachineId {
                    try db.execute(sql: "DELETE FROM cached_machines WHERE machineId != ?", arguments: [localMachineId])
                    try db.execute(sql: "DELETE FROM cached_projects WHERE machineId != ?", arguments: [localMachineId])
                    try db.execute(sql: "DELETE FROM cached_sessions WHERE machineId != ?", arguments: [localMachineId])
                } else {
                    try db.execute(sql: "DELETE FROM cached_machines WHERE isLocal = 0")
                    try db.execute(sql: "DELETE FROM cached_projects")
                    try db.execute(sql: "DELETE FROM cached_sessions")
                }
            }

            for (remoteMachine, data) in encodedMachines {
                try Self.upsertMachine(remoteMachine, isLocal: false, payloadData: data, updatedAt: now, in: db)
            }
            for (project, data) in encodedProjects {
                try Self.upsertProject(project, payloadData: data, in: db)
            }
            for (session, data) in encodedSessions {
                try Self.upsertSession(session, payloadData: data, in: db)
            }
        }
    }

    public func updateHubSyncMetadata(
        hubEpochId: String?,
        lastHubSeq: Int,
        hubState: KotoHubState?
    ) throws {
        let encoder = JSONEncoder()
        let now = ISO8601DateFormatter().string(from: Date())
        let hubData = try hubState.map { try encoder.encode($0) }
        try dbQueue.write { db in
            try Self.upsertHubSyncMetadata(
                in: db,
                hubEpochId: hubEpochId,
                lastHubSeq: lastHubSeq,
                hubState: hubState,
                hubData: hubData,
                updatedAt: now
            )
        }
    }

    public func upsertMachine(_ machine: KotoMachineState, isLocal: Bool) throws {
        let data = try JSONEncoder().encode(machine)
        let now = ISO8601DateFormatter().string(from: Date())
        try dbQueue.write { db in
            try Self.upsertMachine(machine, isLocal: isLocal, payloadData: data, updatedAt: now, in: db)
        }
    }

    public func saveHarnessCatalog(_ catalog: KotoHarnessCatalogSnapshot) throws {
        let data = try JSONEncoder().encode(catalog)
        try dbQueue.write { db in
            try Self.upsertHarnessCatalog(payloadData: data, updatedAt: catalog.updatedAt, in: db)
        }
    }

    public func saveHarnessCatalog(
        _ catalog: KotoHarnessCatalogSnapshot,
        forMachineId machineId: String,
        isLocal: Bool
    ) throws {
        let data = try JSONEncoder().encode(catalog)
        try dbQueue.write { db in
            try Self.upsertMachineHarnessCatalog(
                machineId: machineId,
                payloadData: data,
                updatedAt: catalog.updatedAt,
                in: db
            )
            if isLocal {
                try Self.upsertHarnessCatalog(payloadData: data, updatedAt: catalog.updatedAt, in: db)
            }
        }
    }

    public func updateSyncMetadata(
        epochId: String?,
        lastMachineSeq: Int,
        machine: KotoMachineState?
    ) throws {
        let encoder = JSONEncoder()
        let now = ISO8601DateFormatter().string(from: Date())
        let machineData = try machine.map { try encoder.encode($0) }

        try dbQueue.write { db in
            try Self.upsertSyncMetadata(
                in: db,
                epochId: epochId,
                lastMachineSeq: lastMachineSeq,
                machine: machine,
                machineData: machineData,
                updatedAt: now
            )
            if let machine, let machineData {
                try Self.upsertMachine(machine, isLocal: true, payloadData: machineData, updatedAt: now, in: db)
            }
        }
    }

    public func upsertProject(_ project: KotoProject) throws {
        let data = try JSONEncoder().encode(project)
        try dbQueue.write { db in
            try Self.upsertProject(project, payloadData: data, in: db)
        }
    }

    public func deleteProject(projectId: String) throws {
        try dbQueue.write { db in
            try db.execute(sql: "DELETE FROM cached_projects WHERE projectId = ?", arguments: [projectId])
        }
    }

    public func upsertSession(_ session: KotoCodingSession) throws {
        let data = try JSONEncoder().encode(session)
        try dbQueue.write { db in
            try Self.upsertSession(session, payloadData: data, in: db)
        }
    }

    public func deleteSession(sessionId: String) throws {
        try dbQueue.write { db in
            try db.execute(sql: "DELETE FROM cached_sessions WHERE sessionId = ?", arguments: [sessionId])
            try db.execute(sql: "DELETE FROM cached_session_details WHERE sessionId = ?", arguments: [sessionId])
            try db.execute(sql: "DELETE FROM composer_drafts WHERE sessionId = ?", arguments: [sessionId])
        }
    }

    public func upsertWorktree(_ worktree: KotoManagedWorktree) throws {
        let data = try JSONEncoder().encode(worktree)
        try dbQueue.write { db in
            try Self.upsertWorktree(worktree, payloadData: data, in: db)
        }
    }

    public func deleteWorktree(worktreeId: String) throws {
        try dbQueue.write { db in
            try db.execute(sql: "DELETE FROM cached_worktrees WHERE worktreeId = ?", arguments: [worktreeId])
        }
    }

    public func saveSessionDetail(_ detail: SessionDetailState, machineId: String? = nil) throws {
        var persistable = detail
        persistable.isSubscribed = false
        persistable.activeDraft = nil
        // Strip transient pending-only bubbles from persisted cache; only confirmed/authoritative transcript stays.
        persistable.transcript = detail.transcript.filter { entry in
            if case .userMessage(_, _, _, let state, _) = entry.kind {
                if case .confirmed = state { return true }
                return false
            }
            return true
        }
        let data = try JSONEncoder().encode(persistable)
        let now = ISO8601DateFormatter().string(from: Date())

        try dbQueue.write { db in
            try db.execute(
                sql: """
                INSERT INTO cached_session_details (sessionId, epochId, lastSessionSeq, isStale, detailJson, updatedAt, machineId)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(sessionId) DO UPDATE SET
                    epochId = excluded.epochId,
                    lastSessionSeq = excluded.lastSessionSeq,
                    isStale = excluded.isStale,
                    detailJson = excluded.detailJson,
                    updatedAt = excluded.updatedAt,
                    machineId = COALESCE(excluded.machineId, cached_session_details.machineId)
                """,
                arguments: [
                    detail.sessionId,
                    detail.epochId,
                    detail.lastSessionSeq,
                    detail.isStale,
                    data,
                    now,
                    machineId,
                ]
            )
            try Self.trimMobileHistory(db)
        }
    }

    public func markAllSessionDetailsStale() throws {
        let now = ISO8601DateFormatter().string(from: Date())
        try dbQueue.write { db in
            try db.execute(
                sql: "UPDATE cached_session_details SET isStale = 1, updatedAt = ?",
                arguments: [now]
            )
        }
    }

    public func markSessionDetailsStale(forMachineId machineId: String) throws {
        let now = ISO8601DateFormatter().string(from: Date())
        try dbQueue.write { db in
            try db.execute(
                sql: """
                UPDATE cached_session_details SET isStale = 1, updatedAt = ?
                WHERE machineId = ?
                   OR (machineId IS NULL AND sessionId IN (SELECT sessionId FROM cached_sessions WHERE machineId = ?))
                """,
                arguments: [now, machineId, machineId]
            )
        }
    }

    public func markRemoteSessionDetailsStale(excludingLocalMachineId localMachineId: String?) throws {
        let now = ISO8601DateFormatter().string(from: Date())
        try dbQueue.write { db in
            if let localMachineId {
                try db.execute(
                    sql: """
                    UPDATE cached_session_details SET isStale = 1, updatedAt = ?
                    WHERE (machineId IS NOT NULL AND machineId != ?)
                       OR (machineId IS NULL AND sessionId NOT IN (SELECT sessionId FROM cached_sessions WHERE machineId = ?))
                    """,
                    arguments: [now, localMachineId, localMachineId]
                )
            } else {
                try db.execute(
                    sql: "UPDATE cached_session_details SET isStale = 1, updatedAt = ?",
                    arguments: [now]
                )
            }
        }
    }

    public func pruneSessionDetails(keeping sessionIds: Set<String>) throws {
        try dbQueue.write { db in
            if sessionIds.isEmpty {
                try db.execute(sql: "DELETE FROM cached_session_details")
            } else {
                let placeholders = Array(repeating: "?", count: sessionIds.count).joined(separator: ", ")
                try db.execute(
                    sql: "DELETE FROM cached_session_details WHERE sessionId NOT IN (\(placeholders))",
                    arguments: StatementArguments(Array(sessionIds))
                )
            }
        }
    }

    public func pruneSessionDetails(keeping sessionIds: Set<String>, forMachineId machineId: String) throws {
        try dbQueue.write { db in
            if sessionIds.isEmpty {
                try db.execute(
                    sql: """
                    DELETE FROM cached_session_details
                    WHERE machineId = ?
                       OR (machineId IS NULL AND sessionId IN (SELECT sessionId FROM cached_sessions WHERE machineId = ?))
                    """,
                    arguments: [machineId, machineId]
                )
            } else {
                let placeholders = Array(repeating: "?", count: sessionIds.count).joined(separator: ", ")
                var args: [any DatabaseValueConvertible] = [machineId, machineId]
                args.append(contentsOf: Array(sessionIds))
                try db.execute(
                    sql: """
                    DELETE FROM cached_session_details
                    WHERE (machineId = ?
                           OR (machineId IS NULL AND sessionId IN (SELECT sessionId FROM cached_sessions WHERE machineId = ?)))
                      AND sessionId NOT IN (\(placeholders))
                    """,
                    arguments: StatementArguments(args)
                )
            }
        }
    }

    public func pruneRemoteSessionDetails(
        keeping remoteSessionIds: Set<String>,
        excludingLocalMachineId localMachineId: String?
    ) throws {
        try dbQueue.write { db in
            guard let localMachineId else {
                if remoteSessionIds.isEmpty {
                    try db.execute(sql: "DELETE FROM cached_session_details")
                } else {
                    let placeholders = Array(repeating: "?", count: remoteSessionIds.count).joined(separator: ", ")
                    try db.execute(
                        sql: "DELETE FROM cached_session_details WHERE sessionId NOT IN (\(placeholders))",
                        arguments: StatementArguments(Array(remoteSessionIds))
                    )
                }
                return
            }

            if remoteSessionIds.isEmpty {
                try db.execute(
                    sql: """
                    DELETE FROM cached_session_details
                    WHERE (machineId IS NOT NULL AND machineId != ?)
                       OR (machineId IS NULL AND sessionId NOT IN (SELECT sessionId FROM cached_sessions WHERE machineId = ?))
                    """,
                    arguments: [localMachineId, localMachineId]
                )
            } else {
                let placeholders = Array(repeating: "?", count: remoteSessionIds.count).joined(separator: ", ")
                var args: [any DatabaseValueConvertible] = [localMachineId, localMachineId]
                args.append(contentsOf: Array(remoteSessionIds))
                try db.execute(
                    sql: """
                    DELETE FROM cached_session_details
                    WHERE ((machineId IS NOT NULL AND machineId != ?)
                           OR (machineId IS NULL AND sessionId NOT IN (SELECT sessionId FROM cached_sessions WHERE machineId = ?)))
                      AND sessionId NOT IN (\(placeholders))
                    """,
                    arguments: StatementArguments(args)
                )
            }
        }
    }

    // MARK: - Mind Sessions, Settings & Task Kanban Persistence

    public func saveMindSessions(_ sessions: [KotoMindSession], replaceAll: Bool) throws {
        let encoder = JSONEncoder()
        let encoded = try sessions.map { ($0, try encoder.encode($0)) }
        try dbQueue.write { db in
            if replaceAll {
                try db.execute(sql: "DELETE FROM cached_mind_sessions")
            }
            for (session, data) in encoded {
                try Self.upsertMindSession(session, payloadData: data, in: db)
            }
        }
    }

    public func upsertMindSession(_ session: KotoMindSession) throws {
        let data = try JSONEncoder().encode(session)
        try dbQueue.write { db in
            try Self.upsertMindSession(session, payloadData: data, in: db)
        }
    }

    public func deleteMindSession(sessionId: String) throws {
        try dbQueue.write { db in
            try db.execute(sql: "DELETE FROM cached_mind_sessions WHERE sessionId = ?", arguments: [sessionId])
            try db.execute(sql: "DELETE FROM cached_mind_session_details WHERE sessionId = ?", arguments: [sessionId])
            try db.execute(sql: "DELETE FROM composer_drafts WHERE sessionId = ?", arguments: ["mind:\(sessionId)"])
        }
    }

    public func saveMindSessionDetail(_ detail: MindSessionDetailState) throws {
        var persistable = detail
        persistable.isSubscribed = false
        persistable.activeDraft = nil
        persistable.transcript = detail.transcript.filter { entry in
            if case .userMessage(_, _, _, _, let state) = entry.kind {
                if case .confirmed = state { return true }
                return false
            }
            return true
        }
        let data = try JSONEncoder().encode(persistable)
        let now = ISO8601DateFormatter().string(from: Date())

        try dbQueue.write { db in
            try db.execute(
                sql: """
                INSERT INTO cached_mind_session_details (sessionId, isStale, detailJson, updatedAt)
                VALUES (?, ?, ?, ?)
                ON CONFLICT(sessionId) DO UPDATE SET
                    isStale = excluded.isStale,
                    detailJson = excluded.detailJson,
                    updatedAt = excluded.updatedAt
                """,
                arguments: [detail.sessionId, detail.isStale, data, now]
            )
            try Self.trimMobileHistory(db)
        }
    }

    public func markAllMindSessionDetailsStale() throws {
        let now = ISO8601DateFormatter().string(from: Date())
        try dbQueue.write { db in
            try db.execute(
                sql: "UPDATE cached_mind_session_details SET isStale = 1, updatedAt = ?",
                arguments: [now]
            )
        }
    }

    public func saveKanbanBoard(_ board: KotoKanbanBoardSnapshot) throws {
        let data = try JSONEncoder().encode(board)
        try dbQueue.write { db in
            try db.execute(
                sql: """
                INSERT INTO cached_kanban_board (id, boardJson, updatedAt)
                VALUES ('primary', ?, ?)
                ON CONFLICT(id) DO UPDATE SET
                    boardJson = excluded.boardJson,
                    updatedAt = excluded.updatedAt
                """,
                arguments: [data, board.updatedAt]
            )
        }
    }

    // MARK: - Dispatch Proposal Persistence

    public func saveDispatchProposals(
        _ proposals: [KotoDispatchProposal],
        replaceAll: Bool
    ) throws {
        let encoder = JSONEncoder()
        let encoded = try proposals.map { ($0, try encoder.encode($0)) }
        try dbQueue.write { db in
            if replaceAll {
                try db.execute(sql: "DELETE FROM cached_dispatch_proposals")
            }
            for (proposal, data) in encoded {
                try Self.upsertDispatchProposal(proposal, payloadData: data, in: db)
            }
        }
    }

    public func replacePendingDispatchProposals(
        _ pendingProposals: [KotoDispatchProposal],
        pruneNonPending: Bool = false
    ) throws {
        let encoder = JSONEncoder()
        let encoded = try pendingProposals.map { ($0, try encoder.encode($0)) }
        try dbQueue.write { db in
            if pruneNonPending {
                try db.execute(sql: "DELETE FROM cached_dispatch_proposals")
            } else {
                try db.execute(sql: "DELETE FROM cached_dispatch_proposals WHERE status = 'pending'")
            }
            for (proposal, data) in encoded {
                try Self.upsertDispatchProposal(proposal, payloadData: data, in: db)
            }
        }
    }

    public func upsertDispatchProposal(_ proposal: KotoDispatchProposal) throws {
        let data = try JSONEncoder().encode(proposal)
        try dbQueue.write { db in
            try Self.upsertDispatchProposal(proposal, payloadData: data, in: db)
        }
    }

    public func deleteDispatchProposal(proposalId: String) throws {
        try dbQueue.write { db in
            try db.execute(sql: "DELETE FROM cached_dispatch_proposals WHERE proposalId = ?", arguments: [proposalId])
        }
    }

    /// Clears ALL Hub-sourced cached state (remote Machines, Mind Sessions, Mind Settings, Kanban Board,
    /// Dispatch Proposals, Hub sync metadata) during Hub unpair while leaving local Machine cache 100% untouched.
    public func clearHubCachedState(preservingLocalMachineId localMachineId: String?) throws {
        try dbQueue.write { db in
            try db.execute(sql: "DELETE FROM hub_sync_metadata")
            try db.execute(sql: "DELETE FROM cached_mind_sessions")
            try db.execute(sql: "DELETE FROM cached_mind_session_details")
            try db.execute(sql: "DELETE FROM cached_kanban_board")
            try db.execute(sql: "DELETE FROM cached_dispatch_proposals")

            if let localMachineId {
                try db.execute(sql: "DELETE FROM cached_machines WHERE machineId != ?", arguments: [localMachineId])
                try db.execute(sql: "DELETE FROM cached_projects WHERE machineId != ?", arguments: [localMachineId])
                try db.execute(sql: "DELETE FROM cached_sessions WHERE machineId != ?", arguments: [localMachineId])
                try db.execute(sql: "DELETE FROM cached_worktrees WHERE machineId != ?", arguments: [localMachineId])
                try db.execute(
                    sql: """
                    DELETE FROM cached_session_details
                    WHERE (machineId IS NOT NULL AND machineId != ?)
                       OR (machineId IS NULL AND sessionId NOT IN (SELECT sessionId FROM cached_sessions WHERE machineId = ?))
                    """,
                    arguments: [localMachineId, localMachineId]
                )
                try db.execute(
                    sql: "DELETE FROM cached_machine_harness_catalogs WHERE machineId != ?",
                    arguments: [localMachineId]
                )
            } else {
                try db.execute(sql: "DELETE FROM composer_drafts")
                try db.execute(sql: "DELETE FROM mobile_pairing")
                try db.execute(sql: "DELETE FROM cached_machines WHERE isLocal = 0")
                try db.execute(sql: "DELETE FROM cached_projects")
                try db.execute(sql: "DELETE FROM cached_sessions")
                try db.execute(sql: "DELETE FROM cached_worktrees")
                try db.execute(sql: "DELETE FROM cached_session_details")
                try db.execute(sql: "DELETE FROM cached_machine_harness_catalogs")
            }
        }
        if localMachineId == nil { try? FileManager.default.removeItem(at: waitingDirectory) }
    }

    public func saveComposerDraft(sessionId: String, text: String) throws {
        let now = ISO8601DateFormatter().string(from: Date())
        try dbQueue.write { db in
            if text.isEmpty {
                try db.execute(sql: "DELETE FROM composer_drafts WHERE sessionId = ?", arguments: [sessionId])
            } else {
                try db.execute(
                    sql: """
                    INSERT INTO composer_drafts (sessionId, text, updatedAt)
                    VALUES (?, ?, ?)
                    ON CONFLICT(sessionId) DO UPDATE SET
                        text = excluded.text,
                        updatedAt = excluded.updatedAt
                    """,
                    arguments: [sessionId, text, now]
                )
            }
        }
    }

    // MARK: - Private SQL Upsert Helpers

    private static func upsertSyncMetadata(
        in db: Database,
        epochId: String?,
        lastMachineSeq: Int,
        machine: KotoMachineState?,
        machineData: Data?,
        updatedAt: String
    ) throws {
        try db.execute(
            sql: """
            INSERT INTO sync_metadata (id, machineId, epochId, lastMachineSeq, machineJson, updatedAt)
            VALUES ('local', ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
                machineId = excluded.machineId,
                epochId = excluded.epochId,
                lastMachineSeq = excluded.lastMachineSeq,
                machineJson = excluded.machineJson,
                updatedAt = excluded.updatedAt
            """,
            arguments: [machine?.machineId, epochId, lastMachineSeq, machineData, updatedAt]
        )
    }

    private static func upsertHubSyncMetadata(
        in db: Database,
        hubEpochId: String?,
        lastHubSeq: Int,
        hubState: KotoHubState?,
        hubData: Data?,
        updatedAt: String
    ) throws {
        try db.execute(
            sql: """
            INSERT INTO hub_sync_metadata (id, hubId, epochId, lastHubSeq, hubJson, updatedAt)
            VALUES ('hub', ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
                hubId = excluded.hubId,
                epochId = excluded.epochId,
                lastHubSeq = excluded.lastHubSeq,
                hubJson = excluded.hubJson,
                updatedAt = excluded.updatedAt
            """,
            arguments: [hubState?.hubId, hubEpochId, lastHubSeq, hubData, updatedAt]
        )
    }

    private static func upsertMachine(
        _ machine: KotoMachineState,
        isLocal: Bool,
        payloadData: Data,
        updatedAt: String,
        in db: Database
    ) throws {
        try db.execute(
            sql: """
            INSERT INTO cached_machines (machineId, isLocal, payloadJson, updatedAt)
            VALUES (?, ?, ?, ?)
            ON CONFLICT(machineId) DO UPDATE SET
                isLocal = CASE WHEN cached_machines.isLocal = 1 THEN 1 ELSE excluded.isLocal END,
                payloadJson = excluded.payloadJson,
                updatedAt = excluded.updatedAt
            """,
            arguments: [machine.machineId, isLocal, payloadData, updatedAt]
        )
    }

    private static func upsertProject(
        _ project: KotoProject,
        payloadData: Data,
        in db: Database
    ) throws {
        try db.execute(
            sql: """
            INSERT INTO cached_projects (projectId, machineId, payloadJson, updatedAt)
            VALUES (?, ?, ?, ?)
            ON CONFLICT(projectId) DO UPDATE SET
                machineId = excluded.machineId,
                payloadJson = excluded.payloadJson,
                updatedAt = excluded.updatedAt
            """,
            arguments: [project.projectId, project.machineId, payloadData, project.updatedAt]
        )
    }

    private static func upsertSession(
        _ session: KotoCodingSession,
        payloadData: Data,
        in db: Database
    ) throws {
        try db.execute(
            sql: """
            INSERT INTO cached_sessions (sessionId, projectId, machineId, payloadJson, lastActivityAt, updatedAt)
            VALUES (?, ?, ?, ?, ?, ?)
            ON CONFLICT(sessionId) DO UPDATE SET
                projectId = excluded.projectId,
                machineId = excluded.machineId,
                payloadJson = excluded.payloadJson,
                lastActivityAt = excluded.lastActivityAt,
                updatedAt = excluded.updatedAt
            """,
            arguments: [
                session.sessionId,
                session.projectId,
                session.machineId,
                payloadData,
                session.lastActivityAt,
                session.updatedAt,
            ]
        )
    }

    private static func upsertWorktree(
        _ worktree: KotoManagedWorktree,
        payloadData: Data,
        in db: Database
    ) throws {
        try db.execute(
            sql: """
            INSERT INTO cached_worktrees (worktreeId, projectId, machineId, payloadJson, updatedAt)
            VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(worktreeId) DO UPDATE SET
                projectId = excluded.projectId,
                machineId = excluded.machineId,
                payloadJson = excluded.payloadJson,
                updatedAt = excluded.updatedAt
            """,
            arguments: [
                worktree.worktreeId,
                worktree.projectId,
                worktree.machineId,
                payloadData,
                worktree.updatedAt,
            ]
        )
    }

    private static func upsertHarnessCatalog(
        payloadData: Data,
        updatedAt: String,
        in db: Database
    ) throws {
        try db.execute(
            sql: """
            INSERT INTO cached_harness_catalog (id, payloadJson, updatedAt)
            VALUES ('local', ?, ?)
            ON CONFLICT(id) DO UPDATE SET
                payloadJson = excluded.payloadJson,
                updatedAt = excluded.updatedAt
            """,
            arguments: [payloadData, updatedAt]
        )
    }

    private static func upsertMachineHarnessCatalog(
        machineId: String,
        payloadData: Data,
        updatedAt: String,
        in db: Database
    ) throws {
        try db.execute(
            sql: """
            INSERT INTO cached_machine_harness_catalogs (machineId, payloadJson, updatedAt)
            VALUES (?, ?, ?)
            ON CONFLICT(machineId) DO UPDATE SET
                payloadJson = excluded.payloadJson,
                updatedAt = excluded.updatedAt
            """,
            arguments: [machineId, payloadData, updatedAt]
        )
    }

    private static func upsertMindSession(
        _ session: KotoMindSession,
        payloadData: Data,
        in db: Database
    ) throws {
        try db.execute(
            sql: """
            INSERT INTO cached_mind_sessions (sessionId, payloadJson, updatedAt)
            VALUES (?, ?, ?)
            ON CONFLICT(sessionId) DO UPDATE SET
                payloadJson = excluded.payloadJson,
                updatedAt = excluded.updatedAt
            """,
            arguments: [session.sessionId, payloadData, session.updatedAt]
        )
    }

    private static func upsertDispatchProposal(
        _ proposal: KotoDispatchProposal,
        payloadData: Data,
        in db: Database
    ) throws {
        let statusRaw: String
        switch proposal.status {
        case .pending: statusRaw = "pending"
        case .approved: statusRaw = "approved"
        case .rejected: statusRaw = "rejected"
        case .expired: statusRaw = "expired"
        case .cancelled: statusRaw = "cancelled"
        case .unknown(let raw): statusRaw = raw
        }
        try db.execute(
            sql: """
            INSERT INTO cached_dispatch_proposals (proposalId, sourceMindSessionId, targetMachineId, status, payloadJson, createdAt, updatedAt)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(proposalId) DO UPDATE SET
                sourceMindSessionId = excluded.sourceMindSessionId,
                targetMachineId = excluded.targetMachineId,
                status = excluded.status,
                payloadJson = excluded.payloadJson,
                createdAt = excluded.createdAt,
                updatedAt = excluded.updatedAt
            """,
            arguments: [
                proposal.proposalId,
                proposal.sourceMindSessionId,
                proposal.targetMachineId,
                statusRaw,
                payloadData,
                proposal.createdAt,
                proposal.updatedAt,
            ]
        )
    }
}

extension KotoCacheDatabase {
    private static let historySize = """
        SELECT COALESCE((SELECT SUM(length(detailJson)) FROM cached_session_details),0)
             + COALESCE((SELECT SUM(length(detailJson)) FROM cached_mind_session_details),0)
        """

    private static func trimMobileHistory(_ db: Database) throws {
        guard try Int.fetchOne(db, sql: "SELECT id FROM mobile_pairing") != nil else { return }
        let budget = 64 * 1024 * 1024
        var bytes = try Int.fetchOne(db, sql: historySize) ?? 0
        guard bytes > budget else { return }
        let rows = try Row.fetchAll(db, sql: """
            SELECT 0 AS mind, sessionId, length(detailJson) AS bytes, updatedAt FROM cached_session_details
            UNION ALL
            SELECT 1, sessionId, length(detailJson), updatedAt FROM cached_mind_session_details
            ORDER BY updatedAt
            """)
        for row in rows {
            let mind: Bool = row["mind"]
            let id: String = row["sessionId"]
            let size: Int = row["bytes"]
            let table = mind ? "cached_mind_session_details" : "cached_session_details"
            try db.execute(sql: "DELETE FROM \(table) WHERE sessionId = ?", arguments: [id])
            bytes -= size
            if bytes <= budget { break }
        }
    }

    func historyBytes() throws -> Int {
        try dbQueue.read { try Int.fetchOne($0, sql: Self.historySize) ?? 0 }
    }

    func clearHistory() throws {
        try dbQueue.write { db in
            try db.execute(sql: "DELETE FROM cached_session_details")
            try db.execute(sql: "DELETE FROM cached_mind_session_details")
        }
    }
}

extension KotoStore {
    public func cachedHistoryBytes() throws -> Int { try cache?.historyBytes() ?? 0 }

    public func clearHistoryCache() throws {
        try cache?.clearHistory()
        diffPatchCache = DiffPatchCache()
    }
}
