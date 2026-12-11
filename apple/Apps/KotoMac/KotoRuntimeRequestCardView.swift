import KotoDesign
import KotoProtocol
import SwiftUI

/// Solid-surface inline card for pending `KotoRuntimeRequest` approvals and structured elicitations.
/// Never optimistically removes itself; waits for authoritative Machine CAS convergence.
struct KotoRuntimeRequestCardView: View {
    let request: KotoRuntimeRequest
    let isReadOnly: Bool
    let isSubmitting: Bool
    let onRespond: (
        _ decision: KotoRuntimeRequestDecision,
        _ optionId: String?,
        _ responsePayload: [String: KotoJSONValue]?
    ) -> Void

    @State private var selectedOptionId: String?
    @State private var freeTextResponse: String = ""

    private var isDisabled: Bool {
        isReadOnly || isSubmitting
    }

    var body: some View {
        VStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.md) {
            headerRow

            if let message = request.message, !message.isEmpty {
                Text(message)
                    .font(KotoDesignTokens.Typography.bodyCompact)
                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                    .textSelection(.enabled)
            }

            if let toolCall = request.toolCall {
                KotoToolCallDisclosure(toolCall: toolCall, initiallyExpanded: false)
            }

            switch request.kind {
            case .elicitation:
                elicitationControls
            case .permission, .unknown:
                permissionControls
            }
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

    // MARK: - Header

    private var headerRow: some View {
        HStack(alignment: .top, spacing: KotoDesignTokens.Spacing.sm) {
            Image(systemName: request.kind == .elicitation ? "questionmark.bubble.fill" : "shield.lefthalf.filled")
                .font(.system(size: 13, weight: .semibold))
                .foregroundStyle(KotoDesignTokens.Colors.statusAttention)
                .padding(.top, 1)
            Text(request.title)
                .font(KotoDesignTokens.Typography.rowTitle)
                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 4)
            if isSubmitting {
                ProgressView()
                    .controlSize(.mini)
            }
            Text(request.kind == .elicitation ? "Runtime Request · 追问" : "Runtime Request · 审批")
                .font(KotoDesignTokens.Typography.monoCaption)
                .foregroundStyle(KotoDesignTokens.Colors.statusAttention)
                .fixedSize()
        }
    }

    // MARK: - Permission Actions

    private var permissionControls: some View {
        KotoFlowLayout(
            horizontalSpacing: KotoDesignTokens.Spacing.sm,
            verticalSpacing: KotoDesignTokens.Spacing.xs
        ) {
            actionButton("允许本次", tint: KotoDesignTokens.accentColor, filled: true) {
                onRespond(.accept, matchingOptionId(for: .accept), nil)
            }
            actionButton("本次会话允许", tint: KotoDesignTokens.accentColor, filled: false) {
                onRespond(.acceptForSession, matchingOptionId(for: .acceptForSession), nil)
            }
            actionButton("始终允许", tint: KotoDesignTokens.Colors.statusOnline, filled: false) {
                onRespond(.acceptAlways, matchingOptionId(for: .acceptAlways), nil)
            }
            actionButton("拒绝", tint: KotoDesignTokens.Colors.statusDanger, filled: false) {
                onRespond(.decline, matchingOptionId(for: .decline), nil)
            }
        }
        .disabled(isDisabled)
    }

    private func matchingOptionId(for decision: KotoRuntimeRequestDecision) -> String? {
        if let directMatch = request.options.first(where: { $0.decision == decision }) {
            return directMatch.optionId
        }
        switch decision {
        case .accept:
            return request.options.first(where: { $0.kind == "allow_once" })?.optionId
        case .acceptForSession:
            return request.options.first(where: { $0.kind == "allow_session" || $0.kind == "allow_for_session" })?.optionId
        case .acceptAlways:
            return request.options.first(where: { $0.kind == "allow_always" })?.optionId
        case .decline:
            return request.options.first(where: { $0.kind == "reject_once" || $0.kind == "reject_always" })?.optionId
        case .unknown:
            return nil
        }
    }

    // MARK: - Elicitation Controls (Option Selection + Free-Text Reply)

    private var elicitationControls: some View {
        VStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.sm) {
            if !request.options.isEmpty {
                KotoFlowLayout(
                    horizontalSpacing: KotoDesignTokens.Spacing.xs,
                    verticalSpacing: KotoDesignTokens.Spacing.xs
                ) {
                    ForEach(request.options, id: \.optionId) { option in
                        let isPicked = selectedOptionId == option.optionId
                        Button {
                            selectedOptionId = isPicked ? nil : option.optionId
                        } label: {
                            Text(option.name)
                                .font(KotoDesignTokens.Typography.caption)
                                .foregroundStyle(
                                    isPicked
                                        ? KotoDesignTokens.accentColor
                                        : KotoDesignTokens.Colors.textPrimary
                                )
                                .multilineTextAlignment(.leading)
                                .fixedSize(horizontal: false, vertical: true)
                                .padding(.horizontal, 10)
                                .padding(.vertical, 6)
                                .background(
                                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                                        .fill(
                                            isPicked
                                                ? KotoDesignTokens.Colors.surfaceSelected
                                                : KotoDesignTokens.Colors.surfaceSubtle
                                        )
                                )
                                .overlay(
                                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                                        .strokeBorder(
                                            isPicked ? KotoDesignTokens.accentColor : Color.clear,
                                            lineWidth: 1
                                        )
                                )
                        }
                        .buttonStyle(.plain)
                        .kotoPointerCursor(!isDisabled)
                    }
                }
                .disabled(isDisabled)
            }

            TextField("输入补充答复（可选）…", text: $freeTextResponse, axis: .vertical)
                .textFieldStyle(.plain)
                .font(KotoDesignTokens.Typography.bodyCompact)
                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                .lineLimit(1...4)
                .padding(.horizontal, 10)
                .padding(.vertical, 8)
                .background(
                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                        .fill(KotoDesignTokens.Colors.surfaceSubtle)
                )
                .disabled(isDisabled)

            let trimmedText = freeTextResponse.trimmingCharacters(in: .whitespacesAndNewlines)
            let canSubmitAccept = !isDisabled && (selectedOptionId != nil || !trimmedText.isEmpty || request.options.isEmpty)

            KotoFlowLayout(
                horizontalSpacing: KotoDesignTokens.Spacing.sm,
                verticalSpacing: KotoDesignTokens.Spacing.xs
            ) {
                actionButton("提交回复", tint: KotoDesignTokens.accentColor, filled: true) {
                    var payload: [String: KotoJSONValue] = [:]
                    if let selectedOptionId {
                        payload["selectedOptionId"] = .string(selectedOptionId)
                    }
                    if !trimmedText.isEmpty {
                        payload["text"] = .string(trimmedText)
                    }
                    onRespond(
                        .accept,
                        selectedOptionId,
                        payload.isEmpty ? nil : payload
                    )
                }
                .disabled(!canSubmitAccept)

                actionButton("拒绝", tint: KotoDesignTokens.Colors.statusDanger, filled: false) {
                    onRespond(.decline, nil, nil)
                }
                .disabled(isDisabled)
            }
        }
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
        .kotoPointerCursor(!isDisabled)
    }
}
