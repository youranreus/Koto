import Foundation
import Testing
@testable import KotoProtocol

private struct GoldenVectorsFile: Decodable {
    struct FrameVector: Decodable {
        let name: String
        let frame: KotoJSONValue
    }

    struct ErrorVector: Decodable {
        let name: String
        let error: KotoJSONValue
    }

    struct UnknownEnumVector: Decodable {
        let name: String
        let expectedUnknownRole: String?
        let expectedUnknownErrorCode: String?
        let frame: KotoJSONValue
    }

    let frames: [FrameVector]
    let errors: [ErrorVector]
    let unknownEnumVectors: [UnknownEnumVector]
}

private func findFixtureURL(startingAt filePath: String) throws -> URL {
    var dir = URL(fileURLWithPath: filePath).deletingLastPathComponent()
    let fileManager = FileManager.default
    while dir.path != "/" {
        let candidate = dir
            .appendingPathComponent("packages")
            .appendingPathComponent("protocol")
            .appendingPathComponent("fixtures")
            .appendingPathComponent("golden-vectors.json")
        if fileManager.fileExists(atPath: candidate.path) {
            return candidate
        }
        dir = dir.deletingLastPathComponent()
    }
    throw CocoaError(.fileNoSuchFile)
}

private func loadGoldenVectors() throws -> GoldenVectorsFile {
    let fixtureURL = try findFixtureURL(startingAt: #filePath)
    let data = try Data(contentsOf: fixtureURL)
    return try JSONDecoder().decode(GoldenVectorsFile.self, from: data)
}

private func reencodeAsJSONValue<T: Encodable>(_ value: T) throws -> KotoJSONValue {
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.sortedKeys]
    let encoded = try encoder.encode(value)
    return try JSONDecoder().decode(KotoJSONValue.self, from: encoded)
}

@Test func helloFrameRoundTripsAndPreservesUnknownRole() throws {
    let original = KotoHelloFrame(
        role: .client,
        capabilities: ["stream-mux"]
    )
    let encoded = try JSONEncoder().encode(original)
    let decoded = try JSONDecoder().decode(KotoHelloFrame.self, from: encoded)
    #expect(decoded == original)
    #expect(KotoProtocolMetadata.protocolVersion == 1)

    let futurePayload = Data("""
    {"type":"hello","protocolVersion":1,"role":"future-role","capabilities":[]}
    """.utf8)
    let decodedFuture = try JSONDecoder().decode(KotoHelloFrame.self, from: futurePayload)
    #expect(decodedFuture.role == .unknown("future-role"))
}

@Test func goldenVectorFramesRoundTripLosslessly() throws {
    let vectors = try loadGoldenVectors()
    let encoder = JSONEncoder()
    let decoder = JSONDecoder()

    var seenKinds = Set<String>()

    for entry in vectors.frames {
        let rawData = try encoder.encode(entry.frame)
        let decoded = try decoder.decode(KotoWireFrame.self, from: rawData)
        let roundTripped = try reencodeAsJSONValue(decoded)
        #expect(roundTripped == entry.frame, "Frame golden vector \(entry.name) drifted on round-trip")

        switch decoded {
        case .hello:
            seenKinds.insert("hello")
        case .helloAck:
            seenKinds.insert("hello_ack")
        case .req:
            seenKinds.insert("req")
        case .res:
            seenKinds.insert("res")
        case .sub:
            seenKinds.insert("sub")
        case .unsub:
            seenKinds.insert("unsub")
        case .event:
            seenKinds.insert("event")
        case .ephemeral:
            seenKinds.insert("ephemeral")
        }
    }

    #expect(seenKinds == ["hello", "hello_ack", "req", "res", "sub", "unsub", "event", "ephemeral"])
}

@Test func goldenVectorErrorsRoundTripLosslessly() throws {
    let vectors = try loadGoldenVectors()
    let encoder = JSONEncoder()
    let decoder = JSONDecoder()

    for entry in vectors.errors {
        let rawData = try encoder.encode(entry.error)
        let decoded = try decoder.decode(KotoError.self, from: rawData)
        let roundTripped = try reencodeAsJSONValue(decoded)
        #expect(roundTripped == entry.error, "Error golden vector \(entry.name) drifted on round-trip")
    }
}

@Test func goldenVectorUnknownEnumsFallbackAndRoundTripLosslessly() throws {
    let vectors = try loadGoldenVectors()
    let encoder = JSONEncoder()
    let decoder = JSONDecoder()

    for entry in vectors.unknownEnumVectors {
        let rawData = try encoder.encode(entry.frame)
        let decoded = try decoder.decode(KotoWireFrame.self, from: rawData)

        switch decoded {
        case .hello(let frame):
            if let expectedRole = entry.expectedUnknownRole {
                #expect(frame.role == .unknown(expectedRole))
            }
        case .helloAck(let frame):
            if let expectedRole = entry.expectedUnknownRole {
                #expect(frame.role == .unknown(expectedRole))
            }
            if let expectedCode = entry.expectedUnknownErrorCode {
                #expect(frame.error?.code == .unknown(expectedCode))
            }
        case .res(let frame):
            if let expectedCode = entry.expectedUnknownErrorCode {
                #expect(frame.error?.code == .unknown(expectedCode))
            }
        default:
            Issue.record("Unexpected frame variant for unknown enum vector \(entry.name)")
        }

        let roundTripped = try reencodeAsJSONValue(decoded)
        #expect(
            roundTripped == entry.frame,
            "Unknown enum golden vector \(entry.name) failed lossless round-trip"
        )
    }

    // Also verify KotoEnrollRole open enum fallback
    let unknownEnrollData = Data("\"future-enroll-role\"".utf8)
    let decodedEnroll = try decoder.decode(KotoEnrollRole.self, from: unknownEnrollData)
    #expect(decodedEnroll == .unknown("future-enroll-role"))
    let reencodedEnroll = try encoder.encode(decodedEnroll)
    #expect(reencodedEnroll == unknownEnrollData)
}
