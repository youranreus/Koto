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
            let trimmed = err.message.trimmingCharacters(in: .whitespacesAndNewlines)
            return trimmed.isEmpty ? "服务请求失败（\(err.code)）" : trimmed
        case .protocolIncompatible(let err):
            let trimmed = err.message.trimmingCharacters(in: .whitespacesAndNewlines)
            return trimmed.isEmpty ? "协议版本不兼容，请更新客户端或服务端" : "协议版本不兼容：\(trimmed)"
        case .hubUnauthorized(let err):
            let trimmed = err.message.trimmingCharacters(in: .whitespacesAndNewlines)
            return trimmed.isEmpty ? "Hub 认证已失效，请重新配对" : "Hub 认证失败：\(trimmed)"
        case .readOnlyDisconnected:
            return "当前未连接，仅可只读浏览"
        case .invalidLoopbackDiscovery(let detail):
            return "本机后台服务配置异常：\(detail)"
        case .discoveryNotFound:
            return "未检测到本机后台服务，请先启动本机后台服务"
        case .hubNotConfigured(let detail):
            return "尚未配对 Hub：\(detail)"
        case .invalidHubEndpoint(let detail):
            return "Hub 地址无效：\(detail)"
        case .invalidEnrollURI(let detail):
            return "配对链接无效：\(detail)"
        case .invalidEnrollRole(let expected, let actual):
            let expectedLabel = expected == .client ? "客户端" : "设备"
            let actualLabel = actual == .client ? "客户端" : "设备"
            return "配对码角色不匹配：需要\(expectedLabel)配对码，当前为\(actualLabel)配对码"
        case .credentialStorageFailed(let detail):
            return "钥匙串凭据读写失败：\(detail)"
        case .transportClosed(let detail):
            return "连接已断开：\(detail)"
        case .decodingFailed(let detail):
            return "响应数据解析失败：\(detail)"
        case .encodingFailed(let detail):
            return "请求数据编码失败：\(detail)"
        case .timeout(let detail):
            return "操作超时：\(detail)"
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
