import Darwin
import Foundation

public enum KotoTerminalLink {
    /// A browser on this Mac cannot resolve a remote machine's loopback address.
    public static func canOpen(_ url: URL, isLocal: Bool) -> Bool {
        guard let scheme = url.scheme?.lowercased(), ["http", "https"].contains(scheme),
              let rawHost = url.host(percentEncoded: false), !rawHost.isEmpty else { return false }
        if isLocal { return true }
        let host = rawHost.lowercased().trimmingCharacters(in: CharacterSet(charactersIn: "[]."))
        guard !host.isEmpty, host != "localhost", !host.hasSuffix(".localhost") else { return false }

        var ipv4 = in_addr()
        if inet_aton(host, &ipv4) != 0 {
            let first = UInt32(bigEndian: ipv4.s_addr) >> 24
            return first != 127 && first != 0
        }
        guard host.contains(":") else { return true }
        var ipv6 = in6_addr()
        guard inet_pton(AF_INET6, host, &ipv6) == 1 else { return false }
        return withUnsafeBytes(of: ipv6) { bytes in
            guard bytes.prefix(10).allSatisfy({ $0 == 0 }) else { return true }
            // Reject unspecified, loopback, and equivalent IPv4-compatible / mapped addresses.
            guard (bytes[10] == 0 && bytes[11] == 0) || (bytes[10] == 255 && bytes[11] == 255) else { return true }
            return bytes[12] != 0 && bytes[12] != 127
        }
    }
}
