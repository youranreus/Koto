import Foundation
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
