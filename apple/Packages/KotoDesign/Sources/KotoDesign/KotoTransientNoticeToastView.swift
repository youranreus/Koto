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
        HStack(spacing: KotoDesignTokens.Spacing.sm) {
            Image(systemName: "info.circle.fill")
                .font(.system(size: 12, weight: .semibold))
                .foregroundStyle(KotoDesignTokens.accentColor)
            Text(notice.message)
                .font(KotoDesignTokens.Typography.caption)
                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                .lineLimit(1)
            Button(action: onDismiss) {
                Image(systemName: "xmark")
                    .font(.system(size: 10, weight: .semibold))
                    .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
            }
            .buttonStyle(.plain)
            .kotoPointerCursor()
            .help("关闭提示")
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .kotoFloatingControlGlass(interactive: true)
        .task(id: notice) {
            try? await Task.sleep(for: autoDismissAfter)
            if !Task.isCancelled {
                onDismiss()
            }
        }
    }
}
