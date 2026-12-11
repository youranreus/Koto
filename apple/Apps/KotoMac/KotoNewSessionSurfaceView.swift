import KotoCore
import KotoDesign
import KotoProtocol
import SwiftUI

/// Draft-First vertically centered minimalist new Coding Session canvas.
/// Displays a single inline Hero (`在 [Project ▾] 中开始` or zero-Project inline CTA)
/// directly above the shared two-layer Liquid Glass Composer and borderless `ContextStrip`.
struct KotoNewSessionSurfaceView: View {
    @Bindable var model: KotoMacWorkbenchModel
    let composerNamespace: Namespace.ID

    @State private var isProjectPickerHovered: Bool = false
    @State private var isProjectPickerPresented: Bool = false

    var body: some View {
        VStack(spacing: 0) {
            Spacer(minLength: 72)

            VStack(alignment: .center, spacing: 22) {
                heroHeader

                KotoFloatingComposerView(
                    model: model,
                    showsContextStrip: true,
                    autoFocusOnAppear: true
                )
                .matchedGeometryEffect(id: "ade-composer-card", in: composerNamespace)
            }
            .padding(.horizontal, KotoDesignTokens.Spacing.xl)
            .frame(maxWidth: .infinity)

            Spacer(minLength: 96)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .task(id: model.effectiveDraftProjectId) {
            await model.loadGitContextForDraftProject()
        }
    }

    // MARK: - Minimalist Hero Header

    @ViewBuilder
    private var heroHeader: some View {
        HStack(spacing: 8) {
            Text("在")
                .font(.system(size: 23, weight: .medium))
                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)

            if model.store.projects.isEmpty {
                emptyProjectHeroButton
            } else {
                projectSelectorMenu
            }

            Text("中开始")
                .font(.system(size: 23, weight: .medium))
                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
        }
    }

    private var emptyProjectHeroButton: some View {
        Button {
            model.presentRegisterProjectPicker()
        } label: {
            HStack(spacing: 7) {
                Image(systemName: "folder.badge.plus")
                    .font(.system(size: 18, weight: .medium))
                    .foregroundStyle(KotoDesignTokens.accentColor)
                Text("新项目")
                    .font(.system(size: 23, weight: .semibold))
                    .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                    .lineLimit(1)
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 4)
            .background(
                RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous)
                    .fill(isProjectPickerHovered ? Color.primary.opacity(0.06) : Color.clear)
            )
            .contentShape(RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous))
        }
        .buttonStyle(.plain)
        .fixedSize()
        .disabled(model.store.isReadOnly)
        .opacity(model.store.isReadOnly ? 0.5 : 1.0)
        .onHover { hovering in
            isProjectPickerHovered = hovering
        }
        .kotoPointerCursor(!model.store.isReadOnly)
        .help("添加新项目")
    }

    private var projectSelectorMenu: some View {
        let activeProject = model.selectedProject
        let projectName = activeProject?.name ?? "选择 Project"
        let projectKey = activeProject?.projectId ?? projectName

        return Button {
            isProjectPickerPresented.toggle()
        } label: {
            HStack(spacing: 8) {
                if activeProject != nil {
                    KotoProjectMonogram(
                        projectKey: projectKey,
                        projectName: projectName,
                        size: 24
                    )
                }
                Text(projectName)
                    .font(.system(size: 23, weight: .semibold))
                    .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                    .lineLimit(1)
                Image(systemName: "chevron.down")
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 4)
            .background(
                RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous)
                    .fill((isProjectPickerHovered || isProjectPickerPresented) ? Color.primary.opacity(0.06) : Color.clear)
            )
            .contentShape(RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous))
        }
        .buttonStyle(.plain)
        .fixedSize()
        .onHover { hovering in
            isProjectPickerHovered = hovering
        }
        .kotoPointerCursor()
        .help("切换或添加 Project")
        .popover(isPresented: $isProjectPickerPresented, arrowEdge: .bottom) {
            VStack(alignment: .leading, spacing: 2) {
                ScrollView(.vertical) {
                    VStack(alignment: .leading, spacing: 2) {
                        ForEach(model.store.projects, id: \.projectId) { project in
                            let isSelected = model.effectiveDraftProjectId == project.projectId
                            KotoProjectPickerRow(
                                project: project,
                                isSelected: isSelected
                            ) {
                                model.selectDraftProject(project.projectId)
                                isProjectPickerPresented = false
                            }
                        }
                    }
                }
                .frame(maxHeight: 240)

                Divider()
                    .opacity(0.5)
                    .padding(.vertical, 4)

                KotoProjectPickerActionRow(
                    title: "添加新 Project…",
                    systemImage: "plus",
                    isDisabled: model.store.isReadOnly
                ) {
                    isProjectPickerPresented = false
                    model.presentRegisterProjectPicker()
                }
            }
            .padding(8)
            .frame(width: 268)
        }
    }
}

private struct KotoProjectPickerRow: View {
    let project: KotoProject
    let isSelected: Bool
    let action: () -> Void

    @State private var isHovered: Bool = false

    var body: some View {
        Button(action: action) {
            HStack(spacing: 8) {
                KotoProjectMonogram(
                    projectKey: project.projectId,
                    projectName: project.name,
                    size: 18
                )
                VStack(alignment: .leading, spacing: 1) {
                    Text(project.name)
                        .font(.system(size: 12.5, weight: isSelected ? .semibold : .regular))
                        .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                        .lineLimit(1)
                    Text(project.rootPath)
                        .font(.system(size: 10, design: .monospaced))
                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                        .lineLimit(1)
                        .truncationMode(.middle)
                }
                Spacer(minLength: 4)
                if isSelected {
                    Image(systemName: "checkmark")
                        .font(.system(size: 11, weight: .semibold))
                        .foregroundStyle(KotoDesignTokens.accentColor)
                }
            }
            .padding(.horizontal, 8)
            .padding(.vertical, 6)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(
                RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.md, style: .continuous)
                    .fill(isHovered ? Color.primary.opacity(0.055) : Color.clear)
            )
            .contentShape(RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.md, style: .continuous))
        }
        .buttonStyle(.plain)
        .onHover { hovering in
            isHovered = hovering
        }
        .kotoPointerCursor()
    }
}

private struct KotoProjectPickerActionRow: View {
    let title: String
    let systemImage: String
    let isDisabled: Bool
    let action: () -> Void

    @State private var isHovered: Bool = false

    var body: some View {
        Button(action: action) {
            HStack(spacing: 7) {
                Image(systemName: systemImage)
                    .font(.system(size: 11.5, weight: .semibold))
                    .foregroundStyle(isDisabled ? KotoDesignTokens.Colors.textTertiary : KotoDesignTokens.accentColor)
                    .frame(width: 18)
                Text(title)
                    .font(.system(size: 12.5, weight: .medium))
                    .foregroundStyle(isDisabled ? KotoDesignTokens.Colors.textTertiary : KotoDesignTokens.Colors.textPrimary)
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 8)
            .padding(.vertical, 6)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(
                RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.md, style: .continuous)
                    .fill(isHovered && !isDisabled ? Color.primary.opacity(0.055) : Color.clear)
            )
            .contentShape(RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.md, style: .continuous))
        }
        .buttonStyle(.plain)
        .disabled(isDisabled)
        .opacity(isDisabled ? 0.5 : 1.0)
        .onHover { hovering in
            isHovered = hovering
        }
        .kotoPointerCursor(!isDisabled)
    }
}
