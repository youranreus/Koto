import KotoProtocol

public struct KotoClientBootstrap: Sendable, Equatable {
    public let helloFrame: KotoHelloFrame

    public init(capabilities: [String] = ["stream-mux"]) {
        self.helloFrame = KotoHelloFrame(
            role: .client,
            capabilities: capabilities
        )
    }
}
