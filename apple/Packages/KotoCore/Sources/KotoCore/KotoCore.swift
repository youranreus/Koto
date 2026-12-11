import Foundation
import KotoProtocol

public struct KotoClientBootstrap: Sendable, Equatable {
    public let helloFrame: KotoHelloFrame

    public init(capabilities: [String] = ["stream-mux", "local-loopback"]) {
        self.helloFrame = KotoHelloFrame(
            role: .client,
            capabilities: capabilities
        )
    }
}

public enum KotoCoreError: Error, Sendable, Equatable, LocalizedError {
    case wire(KotoError)
    case protocolIncompatible(KotoError)
    case hubUnauthorized(KotoError)
    case readOnlyDisconnected
    case invalidLoopbackDiscovery(String)
    case discoveryNotFound(String)
    case hubNotConfigured(String)
    case invalidHubEndpoint(String)
    case invalidEnrollURI(String)
    case invalidEnrollRole(expected: KotoEnrollRole, actual: KotoEnrollRole)
    case credentialStorageFailed(String)
    case transportClosed(String)
    case decodingFailed(String)
    case encodingFailed(String)
    case timeout(String)

    public var errorDescription: String? {
        switch self {
        case .wire(let err):
            return "\(err.code): \(err.message)"
        case .protocolIncompatible(let err):
            return "Protocol incompatible: \(err.message)"
        case .hubUnauthorized(let err):
            return "Hub unauthorized: \(err.message)"
        case .readOnlyDisconnected:
            return "Client is disconnected and in read-only mode"
        case .invalidLoopbackDiscovery(let detail):
            return "Invalid local daemon discovery: \(detail)"
        case .discoveryNotFound(let path):
            return "Local daemon discovery file not found at \(path)"
        case .hubNotConfigured(let detail):
            return "Hub endpoint is not configured: \(detail)"
        case .invalidHubEndpoint(let detail):
            return "Invalid Hub endpoint: \(detail)"
        case .invalidEnrollURI(let detail):
            return "Invalid koto://enroll URI: \(detail)"
        case .invalidEnrollRole(let expected, let actual):
            return "Invalid enroll role: expected \(expected), got \(actual)"
        case .credentialStorageFailed(let detail):
            return "Credential storage error: \(detail)"
        case .transportClosed(let detail):
            return "Transport closed: \(detail)"
        case .decodingFailed(let detail):
            return "Failed to decode protocol payload: \(detail)"
        case .encodingFailed(let detail):
            return "Failed to encode protocol payload: \(detail)"
        case .timeout(let detail):
            return "Operation timed out: \(detail)"
        }
    }

    public var kotoError: KotoError? {
        switch self {
        case .wire(let err), .protocolIncompatible(let err), .hubUnauthorized(let err):
            return err
        default:
            return nil
        }
    }
}

public enum KotoJSONCodec {
    public static func encodeToObject<T: Encodable>(_ value: T) throws -> [String: KotoJSONValue] {
        let jsonValue = try encodeToValue(value)
        guard case .object(let dict) = jsonValue else {
            throw KotoCoreError.encodingFailed("Expected JSON object when encoding \(T.self)")
        }
        return dict
    }

    public static func encodeToValue<T: Encodable>(_ value: T) throws -> KotoJSONValue {
        do {
            let data = try JSONEncoder().encode(value)
            return try JSONDecoder().decode(KotoJSONValue.self, from: data)
        } catch {
            throw KotoCoreError.encodingFailed("Failed encoding \(T.self): \(error)")
        }
    }

    public static func decode<T: Decodable>(_ type: T.Type, from object: [String: KotoJSONValue]) throws -> T {
        try decode(type, from: KotoJSONValue.object(object))
    }

    public static func decode<T: Decodable>(_ type: T.Type, from value: KotoJSONValue) throws -> T {
        do {
            let data = try JSONEncoder().encode(value)
            return try JSONDecoder().decode(T.self, from: data)
        } catch {
            throw KotoCoreError.decodingFailed("Failed decoding \(T.self): \(error)")
        }
    }
}
