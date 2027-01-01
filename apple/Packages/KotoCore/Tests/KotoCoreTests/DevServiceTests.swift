import Foundation
import Network
import Testing
@testable import KotoCore

@Test func developmentServiceLinks() {
    for host in ["localhost", "LOCALHOST.", "[::1]", "127.1.2.3", "127.1", "2130706433"] {
        #expect(KotoDevService.isLoopback(URL(string: "https://\(host):5173/app.pdf")!))
    }
    for host in ["localhost.example.com", "128.0.0.1", "example.org"] {
        #expect(!KotoDevService.isLoopback(URL(string: "http://\(host)")!))
    }
}

@MainActor
@Test func devProxyTicket() async throws {
    var requests = [String]()
    let service = try await KotoDevService.start(URL(string: "http://localhost:5173/app?q=1")!) { op, _, body in
        switch op {
        case "open": return .init(id: "stream")
        case "write":
            requests.append(String(decoding: body!, as: UTF8.self))
            return .init()
        case "read":
            return .init(data: Data("HTTP/1.1 200 OK\r\nContent-Length: 2\r\nSet-Cookie: leak=true\r\n\r\nok".utf8).base64EncodedString(), eof: true)
        default: return .init()
        }
    }
    defer { service.close() }
    let session = URLSession(configuration: .ephemeral)
    let ticket = try service.launch()
    let (body, reply) = try await session.data(from: ticket)
    #expect(String(decoding: body, as: UTF8.self) == "ok")
    #expect((reply as? HTTPURLResponse)?.value(forHTTPHeaderField: "Set-Cookie") == nil)
    let upstream = try #require(requests.first)
    #expect(upstream.contains("GET /app?q=1 HTTP/1.1"))
    #expect(upstream.contains("Host: localhost:5173"))
    #expect(!upstream.lowercased().contains("cookie"))
    let unauthorized = URLSession(configuration: .ephemeral)
    let (_, denied) = try await unauthorized.data(from: ticket)
    #expect((denied as? HTTPURLResponse)?.statusCode == 403)
    var cross = URLRequest(url: reply.url!)
    cross.setValue("http://localhost:1234", forHTTPHeaderField: "Origin")
    let (_, rejected) = try await session.data(for: cross)
    #expect((rejected as? HTTPURLResponse)?.statusCode == 403)
    #expect(requests.count == 1)
}


@MainActor
@Test func devProxyWebSocket() async throws {
    var writes = [Data]()
    let service = try await KotoDevService.start(URL(string: "http://localhost:5173/")!) { op, _, body in
        switch op {
        case "open": return .init(id: "stream")
        case "write": writes.append(body!); return .init()
        case "read":
            let head = "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: abc\r\n\r\n"
            return .init(data: (Data(head.utf8) + Data([129, 2, 111, 107])).base64EncodedString(), eof: true)
        default: return .init()
        }
    }
    defer { service.close() }
    let ticket = try service.launch()
    let session = URLSession(configuration: .ephemeral)
    let (_, response) = try await session.data(from: ticket, delegate: NoRedirect())
    let cookie = try #require((response as? HTTPURLResponse)?.value(forHTTPHeaderField: "Set-Cookie")?.split(separator: ";").first)
    let port = UInt16(ticket.port!)
    let socket = NWConnection(host: "127.0.0.1", port: .init(rawValue: port)!, using: .tcp)
    socket.start(queue: .main)
    defer { socket.cancel() }
    let host = "127.0.0.1:\(port)"
    let request = "GET /ws HTTP/1.1\r\nHost: \(host)\r\nOrigin: http://\(host)\r\nCookie: \(cookie)\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Key: abc\r\n\r\n"
    socket.send(content: Data(request.utf8), completion: .contentProcessed { _ in })
    let bytes: Data = await withCheckedContinuation { resume in
        socket.receive(minimumIncompleteLength: 4096, maximumLength: 4096) { data, _, _, _ in
            resume.resume(returning: data ?? Data())
        }
    }
    #expect(bytes.starts(with: "HTTP/1.1 101".utf8))
    #expect(bytes.suffix(4) == Data([129, 2, 111, 107]))
    let sent = try #require(writes.first)
    #expect(String(decoding: sent, as: UTF8.self).contains("origin: http://localhost:5173"))
}

private final class NoRedirect: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest) async -> URLRequest? { nil }
}

@MainActor
@Test func devProxyRequiresExplicitMachine() async {
    let store = KotoStore()
    do {
        let service = try await store.devService(URL(string: "http://localhost/")!, sessionID: "missing", machineID: "")
        service.close()
        Issue.record("Missing session accepted")
    } catch {
        #expect((error as? URLError)?.code == .userAuthenticationRequired)
    }
}

@MainActor
@Test func devProxyRecoversAfterDisconnect() async throws {
    @MainActor final class NetworkState { var offline = true }
    let state = NetworkState()
    var reported = false
    let service = try await KotoDevService.start(URL(string: "http://localhost:3000/")!) { op, _, _ in
        if state.offline { throw URLError(.notConnectedToInternet) }
        switch op {
        case "open": return .init(id: "retry")
        case "read": return .init(data: Data("HTTP/1.1 204 No Content\r\n\r\n".utf8).base64EncodedString(), eof: true)
        default: return .init()
        }
    }
    defer { service.close() }
    service.onDisconnect = { reported = true }
    let session = URLSession(configuration: .ephemeral)
    _ = try? await session.data(from: service.launch())
    #expect(reported)
    state.offline = false
    let (_, reply) = try await session.data(from: service.launch())
    #expect((reply as? HTTPURLResponse)?.statusCode == 204)
}

@MainActor
@Test func devProxyExpiresWithoutNavigation() async throws {
    let service = try await KotoDevService.start(URL(string: "http://localhost:5173/")!, lifetime: .milliseconds(20)) { _, _, _ in
        .init()
    }
    defer { service.close() }
    var disconnected = false
    service.onDisconnect = { disconnected = true }
    try await Task.sleep(for: .milliseconds(100))
    #expect(disconnected)
    #expect(throws: URLError.self) { try service.launch() }
}
