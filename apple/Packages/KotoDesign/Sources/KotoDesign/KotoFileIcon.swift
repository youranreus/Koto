import ImageIO
import SwiftUI

/// Pure filename matching. Never resolves a workspace path against the client's filesystem.
private struct FileIcons: Decodable, Sendable {
    struct Variants: Decodable {
        let light: Data
        let dark: Data
    }

    let names: [String: String]
    let extensions: [String: String]
    let languages: [String: String]
    let images: [String: Variants]

    static let shared: Self? = {
        guard let url = Bundle.module.url(forResource: "file-icons", withExtension: "json"),
              let data = try? Data(contentsOf: url) else { return nil }
        return try? JSONDecoder().decode(Self.self, from: data)
    }()

    func token(path: String, language: String?) -> String {
        var name = path.split(omittingEmptySubsequences: false) { $0 == "/" || $0 == "\\" }.last?.lowercased() ?? ""
        // Workspace links retain their line range in the display path.
        if name.contains("#"), let lines = name.firstMatch(of: /#l[0-9]+(?:-l?[0-9]+)?$/) {
            name.removeSubrange(lines.range)
        }
        if let token = names[name] { return token }
        var suffix = name[...]
        while let dot = suffix.firstIndex(of: ".") {
            suffix = suffix[suffix.index(after: dot)...]
            if let token = extensions[String(suffix)] { return token }
        }
        if name.hasPrefix("dockerfile.") { return "docker" }
        guard let hint = language?.lowercased() else { return "default" }
        let key = languages[hint] ?? hint
        return extensions[key] ?? (images[key] == nil ? "default" : key)
    }
}

public struct KotoFileIcon: View {
    @Environment(\.colorScheme) private var scheme
    private let path: String
    private let language: String?
    private let size: CGFloat

    public init(path: String, language: String? = nil, size: CGFloat = KotoDesignTokens.Icon.Size.base) {
        self.path = path
        self.language = language
        self.size = size
    }

    nonisolated public static func token(path: String, language: String? = nil) -> String {
        FileIcons.shared?.token(path: path, language: language) ?? "default"
    }

    // Bounded by the set of bundled tokens and two appearances, independent of workspace size.
    private static var cache: [String: CGImage] = [:]

    static func image(path: String, language: String? = nil, dark: Bool) -> CGImage? {
        let token = token(path: path, language: language)
        let key = dark ? token + ".dark" : token
        if let cached = cache[key] { return cached }
        guard let variants = FileIcons.shared?.images[token],
              let source = CGImageSourceCreateWithData((dark ? variants.dark : variants.light) as CFData, nil),
              let image = CGImageSourceCreateImageAtIndex(source, 0, nil) else { return nil }
        cache[key] = image
        return image
    }

    public var body: some View {
        Group {
            if path.hasSuffix("/") {
                KotoIcon(.folder, size: size, color: KotoDesignTokens.Colors.iconSecondary)
            } else if let image = Self.image(path: path, language: language, dark: scheme == .dark) {
                Image(decorative: image, scale: 3).renderingMode(.original).resizable()
            } else {
                KotoIcon(.file, size: size)
            }
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}
