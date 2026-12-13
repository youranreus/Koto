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

    public var visualSpec: VisualSpec {
        switch self {
        case .swift:
            return VisualSpec(label: "Sw", backgroundRGB: 0xF05138, foregroundRGB: 0xFFFFFF, accessibilityLabel: "Swift")
        case .typescript:
            return VisualSpec(label: "TS", backgroundRGB: 0x3178C6, foregroundRGB: 0xFFFFFF, accessibilityLabel: "TypeScript")
        case .tsx:
            return VisualSpec(label: "TX", backgroundRGB: 0x1D9BF0, foregroundRGB: 0xFFFFFF, accessibilityLabel: "TSX")
        case .javascript:
            return VisualSpec(label: "JS", backgroundRGB: 0xF7DF1E, foregroundRGB: 0x1C1C1C, accessibilityLabel: "JavaScript")
        case .jsx:
            return VisualSpec(label: "JX", backgroundRGB: 0x00B4D8, foregroundRGB: 0xFFFFFF, accessibilityLabel: "JSX")
        case .python:
            return VisualSpec(label: "Py", backgroundRGB: 0x3776AB, foregroundRGB: 0xFFD43B, accessibilityLabel: "Python")
        case .rust:
            return VisualSpec(label: "Rs", backgroundRGB: 0xCE422B, foregroundRGB: 0xFFFFFF, accessibilityLabel: "Rust")
        case .go:
            return VisualSpec(label: "Go", backgroundRGB: 0x00ADD8, foregroundRGB: 0xFFFFFF, accessibilityLabel: "Go")
        case .ruby:
            return VisualSpec(label: "Rb", backgroundRGB: 0xCC342D, foregroundRGB: 0xFFFFFF, accessibilityLabel: "Ruby")
        case .java:
            return VisualSpec(label: "Jv", backgroundRGB: 0xE76F00, foregroundRGB: 0xFFFFFF, accessibilityLabel: "Java")
        case .kotlin:
            return VisualSpec(label: "Kt", backgroundRGB: 0x7F52FF, foregroundRGB: 0xFFFFFF, accessibilityLabel: "Kotlin")
        case .c:
            return VisualSpec(label: "C", backgroundRGB: 0x5C6BC0, foregroundRGB: 0xFFFFFF, accessibilityLabel: "C")
        case .cpp:
            return VisualSpec(label: "C+", backgroundRGB: 0x00599C, foregroundRGB: 0xFFFFFF, accessibilityLabel: "C++")
        case .header:
            return VisualSpec(label: "H", backgroundRGB: 0x6D4C9E, foregroundRGB: 0xFFFFFF, accessibilityLabel: "Header")
        case .csharp:
            return VisualSpec(label: "C#", backgroundRGB: 0x68217A, foregroundRGB: 0xFFFFFF, accessibilityLabel: "C#")
        case .php:
            return VisualSpec(label: "P", backgroundRGB: 0x777BB4, foregroundRGB: 0xFFFFFF, accessibilityLabel: "PHP")
        case .html:
            return VisualSpec(label: "<>", backgroundRGB: 0xE34F26, foregroundRGB: 0xFFFFFF, accessibilityLabel: "HTML")
        case .css:
            return VisualSpec(label: "#", backgroundRGB: 0x264DE4, foregroundRGB: 0xFFFFFF, accessibilityLabel: "CSS")
        case .scss:
            return VisualSpec(label: "S", backgroundRGB: 0xCC6699, foregroundRGB: 0xFFFFFF, accessibilityLabel: "SCSS")
        case .json:
            return VisualSpec(label: "{}", backgroundRGB: 0xD99B00, foregroundRGB: 0xFFFFFF, accessibilityLabel: "JSON")
        case .yaml:
            return VisualSpec(label: "YM", backgroundRGB: 0xCB171E, foregroundRGB: 0xFFFFFF, accessibilityLabel: "YAML")
        case .toml:
            return VisualSpec(label: "TM", backgroundRGB: 0x9C4221, foregroundRGB: 0xFFFFFF, accessibilityLabel: "TOML")
        case .xml:
            return VisualSpec(label: "</", backgroundRGB: 0xE37933, foregroundRGB: 0xFFFFFF, accessibilityLabel: "XML")
        case .markdown:
            return VisualSpec(label: "M↓", backgroundRGB: 0x3B82F6, foregroundRGB: 0xFFFFFF, accessibilityLabel: "Markdown")
        case .shell:
            return VisualSpec(label: ">_", backgroundRGB: 0x2E8540, foregroundRGB: 0xFFFFFF, accessibilityLabel: "Shell")
        case .sql:
            return VisualSpec(label: "DB", backgroundRGB: 0x00758F, foregroundRGB: 0xFFFFFF, accessibilityLabel: "SQL")
        case .graphql:
            return VisualSpec(label: "GQ", backgroundRGB: 0xE10098, foregroundRGB: 0xFFFFFF, accessibilityLabel: "GraphQL")
        case .vue:
            return VisualSpec(label: "V", backgroundRGB: 0x41B883, foregroundRGB: 0xFFFFFF, accessibilityLabel: "Vue")
        case .svelte:
            return VisualSpec(label: "Sv", backgroundRGB: 0xFF3E00, foregroundRGB: 0xFFFFFF, accessibilityLabel: "Svelte")
        case .astro:
            return VisualSpec(label: "As", backgroundRGB: 0xFF5D01, foregroundRGB: 0xFFFFFF, accessibilityLabel: "Astro")
        case .dart:
            return VisualSpec(label: "Dt", backgroundRGB: 0x0175C2, foregroundRGB: 0xFFFFFF, accessibilityLabel: "Dart")
        case .zig:
            return VisualSpec(label: "Zg", backgroundRGB: 0xF7A41D, foregroundRGB: 0x1C1C1C, accessibilityLabel: "Zig")
        case .lua:
            return VisualSpec(label: "Lu", backgroundRGB: 0x000080, foregroundRGB: 0xFFFFFF, accessibilityLabel: "Lua")
        case .elixir:
            return VisualSpec(label: "Ex", backgroundRGB: 0x6E4A7E, foregroundRGB: 0xFFFFFF, accessibilityLabel: "Elixir")
        case .docker:
            return VisualSpec(label: "Dk", backgroundRGB: 0x2496ED, foregroundRGB: 0xFFFFFF, accessibilityLabel: "Docker")
        case .makefile:
            return VisualSpec(label: "Mk", backgroundRGB: 0x427819, foregroundRGB: 0xFFFFFF, accessibilityLabel: "Makefile")
        case .packageSwift:
            return VisualSpec(label: "SP", backgroundRGB: 0xF05138, foregroundRGB: 0xFFFFFF, accessibilityLabel: "Package.swift")
        case .cargo:
            return VisualSpec(label: "Cr", backgroundRGB: 0xDEA584, foregroundRGB: 0x1C1C1C, accessibilityLabel: "Cargo")
        case .packageJson:
            return VisualSpec(label: "Pk", backgroundRGB: 0x43A047, foregroundRGB: 0xFFFFFF, accessibilityLabel: "package.json")
        case .env:
            return VisualSpec(label: ".e", backgroundRGB: 0xEAB308, foregroundRGB: 0x1C1C1C, accessibilityLabel: "Env")
        case .git:
            return VisualSpec(label: "Gt", backgroundRGB: 0xF05032, foregroundRGB: 0xFFFFFF, accessibilityLabel: "Git")
        }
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

    private static func tintTemplateImage(_ template: NSImage, color: NSColor, size: CGFloat) -> NSImage {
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
            srgbRed: CGFloat((rgb >> 16) & 0xFF) / 255.0,
            green: CGFloat((rgb >> 8) & 0xFF) / 255.0,
            blue: CGFloat(rgb & 0xFF) / 255.0,
            alpha: 1.0
        )
    }
}
#endif
