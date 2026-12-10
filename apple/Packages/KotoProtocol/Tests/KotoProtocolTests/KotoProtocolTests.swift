import Foundation
import Testing
@testable import KotoProtocol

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
