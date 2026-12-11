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

    public init(path: String) throws {
        let url = URL(fileURLWithPath: path)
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

        try migrator.migrate(dbQueue)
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
                sessionDetails[sessionId] = detail
            }

            let draftRows = try Row.fetchAll(db, sql: "SELECT sessionId, text FROM composer_drafts")
            var composerDrafts: [String: String] = [:]
            for row in draftRows {
                if let sessionId: String = row["sessionId"], let text: String = row["text"] {
                    composerDrafts[sessionId] = text
                }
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
                composerDrafts: composerDrafts
            )
        }
    }

    // MARK: - Write Operations (Mirroring Authoritative Machine State)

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

            if replaceAll {
                try db.execute(sql: "DELETE FROM cached_projects")
                try db.execute(sql: "DELETE FROM cached_sessions")
                try db.execute(sql: "DELETE FROM cached_worktrees")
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
            }
        }
    }

    public func saveHarnessCatalog(_ catalog: KotoHarnessCatalogSnapshot) throws {
        let data = try JSONEncoder().encode(catalog)
        try dbQueue.write { db in
            try Self.upsertHarnessCatalog(payloadData: data, updatedAt: catalog.updatedAt, in: db)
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

    public func saveSessionDetail(_ detail: SessionDetailState) throws {
        var persistable = detail
        persistable.isSubscribed = false
        persistable.activeDraft = nil
        // Strip transient pending-only bubbles from persisted cache; only confirmed/authoritative transcript stays.
        persistable.transcript = detail.transcript.filter { entry in
            if case .userMessage(_, _, _, let state) = entry.kind {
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
                INSERT INTO cached_session_details (sessionId, epochId, lastSessionSeq, isStale, detailJson, updatedAt)
                VALUES (?, ?, ?, ?, ?, ?)
                ON CONFLICT(sessionId) DO UPDATE SET
                    epochId = excluded.epochId,
                    lastSessionSeq = excluded.lastSessionSeq,
                    isStale = excluded.isStale,
                    detailJson = excluded.detailJson,
                    updatedAt = excluded.updatedAt
                """,
                arguments: [
                    detail.sessionId,
                    detail.epochId,
                    detail.lastSessionSeq,
                    detail.isStale,
                    data,
                    now,
                ]
            )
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
}
