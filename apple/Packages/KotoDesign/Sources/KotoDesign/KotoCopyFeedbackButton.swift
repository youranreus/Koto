import SwiftUI
#if canImport(AppKit)
import AppKit
#elseif canImport(UIKit)
import UIKit
#endif

/// Bounded vertical container that fits short content without expanding and enables internal
/// vertical scrolling once content exceeds `maxHeight` (default 260pt).
public struct KotoMaxHeightScrollView<Content: View>: View {
    private let maxHeight: CGFloat
    private let content: Content

    public init(maxHeight: CGFloat = 260, @ViewBuilder content: () -> Content) {
        self.maxHeight = maxHeight
        self.content = content()
    }

    public var body: some View {
        ViewThatFits(in: .vertical) {
            content
                .frame(maxWidth: .infinity, alignment: .leading)

            ScrollView(.vertical, showsIndicators: true) {
                content
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            .frame(height: maxHeight)
        }
        .frame(maxHeight: maxHeight)
    }
}

public extension EnvironmentValues {
    @Entry var kotoCopyFeedback: (@MainActor () -> Void)? = nil
}

/// Use the host's feedback surface when provided.
public struct KotoCopyFeedbackButton: View {
    private let label: String?
    private let copiedLabel: String
    private let helpText: String
    private let onCopy: () -> Void
    private let onCopiedStateChange: ((Bool) -> Void)?

    @Environment(\.kotoCopyFeedback) private var copyFeedback
    @State private var isCopied = false
    @State private var resetTask: Task<Void, Never>?

    public init(
        text: String,
        label: String? = nil,
        copiedLabel: String = "已复制",
        helpText: String = "复制",
        onCopiedStateChange: ((Bool) -> Void)? = nil
    ) {
        self.label = label
        self.copiedLabel = copiedLabel
        self.helpText = helpText
        self.onCopy = {
            Self.copyTextToPasteboard(text)
        }
        self.onCopiedStateChange = onCopiedStateChange
    }

    public init(
        label: String? = nil,
        copiedLabel: String = "已复制",
        helpText: String = "复制",
        onCopiedStateChange: ((Bool) -> Void)? = nil,
        action: @escaping () -> Void
    ) {
        self.label = label
        self.copiedLabel = copiedLabel
        self.helpText = helpText
        self.onCopy = action
        self.onCopiedStateChange = onCopiedStateChange
    }

    public var body: some View {
        Button {
            onCopy()
            triggerCopiedFeedback()
        } label: {
            HStack(spacing: 4) {
                KotoIcon(
                    isCopied ? .check : .copy,
                    trigger: isCopied,
                    size: KotoDesignTokens.Icon.Size.xs
                )
                if isCopied {
                    Text(copiedLabel)
                        .font(.system(size: 11, weight: .medium))
                } else if let label, !label.isEmpty {
                    Text(label)
                        .font(.system(size: 11, weight: .medium))
                }
            }
            .foregroundStyle(isCopied ? KotoDesignTokens.Colors.statusOnline : KotoDesignTokens.Colors.textSecondary)
            .padding(.horizontal, 6)
            .padding(.vertical, 3)
            .background(
                RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.sm, style: .continuous)
                    .fill(isCopied ? KotoDesignTokens.Colors.statusOnline.opacity(0.10) : Color.clear)
            )
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .kotoPointerCursor()
        .help(isCopied ? copiedLabel : helpText)
        .onDisappear {
            resetTask?.cancel()
            resetTask = nil
        }
    }

    private func triggerCopiedFeedback() {
        if let copyFeedback {
            copyFeedback()
            return
        }
        resetTask?.cancel()
        withAnimation(.easeInOut(duration: 0.14)) {
            isCopied = true
        }
        onCopiedStateChange?(true)
        resetTask = Task {
            try? await Task.sleep(for: .seconds(1.8))
            guard !Task.isCancelled else { return }
            withAnimation(.easeInOut(duration: 0.18)) {
                isCopied = false
            }
            onCopiedStateChange?(false)
        }
    }

    public static func copyTextToPasteboard(_ text: String) {
        #if canImport(AppKit)
        let pasteboard = NSPasteboard.general
        pasteboard.clearContents()
        pasteboard.setString(text, forType: .string)
        #elseif canImport(UIKit)
        UIPasteboard.general.string = text
        #endif
    }
}
