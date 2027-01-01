import Foundation
import Network

@MainActor
public final class KotoDevService {
    nonisolated public static func isLoopback(_ url: URL) -> Bool {
        guard ["http", "https"].contains(url.scheme?.lowercased()),
              var host = url.host(percentEncoded: false)?.lowercased() else { return false }
        host = host.trimmingCharacters(in: CharacterSet(charactersIn: "[]"))
        if host.hasSuffix(".") { host.removeLast() }
        if host == "localhost" { return true }
        var address = in_addr()
        if inet_aton(host, &address) != 0 { return UInt32(bigEndian: address.s_addr) >> 24 == 127 }
        return IPv6Address(host) == .loopback
    }

    struct Reply: Decodable, Sendable {
        var id: String?
        var data: String?
        var eof: Bool?
    }
    typealias RPC = @MainActor (String, String?, Data?) async throws -> Reply
    public var onDisconnect: (() -> Void)?
    private let send: RPC
    private func rpc(_ op: String, _ id: String?, _ data: Data?) async throws -> Reply {
        guard !closed || op == "close" else { throw CancellationError() }
        do {
            return try await send(op, id, data)
        } catch {
            if !closed && op != "close" && !Task.isCancelled { onDisconnect?() }
            throw error
        }
    }

    private let target: String
    private let path: String
    private let listener: NWListener
    private let credential = "koto-\(UUID())=\(UUID())"
    private var tickets: [String: (path: String, expires: ContinuousClock.Instant)] = [:]
    private var connections: [UUID: NWConnection] = [:]
    private var ready: CheckedContinuation<Void, Error>?
    private var host = ""
    private var origin: String { "http://" + host }
    private var closed = false
    private var expiry: Task<Void, Never>?

    private init(_ url: URL, rpc: @escaping RPC) throws {
        guard Self.isLoopback(url), url.user == nil, url.password == nil,
              (1...65535).contains(url.port ?? 80),
              var parts = URLComponents(url: url, resolvingAgainstBaseURL: false) else { throw URLError(.badURL) }
        path = Self.requestPath(url)
        parts.path = ""
        parts.query = nil
        parts.fragment = nil
        guard let base = parts.string else { throw URLError(.badURL) }
        target = base
        self.send = rpc
        let params = NWParameters.tcp
        params.requiredLocalEndpoint = .hostPort(host: .ipv4(.loopback), port: .any)
        listener = try NWListener(using: params)
    }

    private static func requestPath(_ url: URL) -> String {
        let path = url.path(percentEncoded: true)
        return (path.isEmpty ? "/" : path) + (url.query.map { "?" + $0 } ?? "") + (url.fragment.map { "#" + $0 } ?? "")
    }

    public func allows(_ url: URL) -> Bool {
        !closed && url.absoluteString.hasPrefix(origin + "/")
    }

    public func launch(_ page: URL? = nil) throws -> URL {
        tickets = tickets.filter { $0.value.expires > .now }
        guard !closed, tickets.count < 32 else { throw URLError(.cannotConnectToHost) }
        let key = "/" + UUID().uuidString
        tickets[key] = (page.flatMap { allows($0) ? Self.requestPath($0) : nil } ?? path, .now + .seconds(30))
        return URL(string: origin + key)!
    }

    static func start(_ url: URL, lifetime: Duration = .seconds(3600), rpc: @escaping RPC) async throws -> KotoDevService {
        let service = try KotoDevService(url, rpc: rpc)
        service.listener.newConnectionHandler = { [weak service] connection in
            Task { @MainActor in
                guard let service, !service.closed, service.connections.count < 64 else {
                    connection.cancel()
                    return
                }
                await service.handle(connection)
            }
        }
        service.listener.stateUpdateHandler = { [weak service] state in
            Task { @MainActor in
                guard let service, !service.closed else { return }
                switch state {
                case .ready:
                    guard let port = service.listener.port else { return service.close() }
                    service.host = "127.0.0.1:\(port)"
                    service.ready?.resume()
                    service.ready = nil
                case .cancelled, .failed, .waiting: service.close()
                default: break
                }
            }
        }
        try await withCheckedThrowingContinuation { continuation in
            service.ready = continuation
            service.listener.start(queue: .main)
        }
        service.expiry = Task { [weak service] in
            do { try await Task.sleep(for: lifetime) } catch { return }
            guard let service, !service.closed else { return }
            service.onDisconnect?()
            service.close()
        }
        return service
    }

    public func close() {
        closed = true
        expiry?.cancel()
        onDisconnect = nil
        ready?.resume(throwing: URLError(.cannotConnectToHost))
        ready = nil
        tickets.removeAll()
        listener.cancel()
        for connection in connections.values { connection.cancel() }
        connections.removeAll()
    }

