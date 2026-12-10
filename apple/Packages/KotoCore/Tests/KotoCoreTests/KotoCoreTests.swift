import KotoProtocol
import Testing
@testable import KotoCore

@Test func clientBootstrapProducesClientHelloFrame() {
    let bootstrap = KotoClientBootstrap(capabilities: ["stream-mux", "local-loopback"])
    #expect(bootstrap.helloFrame.role == .client)
    #expect(bootstrap.helloFrame.protocolVersion == KotoProtocolMetadata.protocolVersion)
    #expect(bootstrap.helloFrame.capabilities == ["stream-mux", "local-loopback"])
}
