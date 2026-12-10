import Foundation
import KotoProtocol

public enum PtyBinaryFrame: Sendable, Equatable {
    case data(ptyId: String, payload: Data)
    case credit(ptyId: String, creditBytes: UInt32)
    case close(ptyId: String, error: KotoError?)

    public var ptyId: String {
        switch self {
        case .data(let ptyId, _), .credit(let ptyId, _), .close(let ptyId, _):
            return ptyId
        }
    }

    public var streamId: String {
        "pty:\(ptyId)"
    }
}

public enum PtyBinaryFrameCodec {
    public static let version: UInt8 = UInt8(KotoProtocolMetadata.protocolVersion)
    public static let maxBinaryFrameBytes: Int = 4 * 1024 * 1024
    public static let maxStreamIdBytes: Int = 256
    public static let headerFixedBytes: Int = 4
    public static let defaultInitialCreditBytes: UInt32 = 256 * 1024
    public static let defaultCreditReplenishThreshold: UInt32 = 128 * 1024
    public static let defaultMaxChunkBytes: Int = 16 * 1024

    private enum KindByte: UInt8 {
        case data = 0x00
        case credit = 0x01
        case close = 0x02
    }

    public static func parsePtyId(from channel: String) -> String? {
        guard channel.hasPrefix("pty:") else { return nil }
        let ptyId = String(channel.dropFirst(4))
        return ptyId.isEmpty ? nil : ptyId
    }

    public static func encodeData(ptyId: String, payload: Data) throws -> Data {
        try encode(ptyId: ptyId, kind: .data, payload: payload)
    }

    public static func encodeCredit(ptyId: String, creditBytes: UInt32) throws -> Data {
        guard creditBytes > 0 else {
            throw KotoCoreError.encodingFailed("PTY creditBytes must be > 0")
        }
        var bigEndian = creditBytes.bigEndian
        let payload = withUnsafeBytes(of: &bigEndian) { Data($0) }
        return try encode(ptyId: ptyId, kind: .credit, payload: payload)
    }

    public static func encodeClose(ptyId: String, error: KotoError? = nil) throws -> Data {
        let payload: Data
        if let error {
            do {
                payload = try JSONEncoder().encode(error)
            } catch {
                throw KotoCoreError.encodingFailed("Failed to encode PTY close error: \(error)")
            }
        } else {
            payload = Data()
        }
        return try encode(ptyId: ptyId, kind: .close, payload: payload)
    }

    public static func decode(_ frame: Data) throws -> PtyBinaryFrame {
        guard frame.count <= maxBinaryFrameBytes else {
            throw KotoCoreError.decodingFailed(
                "Binary PTY frame exceeds max size (\(frame.count) > \(maxBinaryFrameBytes))"
            )
        }
        guard frame.count >= headerFixedBytes else {
            throw KotoCoreError.decodingFailed("Binary PTY frame too short (\(frame.count) bytes)")
        }

        let start = frame.startIndex
        let frameVersion = frame[start]
        guard frameVersion == version else {
            throw KotoCoreError.decodingFailed("Unsupported binary PTY frame version: \(frameVersion)")
        }

        guard let kind = KindByte(rawValue: frame[start + 1]) else {
            throw KotoCoreError.decodingFailed("Unknown binary PTY frame kind: \(frame[start + 1])")
        }

        let streamIdLen = Int(UInt16(frame[start + 2]) << 8 | UInt16(frame[start + 3]))
        let payloadOffset = headerFixedBytes + streamIdLen
        guard streamIdLen > 0, streamIdLen <= maxStreamIdBytes, payloadOffset <= frame.count else {
            throw KotoCoreError.decodingFailed("Malformed binary PTY frame streamId length: \(streamIdLen)")
        }

        let streamIdData = frame[(start + headerFixedBytes)..<(start + payloadOffset)]
        guard let streamId = String(data: streamIdData, encoding: .utf8) else {
            throw KotoCoreError.decodingFailed("Invalid UTF-8 streamId in binary PTY frame")
        }
        guard let ptyId = parsePtyId(from: streamId) else {
            throw KotoCoreError.decodingFailed(
                "Binary PTY frame streamId must have format 'pty:<non-empty>', got '\(streamId)'"
            )
        }

        let payload = Data(frame[(start + payloadOffset)..<frame.endIndex])

        switch kind {
        case .data:
            return .data(ptyId: ptyId, payload: payload)
        case .credit:
            guard payload.count == 4 else {
                throw KotoCoreError.decodingFailed(
                    "Binary PTY CREDIT payload must be 4 bytes, got \(payload.count)"
                )
            }
            let pStart = payload.startIndex
            let creditBytes: UInt32 =
                (UInt32(payload[pStart]) << 24) |
                (UInt32(payload[pStart + 1]) << 16) |
                (UInt32(payload[pStart + 2]) << 8) |
                UInt32(payload[pStart + 3])
            guard creditBytes > 0 else {
                throw KotoCoreError.decodingFailed("Binary PTY CREDIT creditBytes must be > 0")
            }
            return .credit(ptyId: ptyId, creditBytes: creditBytes)
        case .close:
            if payload.isEmpty {
                return .close(ptyId: ptyId, error: nil)
            }
            do {
                let decoded = try JSONDecoder().decode(KotoError.self, from: payload)
                return .close(ptyId: ptyId, error: decoded)
            } catch {
                throw KotoCoreError.decodingFailed("Malformed error payload in binary PTY CLOSE frame: \(error)")
            }
        }
    }

    private static func encode(ptyId: String, kind: KindByte, payload: Data) throws -> Data {
        guard !ptyId.isEmpty else {
            throw KotoCoreError.encodingFailed("PTY ptyId must be non-empty")
        }
        let streamId = "pty:\(ptyId)"
        let streamIdBytes = Data(streamId.utf8)
        guard !streamIdBytes.isEmpty, streamIdBytes.count <= maxStreamIdBytes else {
            throw KotoCoreError.encodingFailed("PTY streamId byte length out of bounds: \(streamIdBytes.count)")
        }

        let totalBytes = headerFixedBytes + streamIdBytes.count + payload.count
        guard totalBytes <= maxBinaryFrameBytes else {
            throw KotoCoreError.encodingFailed(
                "Binary PTY frame exceeds max size (\(totalBytes) > \(maxBinaryFrameBytes))"
            )
        }

        var out = Data(capacity: totalBytes)
        out.append(version)
        out.append(kind.rawValue)
        let len = UInt16(streamIdBytes.count)
        out.append(UInt8((len >> 8) & 0xFF))
        out.append(UInt8(len & 0xFF))
        out.append(streamIdBytes)
        out.append(payload)
        return out
    }
}
