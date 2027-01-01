import Foundation
import Network

public enum KotoReaderNetwork {
    // Match the public-only destination policy in packages/protocol/src/html-network.ts.
    static func isPublic(_ address: String) -> Bool {
        if let ip = IPv4Address(address) {
            let bytes = Array(ip.rawValue)
            let a = bytes[0], b = bytes[1], c = bytes[2]
            return a > 0 && a < 224 && a != 10 && a != 127
                && !(a == 100 && (64...127).contains(b))
                && !(a == 169 && b == 254) && !(a == 172 && (16...31).contains(b))
                && !(a == 192 && (b == 168 || (b == 0 && (c == 0 || c == 2)) || (b == 88 && c == 99)))
                && !(a == 198 && (b == 18 || b == 19 || (b == 51 && c == 100)))
                && !(a == 203 && b == 0 && c == 113)
        }
        guard let ip = IPv6Address(address) else { return false }
        let bytes = Array(ip.rawValue)
        return (0x20...0x3f).contains(bytes[0])
            && !bytes.starts(with: [0x20, 0x02])
            && !bytes.starts(with: [0x20, 0x01, 0x0d, 0xb8])
            && !(bytes.starts(with: [0x20, 0x01]) && bytes[2] < 2)
            && !(bytes.starts(with: [0x3f, 0xff]) && bytes[2] < 0x10)
    }
}

extension KotoReaderNetwork {
    private static func address(_ pointer: UnsafePointer<sockaddr>?) -> String? {
        guard let pointer else { return nil }
        var host = [CChar](repeating: 0, count: Int(NI_MAXHOST))
        guard getnameinfo(pointer, socklen_t(pointer.pointee.sa_len), &host, socklen_t(host.count),
                          nil, 0, NI_NUMERICHOST) == 0 else { return nil }
        return String(decoding: host.prefix { $0 != 0 }.map { UInt8(bitPattern: $0) }, as: UTF8.self)
    }

    private static func resolve(_ host: String) throws -> NWEndpoint.Host {
        var interfaces: UnsafeMutablePointer<ifaddrs>?
        guard getifaddrs(&interfaces) == 0 else { throw URLError(.cannotFindHost) }
        defer { freeifaddrs(interfaces) }
        var local = Set<String>()
        var item = interfaces
        while let entry = item?.pointee {
            if let ip = address(entry.ifa_addr) { local.insert(ip) }
            item = entry.ifa_next
        }
        var hints = addrinfo()
        hints.ai_socktype = SOCK_STREAM
        var result: UnsafeMutablePointer<addrinfo>?
        guard getaddrinfo(host, nil, &hints, &result) == 0 else { throw URLError(.cannotFindHost) }
        defer { freeaddrinfo(result) }
        var current = result
        var endpoint: NWEndpoint.Host?
        while let entry = current?.pointee {
            guard let ip = address(entry.ai_addr), isPublic(ip), !local.contains(ip) else { throw URLError(.badURL) }
            if let v4 = IPv4Address(ip) { endpoint = .ipv4(v4) }
            else if let v6 = IPv6Address(ip), endpoint == nil { endpoint = .ipv6(v6) }
            current = entry.ai_next
        }
        guard let endpoint else { throw URLError(.cannotFindHost) }
        return endpoint
    }

    // A fresh pinned TCP connection per GET. System trust evaluation uses the
    // original hostname. No cookies, referrer, credentials or ambient headers.
    public static func download(_ initialURL: URL) async throws -> Data {
        try await fetch(initialURL, offset: nil).body
    }

    public static func preview(_ url: URL, accept: String?) async throws -> (data: Data, mimeType: String) {
        let result = try await fetch(url, offset: nil, accept: accept)
        return (result.body, result.mimeType)
    }

    public static func media(_ url: URL) async throws -> KotoMediaReader {
        try await KotoMediaReader.open { offset, _ in
            let result = try await fetch(url, offset: offset)
            return KotoMediaBlock(data: result.body, size: result.size, revision: result.revision)
        }
    }

    struct Response {
        var body: Data
        var mimeType = "application/octet-stream"
        var redirect: URL?
        var size = 0
        var revision = ""
    }

