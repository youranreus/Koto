import KotoCore
import KotoDesign
import KotoProtocol
import SwiftUI

/// Shared solid-surface `KotoRuntimeRequest` approval card for `KotoIOS`,
/// used both inline inside `KotoIOSCodingSessionDetailView` and stacked inside `KotoIOSApprovalSheetView`.
///
/// Strictly obeys:
/// - ADR-0004 / ADR-0008: Never optimistically removes itself; waits for authoritative Machine CAS.
/// - Issue #57: Displays full command/tool call + reason, supports `批准本次` (`accept`) / `本会话允许`
///   (`acceptForSession`) / `拒绝` (`decline`) with optional supplemental instruction, and disables
///   cleanly when Hub or target Machine is offline.
/// - §5.3: Solid opaque elevated card with 0.5-1pt border, zero Liquid Glass.
struct KotoIOSRuntimeRequestCardView: View {
    let request: KotoRuntimeRequest
    let contextTitle: String?
    let contextSubtitle: String?
    let harnessId: KotoHarnessId?
    let isTargetMachineOnline: Bool
    let isHubConnected: Bool
    let isSubmitting: Bool
    var isFocused: Bool = false
    let errorMessage: String?
    let onRespond: (
        _ decision: KotoRuntimeRequestDecision,
        _ selectedOptionId: String?,
        _ responsePayload: [String: KotoJSONValue]?
    ) -> Void
    let onJumpToSession: (() -> Void)?

    @State private var supplementalNote: String = ""
    @State private var selectedOptionId: String?
    @State private var showSupplementalInput: Bool = false

    private var isReadOnly: Bool {
        !isHubConnected || !isTargetMachineOnline
    }

    private var isDisabled: Bool {
        isReadOnly || isSubmitting
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if let contextTitle, !contextTitle.isEmpty {
                contextHeaderBar(title: contextTitle, subtitle: contextSubtitle)
            }

            // Title & Kind badge
            HStack(alignment: .top, spacing: 8) {
                KotoIcon(
                    request.kind == .elicitation ? .messageCircleQuestion : .hand,
                    size: KotoDesignTokens.Icon.Size.sm,
                    variant: .fill,
                    color: KotoDesignTokens.Colors.statusAttention
                )
                .padding(.top, 2)

                VStack(alignment: .leading, spacing: 2) {
                    Text(request.title)
                        .font(.system(size: 14, weight: .semibold))
                        .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                        .fixedSize(horizontal: false, vertical: true)
                    Text(request.kind == .elicitation ? "补充提问" : "权限请求")
                        .font(.system(size: 11, weight: .medium))
                        .foregroundStyle(KotoDesignTokens.Colors.statusAttention)
                }

                Spacer(minLength: 4)

                if isSubmitting {
                    ProgressView()
                        .controlSize(.small)
                }
            }

            if let message = request.message, !message.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                Text(message)
                    .font(KotoDesignTokens.Typography.bodyCompact)
                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .textSelection(.enabled)
            }

            if let toolCall = request.toolCall {
                KotoToolCallDisclosure(toolCall: toolCall, initiallyExpanded: true)
            }

            if isReadOnly {
                HStack(spacing: 6) {
                    KotoIcon(.wifiOff, size: KotoDesignTokens.Icon.Size.xs)
                    Text(!isHubConnected ? "Hub 离线，暂不可处理该请求" : "所属设备离线，暂不可处理该请求")
                        .font(.system(size: 11.5, weight: .medium))
                }
                .foregroundStyle(KotoDesignTokens.Colors.statusAttention)
            }

            if let errorMessage, !errorMessage.isEmpty {
                Text(errorMessage)
                    .font(.system(size: 11.5))
                    .foregroundStyle(KotoDesignTokens.Colors.statusDanger)
            }

