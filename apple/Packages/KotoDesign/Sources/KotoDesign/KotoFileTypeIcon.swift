import SwiftUI
#if canImport(AppKit)
import AppKit
#elseif canImport(UIKit)
import UIKit
#endif

/// Colored file-type ecosystem logos (aligned with Pierre / T3 Code file icon vocabulary).
/// External ecosystem brand layer — independent of Kubai Line UI icons, just like `harness-*` / `editor-*`.
public enum KotoFileTypeBadge: String, CaseIterable, Equatable, Hashable, Sendable {
    case swift
    case typescript
    case tsx
    case javascript
    case jsx
    case python
    case rust
    case go
    case ruby
    case java
    case kotlin
    case c
    case cpp
    case header
    case csharp
    case php
    case html
    case css
    case scss
    case json
    case yaml
    case toml
    case xml
    case markdown
    case shell
    case sql
    case graphql
    case vue
    case svelte
    case astro
    case dart
    case zig
    case lua
    case elixir
    case docker
    case makefile
    case packageSwift
    case cargo
    case packageJson
    case env
    case git

    /// Visual glyph & brand color descriptor for rendering a crisp 16pt colored file-type emblem.
    public struct VisualSpec: Equatable, Sendable {
        public let label: String
        public let backgroundRGB: UInt32
        public let foregroundRGB: UInt32
        public let accessibilityLabel: String

        public init(
            label: String,
            backgroundRGB: UInt32,
            foregroundRGB: UInt32,
            accessibilityLabel: String
        ) {
            self.label = label
            self.backgroundRGB = backgroundRGB
            self.foregroundRGB = foregroundRGB
            self.accessibilityLabel = accessibilityLabel
        }
    }

    private struct RawVisualSpec: Decodable {
        let label: String
        let backgroundHex: String
        let foregroundHex: String
        let accessibilityLabel: String
    }

    private static let loadedSpecs: [KotoFileTypeBadge: VisualSpec] = {
        guard let url = Bundle.module.url(forResource: "file-type-icons", withExtension: "json"),
              let data = try? Data(contentsOf: url),
              let decoded = try? JSONDecoder().decode([String: RawVisualSpec].self, from: data) else {
            return [:]
        }
        var table: [KotoFileTypeBadge: VisualSpec] = [:]
        table.reserveCapacity(decoded.count)
        for (key, raw) in decoded {
            guard let badge = KotoFileTypeBadge(rawValue: key),
                  let bg = parseHexRGB(raw.backgroundHex),
                  let fg = parseHexRGB(raw.foregroundHex) else {
                continue
            }
            table[badge] = VisualSpec(
                label: raw.label,
                backgroundRGB: bg,
                foregroundRGB: fg,
                accessibilityLabel: raw.accessibilityLabel
            )
        }
        return table
    }()

    private static func parseHexRGB(_ hex: String) -> UInt32? {
        let cleaned = hex.hasPrefix("#") ? String(hex.dropFirst()) : hex
        guard cleaned.count == 6 else { return nil }
        return UInt32(cleaned, radix: 16)
    }

    public var visualSpec: VisualSpec {
        if let spec = Self.loadedSpecs[self] {
            return spec
        }
        return VisualSpec(
            label: String(rawValue.prefix(2)).uppercased(),
            backgroundRGB: KotoGeneratedTokens.Text.secondary.light.rgb,
            foregroundRGB: KotoGeneratedTokens.Text.onPrimary.light.rgb,
            accessibilityLabel: rawValue
        )
    }
}

/// Resolved file-type icon kind: colored file-type logo or Kubai `line` fallback.
public enum KotoFileTypeIconKind: Equatable, Hashable, Sendable {
    case badge(KotoFileTypeBadge)
    case image
    case genericFile

    /// Fallback Kubai Line icon name when not rendered as a colored file-type badge.
    public var fallbackKubaiIcon: KotoIconName {
        switch self {
        case .badge:
            return .file
        case .image:
            return .image
        case .genericFile:
            return .file
        }
    }
}

/// Pure, deterministic resolver mapping workspace file paths/names to colored file-type badges or Kubai fallbacks.
public enum KotoFileTypeIconResolver: Sendable {
    public static let imageExtensions: Set<String> = [
        "png", "jpg", "jpeg", "gif", "webp", "bmp", "tiff", "tif", "heic", "heif", "avif", "ico",
    ]