    private func handle(_ socket: NWConnection) async {
        let key = UUID()
        connections[key] = socket
        socket.start(queue: .main)
        let timeout = Task {
            try await Task.sleep(for: .seconds(10))
            socket.cancel()
        }
        defer {
            timeout.cancel()
            socket.cancel()
            connections[key] = nil
        }
        do {
            let header = try await Header.read { try await socket.receivePart() }
            timeout.cancel()
            let line = header.first.components(separatedBy: " ")
            guard line.count == 3, line[2] == "HTTP/1.1", header.fields["host"] == host else { throw URLError(.badURL) }
            let path = line[1]
            if line[0] == "GET", let ticket = tickets.removeValue(forKey: path), ticket.expires > .now {
                try await socket.sendPart(Data(("HTTP/1.1 303 See Other\r\nConnection: close\r\nContent-Length: 0\r\n" +
                    "Set-Cookie: \(credential); HttpOnly; SameSite=Strict; Path=/; Max-Age=3600\r\n" +
                    "Cache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nLocation: \(origin)\(ticket.path)\r\n\r\n").utf8))
                return
            }
            let fields = header.fields
            let upgrade = fields["upgrade"] != nil
            guard path.hasPrefix("/"), !path.hasPrefix("//"), !path.contains("\\"),
                  fields["cookie"]?.split(separator: ";").contains(where: { $0.trimmingCharacters(in: .whitespaces) == credential }) == true,
                  (fields["origin"] ?? origin) == origin,
                  ["none", "same-origin"].contains(fields["sec-fetch-site"] ?? "none"),
                  fields["transfer-encoding"] == nil, (!upgrade || (fields["upgrade"]?.lowercased() == "websocket" && fields["origin"] == origin && line[0] == "GET")),
                  ["GET","HEAD","POST","PUT","PATCH","DELETE","OPTIONS"].contains(line[0]),
                  let length = Int(fields["content-length"] ?? "0"), length >= 0,
                  upgrade ? length == 0 : header.rest.count <= length else { throw URLError(.badURL) }
            try await forward(header, path: path, length: length, socket: socket)
        } catch let error as URLError where error.code == .badURL {
            try? await socket.sendPart(Data("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".utf8))
        } catch { /* Closing the stream propagates the failure to WebKit. */ }
    }

    private func forward(_ request: Header, path: String, length: Int, socket: NWConnection) async throws {
        guard let id = try await rpc("open", nil, nil).id else { throw URLError(.cannotConnectToHost) }
        var eof = false
        defer { if !eof { Task { _ = try? await rpc("close", id, nil) } } }
        guard !closed else { return }
        var fields = request.fields
        for name in ["cookie","authorization","proxy-authorization","referer","proxy-connection","expect","host","connection"] {
            fields.removeValue(forKey: name)
        }
        if fields["origin"] != nil { fields["origin"] = target }
        let upgrade = fields["upgrade"] != nil
        let mode = upgrade ? "Upgrade" : "close"
        let authority = target.components(separatedBy: "://").last!
        let head = request.first + "\r\nHost: \(authority)\r\nConnection: \(mode)\r\n" + Header.encode(fields)
        _ = try await rpc("write", id, Data(head.utf8))
        var remaining = length
        var body = request.rest
        while remaining > 0 {
            if body.isEmpty { body = try await socket.receivePart() }
            guard body.count <= remaining else { throw URLError(.badURL) }
            _ = try await rpc("write", id, body)
            remaining -= body.count
            body = Data()
        }
        func next() async throws -> Data {
            while !closed && !eof {
                let part = try await rpc("read", id, nil)
                guard let encoded = part.data, let bytes = Data(base64Encoded: encoded), let end = part.eof else {
                    throw URLError(.badServerResponse)
                }
                eof = end
                if !bytes.isEmpty { return bytes }
            }
            throw URLError(.networkConnectionLost)
        }
        let reply = try await Header.read(next)
        var headers = reply.fields
        for name in ["set-cookie","clear-site-data","refresh","connection","alt-svc","link","report-to","nel"] {
            headers[name] = nil
        }
        var upload: Task<Void, Never>?
        defer { upload?.cancel() }
        if upgrade {
            guard reply.first.hasPrefix("HTTP/1.1 101 "), headers["upgrade"]?.lowercased() == "websocket",
                  headers["sec-websocket-accept"] != nil else { throw URLError(.badURL) }
            let allowed = ["upgrade", "sec-websocket-accept", "sec-websocket-protocol", "sec-websocket-extensions"]
            headers = headers.filter { allowed.contains($0.key) }
            headers["connection"] = "Upgrade"
            try await socket.sendPart(Data(("HTTP/1.1 101 Switching Protocols\r\n" + Header.encode(headers)).utf8))
            upload = Task {
                do {
                    if !request.rest.isEmpty { _ = try await rpc("write", id, request.rest) }
                    while !Task.isCancelled {
                        let frame = try await socket.receivePart()
                        _ = try await rpc("write", id, frame)
                    }
                } catch {
                    socket.cancel()
                    if !Task.isCancelled { _ = try? await rpc("close", id, nil) }
                }
            }
        } else {
            guard reply.first.hasPrefix("HTTP/1."), !reply.first.hasPrefix("HTTP/1.1 1") else { throw URLError(.badURL) }
            if let location = headers["location"] {
                guard let url = URL(string: location, relativeTo: URL(string: target + path))?.absoluteURL,
                      url.absoluteString.hasPrefix(target + "/") else { throw URLError(.badURL) }
                headers["location"] = origin + Self.requestPath(url)
            }
            headers["connection"] = "close"
            headers["referrer-policy"] = "no-referrer"
            headers["x-frame-options"] = "DENY"
            headers["permissions-policy"] = "camera=(), microphone=(), geolocation=()"
            let csp = "default-src 'self' 'unsafe-inline' 'unsafe-eval' data: blob:; connect-src 'self' ws://\(host); base-uri 'self'; form-action 'self'; frame-ancestors 'none'; object-src 'none'; worker-src 'none'"
            try await socket.sendPart(Data((reply.first + "\r\nContent-Security-Policy: " + csp + "\r\n" + Header.encode(headers)).utf8))
        }
        if !reply.rest.isEmpty { try await socket.sendPart(reply.rest) }
        while !eof {
            do { try await socket.sendPart(next()) }
            catch where eof { break }
        }
    }
}