    private static func fetch(_ initialURL: URL, offset: Int?, accept: String? = nil) async throws -> Response {
        var url = initialURL
        for _ in 0...5 {
            try Task.checkCancellation()
            guard let parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
                  let scheme = parts.scheme?.lowercased(), ["https", "http"].contains(scheme),
                  parts.user == nil, parts.password == nil, let name = url.host(),
                  let port = UInt16(exactly: parts.port ?? (scheme == "https" ? 443 : 80)), port != 0
            else { throw URLError(.badURL) }
            let host = String(name.trimmingCharacters(in: CharacterSet(charactersIn: "[]")).lowercased())
            guard host.wholeMatch(of: /^[a-z0-9.:\-]+$/) != nil,
                  (host.contains(".") || IPv6Address(host) != nil),
                  !["localhost", "local", "internal", "lan", "home", "arpa"].contains(String(host.split(separator: ".").last ?? ""))
            else { throw URLError(.badURL) }
            let endpoint = try await Task.detached(priority: .utility) { try resolve(host) }.value
            try Task.checkCancellation()
            let tls = NWProtocolTLS.Options()
            sec_protocol_options_set_tls_server_name(tls.securityProtocolOptions, host)
            let params = NWParameters(tls: scheme == "https" ? tls : nil, tcp: NWProtocolTCP.Options())
            let connection = NWConnection(host: endpoint, port: NWEndpoint.Port(rawValue: port)!, using: params)
            let target = (parts.percentEncodedPath.isEmpty ? "/" : parts.percentEncodedPath)
                + (parts.percentEncodedQuery.map { "?" + $0 } ?? "")
            let authority = name + (parts.port.map { ":\($0)" } ?? "")
            let range = offset.map { "Range: bytes=\($0)-\($0 + KotoMediaReader.stride - 1)\r\n" } ?? ""
            var preferences = ""
            if let accept, accept.utf8.count <= 1024, accept.utf8.allSatisfy({ (32...126).contains($0) }) {
                preferences = "Accept: \(accept)\r\n"
            }
            let get = "GET \(target) HTTP/1.1\r\nHost: \(authority)\r\n\(range)\(preferences)Accept-Encoding: identity\r\nConnection: close\r\n\r\n"
            let bytes = try await exchange(connection, request: Data(get.utf8), limit: offset == nil ? 16 * 1024 * 1024 : 2 * KotoMediaReader.stride)
            let result = try response(bytes, base: url, offset: offset)
            guard let redirect = result.redirect else { return result }
            url = redirect
        }
        throw URLError(.httpTooManyRedirects)
    }

    private static func exchange(_ connection: NWConnection, request: Data, limit: Int) async throws -> Data {
        let queue = DispatchQueue.global(qos: .utility)
        let deadline = DispatchWorkItem { connection.cancel() }
        queue.asyncAfter(deadline: .now() + 20, execute: deadline)
        defer { deadline.cancel(); connection.cancel() }
        return try await withTaskCancellationHandler {
            connection.start(queue: queue)
            try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
                connection.send(content: request, completion: .contentProcessed { error in
                    if let error { continuation.resume(throwing: error) }
                    else { continuation.resume() }
                })
            }
            var data = Data()
            while true {
                let (part, done): (Data, Bool) = try await withCheckedThrowingContinuation { continuation in
                    connection.receive(minimumIncompleteLength: 1, maximumLength: 64 * 1024) { bytes, _, done, error in
                        if let error { continuation.resume(throwing: error) }
                        else { continuation.resume(returning: (bytes ?? Data(), done)) }
                    }
                }
                data.append(part)
                guard data.count <= limit else { throw URLError(.dataLengthExceedsMaximum) }
                if done { return data }
            }
        } onCancel: { connection.cancel() }
    }

    static func response(_ bytes: Data, base: URL, offset: Int? = nil) throws -> Response {
        let invalid = URLError(.badServerResponse)
        guard let end = bytes.prefix(65536).range(of: Data("\r\n\r\n".utf8)) else { throw invalid }
        let headers = String(decoding: bytes[..<end.lowerBound], as: UTF8.self).components(separatedBy: "\r\n")
        guard let line = headers.first, line.hasPrefix("HTTP/1."),
              let status = line.split(separator: " ").dropFirst().first.flatMap({ Int($0) }) else { throw invalid }
        func field(_ key: String) -> String? {
            headers.first { $0.lowercased().hasPrefix(key + ":") }
                .map { String($0.dropFirst(key.count + 1)).trimmingCharacters(in: .whitespaces) }
        }
        if [301, 302, 303, 307, 308].contains(status), let next = field("location"),
           let url = URL(string: next, relativeTo: base)?.absoluteURL { return Response(body: Data(), redirect: url) }
        guard status == 200 || (offset != nil && status == 206) else { throw invalid }
        func checked(_ body: Data) throws -> Response {
            guard let offset else {
                let type = field("content-type")?.prefix { $0 != ";" }.trimmingCharacters(in: .whitespaces).lowercased()
                guard let type, type.wholeMatch(of: /[a-z0-9.+_-]+\/[a-z0-9.+_-]+/) != nil else { return Response(body: body) }
                return Response(body: body, mimeType: type)
            }
            let size: Int
            if status == 206 {
                guard let header = field("content-range"), let total = header.split(separator: "/").last.flatMap({ Int($0) }),
                      total > offset, total <= Int.max - KotoMediaReader.stride, !body.isEmpty,
                      header == "bytes \(offset)-\(offset + body.count - 1)/\(total)" else { throw invalid }
                size = total
            } else {
                guard offset == 0, body.count <= KotoMediaReader.stride else { throw invalid }
                size = body.count
            }
            return Response(body: body, size: size, revision: field("etag") ?? field("last-modified") ?? "length-\(size)")
        }
        var rest = bytes[end.upperBound...]
        guard field("transfer-encoding")?.lowercased() == "chunked" else {
            if let length = field("content-length"), Int(length) != rest.count { throw invalid }
            return try checked(Data(rest))
        }
        var body = Data()
        let newline = Data("\r\n".utf8)
        while let end = rest.prefix(1024).range(of: newline) {
            let line = String(decoding: rest[..<end.lowerBound], as: UTF8.self)
            guard let size = Int(line.prefix { $0 != ";" }, radix: 16), size >= 0 else { throw invalid }
            rest = rest[end.upperBound...]
            guard size <= rest.count - 2, rest.dropFirst(size).starts(with: newline) else { throw invalid }
            if size == 0 { return try checked(body) }
            body.append(rest.prefix(size))
            rest = rest.dropFirst(size + 2)
        }
        throw invalid
    }
}