            switch request.kind {
            case .elicitation:
                elicitationControls
            case .permission, .unknown:
                permissionControls
            }
        }
        .padding(14)
        .background(
            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.xl, style: .continuous)
                .fill(KotoDesignTokens.Colors.surfaceElevated)
        )
        .overlay(
            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.xl, style: .continuous)
                .strokeBorder(
                    isFocused
                        ? KotoDesignTokens.accentColor.opacity(0.75)
                        : KotoDesignTokens.Colors.statusAttention.opacity(0.45),
                    lineWidth: 1
                )
        )
    }

    // MARK: - Context Header (Global Approval Sheet)

    private func contextHeaderBar(title: String, subtitle: String?) -> some View {
        HStack(spacing: 6) {
            if let harnessId {
                KotoHarnessBadge(harnessId: harnessId, showsLabel: false, iconSize: 13)
            }
            VStack(alignment: .leading, spacing: 1) {
                Text(title)
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                    .lineLimit(1)
                if let subtitle, !subtitle.isEmpty {
                    Text(subtitle)
                        .font(.system(size: 10.5))
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                        .lineLimit(1)
                }
            }
            Spacer(minLength: 4)
            if let onJumpToSession {
                Button {
                    onJumpToSession()
                } label: {
                    HStack(spacing: 3) {
                        Text("进入会话")
                            .font(.system(size: 11, weight: .semibold))
                        KotoIcon(.arrowUpRight, size: 10)
                    }
                    .foregroundStyle(KotoDesignTokens.accentColor)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 4)
                    .background(
                        Capsule()
                            .fill(KotoDesignTokens.accentColor.opacity(0.12))
                    )
                }
                .buttonStyle(.plain)
            }
        }
        .padding(.bottom, 4)
        .overlay(alignment: .bottom) {
            Rectangle()
                .fill(KotoDesignTokens.Colors.borderSubtle)
                .frame(height: 0.5)
        }
    }

    // MARK: - Permission Controls

    private var permissionControls: some View {
        VStack(alignment: .leading, spacing: 8) {
            if showSupplementalInput {
                TextField("补充指令或拒绝原因（可选）…", text: $supplementalNote, axis: .vertical)
                    .font(KotoDesignTokens.Typography.bodyCompact)
                    .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                    .lineLimit(1...3)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 8)
                    .background(
                        RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                            .fill(KotoDesignTokens.Colors.canvasBackground)
                    )
                    .overlay(
                        RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                            .strokeBorder(KotoDesignTokens.Colors.borderSubtle, lineWidth: 0.5)
                    )
                    .disabled(isDisabled)
            }

            HStack(spacing: 8) {
                Button {
                    onRespond(
                        .accept,
                        KotoRuntimeRequestPolicy.matchingOptionId(in: request, for: .accept),
                        nil
                    )
                } label: {
                    Text("允许本次")
                        .font(.system(size: 12.5, weight: .semibold))
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 8)
                }
                .buttonStyle(.borderedProminent)
                .tint(KotoDesignTokens.accentColor)
                .disabled(isDisabled)

                Button {
                    onRespond(
                        .acceptForSession,
                        KotoRuntimeRequestPolicy.matchingOptionId(in: request, for: .acceptForSession),
                        nil
                    )
                } label: {
                    Text("本会话允许")
                        .font(.system(size: 12.5, weight: .semibold))
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 8)
                }
                .buttonStyle(.bordered)
                .tint(KotoDesignTokens.accentColor)
                .disabled(isDisabled)
            }

            HStack(spacing: 8) {
                Button(role: .destructive) {
                    let payload = KotoRuntimeRequestPolicy.declineResponsePayload(note: supplementalNote)
                    onRespond(
                        .decline,
                        KotoRuntimeRequestPolicy.matchingOptionId(in: request, for: .decline),
                        payload
                    )
                } label: {
                    Text(supplementalNote.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? "拒绝" : "附带指令拒绝")
                        .font(.system(size: 12.5, weight: .semibold))
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 7)
                }
                .buttonStyle(.bordered)
                .disabled(isDisabled)

                Button {
                    withAnimation(.easeInOut(duration: 0.16)) {
                        showSupplementalInput.toggle()
                    }
                } label: {
                    HStack(spacing: 4) {
                        KotoIcon(.messageSquareText, size: KotoDesignTokens.Icon.Size.xs)
                        Text(showSupplementalInput ? "收起备注" : "附带指令")
                    }
                    .font(.system(size: 12, weight: .medium))
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 7)
                        .background(
                            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                                .fill(KotoDesignTokens.Colors.surfaceSubtle)
                        )
                }
                .buttonStyle(.plain)
                .disabled(isDisabled)
            }
        }
    }

    // MARK: - Elicitation Controls

    private var elicitationControls: some View {
        VStack(alignment: .leading, spacing: 8) {
            if !request.options.isEmpty {
                KotoFlowLayout(horizontalSpacing: 6, verticalSpacing: 6) {
                    ForEach(request.options, id: \.optionId) { option in
                        let isPicked = (selectedOptionId == option.optionId)
                        Button {
                            selectedOptionId = isPicked ? nil : option.optionId
                        } label: {
                            Text(option.name)
                                .font(.system(size: 12.5, weight: isPicked ? .semibold : .medium))
                                .foregroundStyle(
                                    isPicked ? KotoDesignTokens.accentColor : KotoDesignTokens.Colors.textPrimary
                                )
                                .padding(.horizontal, 10)
                                .padding(.vertical, 6)
                                .background(
                                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                                        .fill(
                                            isPicked
                                                ? KotoDesignTokens.accentColor.opacity(0.14)
                                                : KotoDesignTokens.Colors.surfaceSubtle
                                        )
                                )
                                .overlay(
                                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                                        .strokeBorder(
                                            isPicked ? KotoDesignTokens.accentColor : KotoDesignTokens.Colors.borderSubtle,
                                            lineWidth: isPicked ? 1 : 0.5
                                        )
                                )
                        }
                        .buttonStyle(.plain)
                        .disabled(isDisabled)
                    }
                }
            }

            TextField("输入补充答复（可选）…", text: $supplementalNote, axis: .vertical)
                .font(KotoDesignTokens.Typography.bodyCompact)
                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                .lineLimit(1...4)
                .padding(.horizontal, 10)
                .padding(.vertical, 8)
                .background(
                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                        .fill(KotoDesignTokens.Colors.canvasBackground)
                )
                .overlay(
                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                        .strokeBorder(KotoDesignTokens.Colors.borderSubtle, lineWidth: 0.5)
                )
                .disabled(isDisabled)

            let trimmed = supplementalNote.trimmingCharacters(in: .whitespacesAndNewlines)
            let canSubmit = !isDisabled && (selectedOptionId != nil || !trimmed.isEmpty || request.options.isEmpty)

            HStack(spacing: 8) {
                Button(role: .destructive) {
                    let payload = KotoRuntimeRequestPolicy.declineResponsePayload(note: supplementalNote)
                    onRespond(.decline, nil, payload)
                } label: {
                    Text("拒绝")
                        .font(.system(size: 12.5, weight: .semibold))
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 8)
                }
                .buttonStyle(.bordered)
                .disabled(isDisabled)

                Button {
                    var payload: [String: KotoJSONValue] = [:]
                    if let selectedOptionId {
                        payload["selectedOptionId"] = .string(selectedOptionId)
                    }
                    if !trimmed.isEmpty {
                        payload["text"] = .string(trimmed)
                    }
                    onRespond(.accept, selectedOptionId, payload.isEmpty ? nil : payload)
                } label: {
                    Text("提交回复")
                        .font(.system(size: 12.5, weight: .semibold))
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 8)
                }
                .buttonStyle(.borderedProminent)
                .tint(KotoDesignTokens.accentColor)
                .disabled(!canSubmit)
            }
        }
    }
}