private struct Header {
    let first: String
    let fields: [String: String]
    let rest: Data

    static func encode(_ fields: [String: String]) -> String {
        fields.map { "\($0.key): \($0.value)\r\n" }.joined() + "\r\n"
    }

    @MainActor static func read(_ next: () async throws -> Data) async throws -> Header {
        var bytes = Data()
        while bytes.count < 65536 {
            bytes.append(try await next())
            guard let end = bytes.range(of: Data("\r\n\r\n".utf8)) else { continue }
            guard end.lowerBound < 65536, let text = String(data: bytes[..<end.lowerBound], encoding: .utf8),
                  !text.contains("\0") else { break }
            let lines = text.components(separatedBy: "\r\n")
            guard lines.allSatisfy({ !$0.contains("\r") && !$0.contains("\n") }) else { break }
            var fields: [String: String] = [:]
            for line in lines.dropFirst() {
                guard let colon = line.firstIndex(of: ":") else { throw URLError(.badURL) }
                let name = line[..<colon].lowercased()
                guard name.range(of: "^[a-z0-9-]+$", options: .regularExpression) != nil,
                      fields[name] == nil || name == "set-cookie" else { throw URLError(.badURL) }
                fields[name] = line[line.index(after: colon)...].trimmingCharacters(in: .whitespaces)
            }
            return Header(first: lines[0], fields: fields, rest: Data(bytes[end.upperBound...]))
        }
        throw URLError(.badURL)
    }
}

private extension NWConnection {
    func receivePart() async throws -> Data {
        try await withCheckedThrowingContinuation { continuation in
            receive(minimumIncompleteLength: 1, maximumLength: 128 * 1024) { bytes, _, _, error in
                if let bytes, !bytes.isEmpty { continuation.resume(returning: bytes) }
                else { continuation.resume(throwing: error ?? URLError(.networkConnectionLost)) }
            }
        }
    }

    func sendPart(_ data: Data) async throws {
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            send(content: data, completion: .contentProcessed { error in
                if let error { continuation.resume(throwing: error) }
                else { continuation.resume() }
            })
        }
    }
}

private struct ServiceRequest: Encodable {
    let sessionId: String
    let machineId: String
    let url: String
    let op: String
    let id: String?
    let data: String?
}

extension KotoStore {
    public func devService(_ url: URL, sessionID: String, machineID: String) async throws -> KotoDevService {
        guard !machineID.isEmpty, sessionsById[sessionID]?.machineId == machineID else {
            throw URLError(.userAuthenticationRequired)
        }
        return try await KotoDevService.start(url) { [weak self] op, id, data in
            guard let self, op == "close" || self.sessionsById[sessionID]?.machineId == machineID else {
                throw URLError(.userAuthenticationRequired)
            }
            let params = ServiceRequest(sessionId: sessionID, machineId: machineID, url: url.absoluteString,
                                        op: op, id: id, data: data?.base64EncodedString())
            return try await self.sendRoutedMachineRequest(
                targetMachineId: machineID, method: "dev.service", params: params, timeout: .seconds(16)
            )
        }
    }
}
