import KotoCore
import SwiftUI

/// Shared floating transient notice toast pill for `KotoStore.lastNotice`.
/// Used across Coding Session and Mind canvases so multi-device convergence
/// and directory resync notices share identical styling and auto-dismiss behavior.
public struct KotoTransientNoticeToastView: View {
    private let notice: TransientNotice
    private let autoDismissAfter: Duration
    private let onDismiss: () -> Void

    public init(
        notice: TransientNotice,
        autoDismissAfter: Duration = .seconds(4),
        onDismiss: @escaping () -> Void
    ) {
        self.notice = notice
        self.autoDismissAfter = autoDismissAfter
        self.onDismiss = onDismiss
    }

    public var body: some View {
        KotoFeedbackPill(message: notice.message, onDismiss: onDismiss)
        .task(id: notice) {
            try? await Task.sleep(for: autoDismissAfter)
            if !Task.isCancelled {
                onDismiss()
            }
        }
    }
}

public struct KotoFeedbackPill: View {
    let message: String
    let onDismiss: (() -> Void)?

    public init(message: String, onDismiss: (() -> Void)? = nil) {
        self.message = message
        self.onDismiss = onDismiss
    }

    public var body: some View {
        HStack(spacing: 10) {
            KotoIcon(onDismiss == nil ? .circleCheck : .info, size: 20, variant: .fill,
                     color: KotoDesignTokens.accentColor)
                .accessibilityHidden(true)
            Text(message)
                .font(.body.weight(.medium))
                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.vertical, 12)
            if let onDismiss {
                Button(action: onDismiss) {
                    KotoIcon(.x, size: 16)
                        .frame(width: 44, height: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("关闭提示")
            }
        }
        .padding(.leading, 20)
        .padding(.trailing, onDismiss == nil ? 20 : 6)
        .frame(minHeight: 50)
        .kotoFloatingControlGlass(interactive: onDismiss != nil)
    }
}
