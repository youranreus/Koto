import Foundation

public struct KotoDiffWebManifest: Codable, Sendable, Equatable {
    public let name: String
    public let bundleVersion: String
    public let entry: String
    public let offline: Bool
    public let renderer: String?
    public let assets: [String]
}

public enum KotoDiffWebBundle: Sendable {
    public static var resourcesDirectoryURL: URL? {
        Bundle.module.url(forResource: "Resources", withExtension: nil)
    }

    public static var indexHTMLURL: URL? {
        resourcesDirectoryURL?.appendingPathComponent("index.html")
    }

    public static var manifestURL: URL? {
        resourcesDirectoryURL?.appendingPathComponent("manifest.json")
    }

    public static func loadManifest() throws -> KotoDiffWebManifest {
        guard let url = manifestURL else {
            throw CocoaError(.fileNoSuchFile)
        }
        let data = try Data(contentsOf: url)
        return try JSONDecoder().decode(KotoDiffWebManifest.self, from: data)
    }
}

public enum KotoReaderBundle {
    public static var directoryURL: URL? {
        Bundle.module.url(forResource: "Reader", withExtension: nil)
    }
}