    private static let extensionToBadge: [String: KotoFileTypeBadge] = [
        "swift": .swift,
        "ts": .typescript,
        "mts": .typescript,
        "cts": .typescript,
        "tsx": .tsx,
        "js": .javascript,
        "mjs": .javascript,
        "cjs": .javascript,
        "jsx": .jsx,
        "py": .python,
        "pyi": .python,
        "pyw": .python,
        "rs": .rust,
        "go": .go,
        "rb": .ruby,
        "rake": .ruby,
        "gemspec": .ruby,
        "java": .java,
        "kt": .kotlin,
        "kts": .kotlin,
        "c": .c,
        "cpp": .cpp,
        "cc": .cpp,
        "cxx": .cpp,
        "hpp": .cpp,
        "hh": .cpp,
        "hxx": .cpp,
        "h": .header,
        "cs": .csharp,
        "php": .php,
        "html": .html,
        "htm": .html,
        "css": .css,
        "scss": .scss,
        "sass": .scss,
        "less": .scss,
        "json": .json,
        "jsonc": .json,
        "json5": .json,
        "jsonl": .json,
        "yaml": .yaml,
        "yml": .yaml,
        "toml": .toml,
        "xml": .xml,
        "plist": .xml,
        "xcconfig": .xml,
        "svg": .xml,
        "md": .markdown,
        "mdx": .markdown,
        "markdown": .markdown,
        "sh": .shell,
        "zsh": .shell,
        "bash": .shell,
        "fish": .shell,
        "sql": .sql,
        "graphql": .graphql,
        "gql": .graphql,
        "vue": .vue,
        "svelte": .svelte,
        "astro": .astro,
        "dart": .dart,
        "zig": .zig,
        "lua": .lua,
        "ex": .elixir,
        "exs": .elixir,
        "mk": .makefile,
    ]

    public static func isImageExtension(_ ext: String) -> Bool {
        let normalized = ext.trimmingCharacters(in: CharacterSet(charactersIn: ".")).lowercased()
        return imageExtensions.contains(normalized)
    }

    public static func isImageFile(path: String) -> Bool {
        let filename = basename(of: path)
        let ext = fileExtension(of: filename)
        guard !ext.isEmpty else { return false }
        return isImageExtension(ext)
    }

    public static func resolve(path: String) -> KotoFileTypeIconKind {
        let filename = basename(of: path)
        return resolve(filename: filename, fileExtension: fileExtension(of: filename))
    }

    public static func resolve(filename: String, fileExtension rawExtension: String? = nil) -> KotoFileTypeIconKind {
        let lowerName = filename.lowercased()

        // 1. Special filenames take precedence
        if lowerName == "package.swift" {
            return .badge(.packageSwift)
        }
        if lowerName == "cargo.toml" || lowerName == "cargo.lock" {
            return .badge(.cargo)
        }
        if lowerName == "package.json" || lowerName == "package-lock.json" || lowerName == "pnpm-lock.yaml" {
            return .badge(.packageJson)
        }
        if lowerName == "dockerfile"
            || lowerName.hasPrefix("dockerfile.")
            || lowerName == ".dockerignore"
            || lowerName == "docker-compose.yml"
            || lowerName == "docker-compose.yaml"
            || lowerName == "compose.yml"
            || lowerName == "compose.yaml"
        {
            return .badge(.docker)
        }
        if lowerName == "makefile" || lowerName == "gnumakefile" {
            return .badge(.makefile)
        }
        if lowerName == ".env" || lowerName.hasPrefix(".env.") {
            return .badge(.env)
        }
        if lowerName == ".gitignore" || lowerName == ".gitattributes" || lowerName == ".gitmodules" {
            return .badge(.git)
        }

        // 2. Extension lookup
        let ext = (rawExtension ?? fileExtension(of: filename))
            .trimmingCharacters(in: CharacterSet(charactersIn: "."))
            .lowercased()

        if !ext.isEmpty {
            if isImageExtension(ext) {
                return .image
            }
            if let badge = extensionToBadge[ext] {
                return .badge(badge)
            }
        }

        return .genericFile
    }

    private static func basename(of path: String) -> String {
        let trimmed = path.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return "" }
        let parts = trimmed.split(whereSeparator: { $0 == "/" || $0 == "\\" })
        return parts.last.map(String.init) ?? trimmed
    }

    private static func fileExtension(of filename: String) -> String {
        guard let dotIndex = filename.lastIndex(of: "."), dotIndex > filename.startIndex else {
            return ""
        }
        let next = filename.index(after: dotIndex)
        guard next < filename.endIndex else { return "" }
        return String(filename[next...])
    }
}

/// SwiftUI view rendering a colored file-type logo or Kubai `line` fallback icon.
public struct KotoFileTypeIconView: View {
    private let kind: KotoFileTypeIconKind
    private let size: CGFloat

    public init(path: String, size: CGFloat = KotoDesignTokens.Icon.Size.base) {
        self.kind = KotoFileTypeIconResolver.resolve(path: path)
        self.size = size
    }

    public init(kind: KotoFileTypeIconKind, size: CGFloat = KotoDesignTokens.Icon.Size.base) {
        self.kind = kind
        self.size = size
    }

