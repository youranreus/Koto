import KotoCore
import KotoDesign
import KotoDiffWeb
import KotoProtocol
import SwiftUI

@main
struct KotoMacApp: App {
    private let bootstrap = KotoDesignTokens.defaultClientBootstrap()

    var body: some Scene {
        WindowGroup("Koto") {
            VStack(spacing: 12) {
                Text("Koto macOS Client")
                    .font(.title2.weight(.semibold))
                Text("Protocol v\(KotoProtocolMetadata.protocolVersion) • Role: \(String(describing: bootstrap.helloFrame.role))")
                    .foregroundStyle(.secondary)
                if let manifest = try? KotoDiffWebBundle.loadManifest() {
                    Text("Diff Island: \(manifest.bundleVersion)")
                        .font(.caption)
                        .foregroundStyle(KotoDesignTokens.accentColor)
                }
            }
            .padding(24)
            .frame(minWidth: 420, minHeight: 240)
        }
    }
}
