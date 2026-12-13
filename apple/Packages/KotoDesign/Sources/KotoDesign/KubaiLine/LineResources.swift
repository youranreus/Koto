// Copyright (c) 2026 Kubai087 and the Kubai Icons contributors (MIT License)
// Adapted from KubaiIcons Swift Package (Resources.swift) for KotoDesign.

import Foundation

/// Decodes Koto's bundled raw-DEFLATE Kubai Line icon subset.
enum KubaiPackedResource {
    static func decode<T: Decodable>(_ name: String, as type: T.Type) -> T? {
        guard let url = Bundle.module.url(forResource: name, withExtension: "json.deflate"),
              let packed = try? Data(contentsOf: url),
              let data = try? (packed as NSData).decompressed(using: .zlib) as Data else {
            assertionFailure("KotoDesign: \(name).json.deflate is missing or unreadable")
            return nil
        }
        do {
            return try JSONDecoder().decode(type, from: data)
        } catch {
            assertionFailure("KotoDesign: \(name).json.deflate: \(error)")
            return nil
        }
    }
}

/// Any JSON value, for the line effects' settings, which differ from effect to effect.
enum KubaiJSONValue: Decodable, Sendable, Equatable {
    case number(Double), string(String), bool(Bool), array([KubaiJSONValue]), object([String: KubaiJSONValue]), null

    init(from decoder: Decoder) throws {
        let c = try decoder.singleValueContainer()
        if c.decodeNil() { self = .null }
        else if let b = try? c.decode(Bool.self) { self = .bool(b) }
        else if let n = try? c.decode(Double.self) { self = .number(n) }
        else if let s = try? c.decode(String.self) { self = .string(s) }
        else if let a = try? c.decode([KubaiJSONValue].self) { self = .array(a) }
        else { self = .object(try c.decode([String: KubaiJSONValue].self)) }
    }

    var number: Double? { if case .number(let n) = self { return n }; return nil }
    var string: String? { if case .string(let s) = self { return s }; return nil }
    var bool: Bool? { if case .bool(let b) = self { return b }; return nil }
    var array: [KubaiJSONValue]? { if case .array(let a) = self { return a }; return nil }
    var object: [String: KubaiJSONValue]? { if case .object(let o) = self { return o }; return nil }

    var numbers: [Double]? {
        if let n = number { return [n] }
        return array?.compactMap(\.number)
    }

    var truthy: Bool {
        switch self {
        case .null: return false
        case .bool(let b): return b
        case .number(let n): return n != 0 && !n.isNaN
        case .string(let s): return !s.isEmpty
        case .array, .object: return true
        }
    }
}
