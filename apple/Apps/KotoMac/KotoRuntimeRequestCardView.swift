import KotoDesign
import KotoProtocol
import SwiftUI

/// Solid-surface inline card for pending `KotoRuntimeRequest` approvals.
/// Extracted as a clean seam for #28 rich runtime request and approval workflows.
struct KotoRuntimeRequestCardView: View {
    let request: KotoRuntimeRequest
    let isReadOnly: Bool
    let onRespond: (_ decision: KotoRuntimeRequestDecision, _ optionId: String?) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.md) {
            HStack(spacing: KotoDesignTokens.Spacing.sm) {
                Image(systemName: "shield.lefthalf.filled")
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(KotoDesignTokens.Colors.statusAttention)
                Text(request.title)
                    .font(KotoDesignTokens.Typography.rowTitle)
                    .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                Spacer(minLength: 0)
                Text("Runtime Request")
                    .font(KotoDesignTokens.Typography.monoCaption)
                    .foregroundStyle(KotoDesignTokens.Colors.statusAttention)
            }

            if let message = request.message, !message.isEmpty {
                Text(message)
                    .font(KotoDesignTokens.Typography.bodyCompact)
                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
            }

            if let toolCall = request.toolCall {
                KotoToolCallDisclosure(toolCall: toolCall, initiallyExpanded: false)
            }

            HStack(spacing: KotoDesignTokens.Spacing.sm) {
                if request.options.isEmpty {
                    actionButton("允许本次", tint: KotoDesignTokens.accentColor, filled: true) {
                        onRespond(.accept, nil)
                    }
                    actionButton("拒绝", tint: KotoDesignTokens.Colors.statusDanger, filled: false) {
                        onRespond(.decline, nil)
                    }
                } else {
                    ForEach(request.options, id: \.optionId) { option in
                        let decision = option.decision ?? .accept
                        let isDecline = decision == .decline
                        actionButton(
                            option.name,
                            tint: isDecline ? KotoDesignTokens.Colors.statusDanger : KotoDesignTokens.accentColor,
                            filled: !isDecline
                        ) {
                            onRespond(decision, option.optionId)
                        }
                    }
                }
            }
            .disabled(isReadOnly)
        }
        .padding(KotoDesignTokens.Spacing.lg)
        .background(
            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.xl, style: .continuous)
                .fill(KotoDesignTokens.Colors.surfaceElevated)
        )
        .overlay(
            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.xl, style: .continuous)
                .strokeBorder(KotoDesignTokens.Colors.statusAttention.opacity(0.35), lineWidth: 1)
        )
    }

    private func actionButton(
        _ title: String,
        tint: Color,
        filled: Bool,
        action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            Text(title)
                .font(KotoDesignTokens.Typography.caption)
                .foregroundStyle(filled ? .white : tint)
                .padding(.horizontal, 12)
                .padding(.vertical, 6)
                .background(
                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                        .fill(filled ? tint : tint.opacity(0.12))
                )
        }
        .buttonStyle(.plain)
    }
}