struct QuestionKey: Hashable {
    let sessionId: String
    let requestId: String

    init(_ request: KotoRuntimeRequest) {
        sessionId = request.sessionId
        requestId = request.requestId
    }
}

struct QuestionCardState {
    var draft = QuestionDraft()
    var collapsed = false
    var actionId = UUID().uuidString
    var lastDecision: KotoRuntimeRequestDecision?
    var lastPayload: [String: KotoJSONValue]?
}

struct KotoIOSQuestionCard: View {
    let request: KotoRuntimeRequest
    let group: QuestionGroup
    @Binding var state: QuestionCardState
    let writable: Bool
    let submitting: Bool
    let error: String?
    let respond: (KotoRuntimeRequestDecision, [String: KotoJSONValue]?) -> Void

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @FocusState private var focused: String?
    private typealias Colors = KotoDesignTokens.Colors
    private typealias Space = KotoDesignTokens.Spacing

    var body: some View {
        VStack(spacing: Space.sm) {
            Button {
                focused = nil
                withAnimation(reduceMotion ? nil : .easeOut(duration: 0.16)) {
                    state.collapsed.toggle()
                }
            } label: {
                HStack {
                    KotoIcon(.messageCircleQuestion, size: KotoDesignTokens.Icon.Size.sm, color: Colors.statusAttention)
                    Text(request.title).font(.subheadline.weight(.semibold)).lineLimit(1)
                    Spacer()
                    let completed = group.questions.filter { !state.draft.values(for: $0).isEmpty }.count
                    Text("\(completed)/\(group.questions.count)")
                        .monospacedDigit().foregroundStyle(Colors.textSecondary)
                    KotoIcon(state.collapsed ? .chevronRight : .chevronDown, size: KotoDesignTokens.Icon.Size.xs)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityHint(state.collapsed ? "展开提问" : "收起提问")

            if !state.collapsed {
                ScrollViewReader { proxy in
                    ScrollView {
                        VStack(alignment: .leading, spacing: Space.md) {
                            if let message = request.message, message != request.title,
                               !group.questions.contains(where: { $0.text == message }) {
                                Text(message).foregroundStyle(Colors.textSecondary)
                            }
                            ForEach(Array(group.questions.enumerated()), id: \.element.id) { index, question in
                                questionRow(question, number: index + 1)
                            }
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .disabled(submitting)
                    }
                    .scrollDismissesKeyboard(.interactively)
                    .frame(maxHeight: focused == nil ? 240 : 136)
                    .onChange(of: focused) { _, id in
                        if let id { proxy.scrollTo(id, anchor: .bottom) }
                    }
                }
                if let error {
                    Text(error).foregroundStyle(Colors.statusDanger).font(.caption)
                } else if !writable {
                    Text("连接恢复后即可提交").foregroundStyle(Colors.textSecondary).font(.caption)
                }
                HStack {
                    if group.dismissible {
                        Button("跳过") { respond(.decline, nil) }
                            .buttonStyle(KotoCapsuleButtonStyle())
                    }
                    Spacer()
                    if submitting { ProgressView().controlSize(.small) }
                    let answers = state.draft.answers(for: group)
                    Button("提交回答") {
                        if let answers { respond(.accept, answers) }
                    }
                    .buttonStyle(KotoCapsuleButtonStyle(variant: .primary))
                    .disabled(answers == nil)
                }
                .disabled(!writable || submitting)
            }
        }
        .font(KotoDesignTokens.Typography.bodyCompact)
        .foregroundStyle(Colors.textPrimary)
        .padding(Space.md)
        .background(Colors.surfaceElevated, in: RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.xxl))
        .overlay(RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.xxl)
            .strokeBorder(Colors.borderSubtle, lineWidth: KotoDesignTokens.hairlineWidth))
    }

    private func questionRow(_ question: QuestionGroup.Question, number: Int) -> some View {
        VStack(alignment: .leading, spacing: Space.xs) {
            HStack {
                Text("第 \(number) 题").monospacedDigit()
                if let header = question.header { Text(header) }
                Spacer()
                if question.multiSelect { Text("可多选") }
                if !question.required { Text("选填") }
            }
            .font(.caption).foregroundStyle(Colors.textSecondary)
            Text(question.text).fontWeight(.medium).fixedSize(horizontal: false, vertical: true)
            ForEach(question.options, id: \.value) { option in
                let selected = state.draft.selections[question.id]?.contains(option.value) == true
                Button {
                    focused = nil
                    state.draft.toggle(option.value, for: question)
                } label: {
                    HStack(alignment: .top, spacing: Space.sm) {
                        let shape = RoundedRectangle(cornerRadius: question.multiSelect ? 4 : 9)
                        shape.strokeBorder(selected ? KotoDesignTokens.accentColor : Colors.textSecondary)
                            .overlay { if selected { shape.fill(KotoDesignTokens.accentColor).padding(3) } }
                            .frame(width: 18, height: 18)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(option.label)
                            if let detail = option.description, !detail.isEmpty {
                                Text(detail).font(.caption).foregroundStyle(Colors.textSecondary)
                            }
                        }
                        .fixedSize(horizontal: false, vertical: true)
                        Spacer(minLength: 0)
                    }
                    .padding(Space.sm)
                    .background(selected ? KotoDesignTokens.accentColor.opacity(0.12) : Colors.surfaceSubtle,
                                in: RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.md))
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(selected ? .isSelected : [])
            }
            if question.allowsCustom {
                TextField(question.options.isEmpty ? "输入回答" : "其他回答", text: Binding(
                    get: { state.draft.text[question.id] ?? "" },
                    set: { state.draft.write($0, for: question) }
                ), axis: .vertical)
                .lineLimit(1...3)
                .padding(.horizontal, Space.md).padding(.vertical, Space.sm)
                .background(Colors.canvasBackground, in: Capsule())
                .focused($focused, equals: question.id)
                .accessibilityLabel(question.text)
                .id(question.id)
            }
        }
    }
}