    public var body: some View {
        switch kind {
        case .badge(let badge):
            let spec = badge.visualSpec
            let cornerRadius = max(3, round(size * 0.24))
            let fontSize = spec.label.count == 1 ? size * 0.58 : size * 0.45
            ZStack {
                RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
                    .fill(KotoDesignTokens.Colors.hex(spec.backgroundRGB))
                Text(spec.label)
                    .font(.system(size: fontSize, weight: .bold, design: .rounded))
                    .foregroundStyle(KotoDesignTokens.Colors.hex(spec.foregroundRGB))
                    .minimumScaleFactor(0.7)
                    .lineLimit(1)
            }
            .frame(width: size, height: size)
            .accessibilityLabel(Text(spec.accessibilityLabel))
        case .image:
            KotoIcon(.image, size: size)
                .foregroundStyle(KotoDesignTokens.Colors.mentionFileText)
        case .genericFile:
            KotoIcon(.file, size: size)
                .foregroundStyle(KotoDesignTokens.Colors.iconSecondary)
        }
    }
}

#if canImport(AppKit)
/// Offscreen Retina renderer & cache for file-type icons used in `NSTextAttachment` inline chips.
@MainActor
public enum KotoFileTypeIconRenderer {
    private static var cache: [String: NSImage] = [:]

    public static func nsImage(
        for path: String,
        size: CGFloat = 14,
        fallbackTint: NSColor? = nil,
        scale: CGFloat = 2.0
    ) -> NSImage {
        nsImage(
            kind: KotoFileTypeIconResolver.resolve(path: path),
            size: size,
            fallbackTint: fallbackTint,
            scale: scale
        )
    }

    public static func nsImage(
        kind: KotoFileTypeIconKind,
        size: CGFloat = 14,
        fallbackTint: NSColor? = nil,
        scale: CGFloat = 2.0
    ) -> NSImage {
        switch kind {
        case .badge(let badge):
            let key = "badge|\(badge.rawValue)|\(size)|\(scale)"
            if let cached = cache[key] {
                return cached
            }
            let rendered = drawBadgeImage(badge.visualSpec, size: size, scale: scale)
            cache[key] = rendered
            return rendered
        case .image, .genericFile:
            let template = KotoIconImage.nsImage(
                kind.fallbackKubaiIcon,
                size: size,
                scale: scale
            )
            guard let fallbackTint else { return template }
            return tintTemplateImage(template, color: fallbackTint, size: size)
        }
    }

    private static func drawBadgeImage(
        _ spec: KotoFileTypeBadge.VisualSpec,
        size: CGFloat,
        scale: CGFloat
    ) -> NSImage {
        let pixelSize = NSSize(width: size, height: size)
        let image = NSImage(size: pixelSize)
        image.lockFocus()
        defer { image.unlockFocus() }

        let rect = NSRect(origin: .zero, size: pixelSize)
        let cornerRadius = max(2.5, round(size * 0.24 * scale) / scale)
        let bgColor = nsColor(fromRGB: spec.backgroundRGB)
        let fgColor = nsColor(fromRGB: spec.foregroundRGB)

        let path = NSBezierPath(roundedRect: rect, xRadius: cornerRadius, yRadius: cornerRadius)
        bgColor.setFill()
        path.fill()

        let fontSize = spec.label.count == 1 ? size * 0.58 : size * 0.46
        let font = NSFont.systemFont(ofSize: fontSize, weight: .bold)
        let attributes: [NSAttributedString.Key: Any] = [
            .font: font,
            .foregroundColor: fgColor,
        ]
        let text = spec.label as NSString
        let textSize = text.size(withAttributes: attributes)
        let textOrigin = NSPoint(
            x: (size - textSize.width) / 2.0,
            y: (size - textSize.height) / 2.0
        )
        text.draw(at: textOrigin, withAttributes: attributes)

        image.isTemplate = false
        return image
    }

    internal static func tintTemplateImage(_ template: NSImage, color: NSColor, size: CGFloat) -> NSImage {
        let image = NSImage(size: NSSize(width: size, height: size))
        image.lockFocus()
        defer { image.unlockFocus() }
        let rect = NSRect(x: 0, y: 0, width: size, height: size)
        template.draw(in: rect)
        color.set()
        rect.fill(using: .sourceAtop)
        image.isTemplate = false
        return image
    }

    private static func nsColor(fromRGB rgb: UInt32) -> NSColor {
        NSColor(
            srgbRed: CGFloat((rgb >> 16) & 255) / 255.0,
            green: CGFloat((rgb >> 8) & 255) / 255.0,
            blue: CGFloat(rgb & 255) / 255.0,
            alpha: 1.0
        )
    }
}
#endif
