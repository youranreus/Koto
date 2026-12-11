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
        if model.store.projects.isEmpty {
            VStack(spacing: 12) {
                Text("登记一个本地项目目录以开始")
                    .font(.system(size: 22, weight: .semibold))
                    .foregroundStyle(KotoDesignTokens.Colors.textPrimary)

                Text("选择本机代码仓库或工作目录后，即可直接输入指令开启 Coding Session。")
                    .font(KotoDesignTokens.Typography.bodyCompact)
                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)

                Button {
                    model.presentRegisterProjectPicker()
                } label: {
                    HStack(spacing: 6) {
                        Image(systemName: "folder.badge.plus")
                            .font(.system(size: 13, weight: .semibold))
                        Text("登记本地目录")
                            .font(.system(size: 13.5, weight: .semibold))
                    }
                    .foregroundStyle(.white)
                    .padding(.horizontal, 16)
                    .padding(.vertical, 8)
                    .background(
                        RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous)
                            .fill(KotoDesignTokens.accentColor)
                    )
                }
                .buttonStyle(.plain)
                .disabled(model.store.isReadOnly)
                .opacity(model.store.isReadOnly ? 0.5 : 1.0)
                .kotoPointerCursor(!model.store.isReadOnly)
                .padding(.top, 2)
            }
        } else {
            HStack(spacing: 8) {
                Text("在")
                    .font(.system(size: 23, weight: .medium))
                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)

                projectSelectorMenu

                Text("中开始")
                    .font(.system(size: 23, weight: .medium))
                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
            }
        }
    }

    private var projectSelectorMenu: some View {
        let activeProject = model.selectedProject
        let projectName = activeProject?.name ?? "选择 Project"
        let projectKey = activeProject?.projectId ?? projectName

        return Menu {
            ForEach(model.store.projects, id: \.projectId) { project in
                Button {
                    model.selectDraftProject(project.projectId)
                } label: {
                    HStack {
                        Text(project.name)
                        if model.effectiveDraftProjectId == project.projectId {
                            Image(systemName: "checkmark")
                        }
                    }
                }
            }

            Divider()

            Button {
                model.presentRegisterProjectPicker()
            } label: {
                Label("登记新 Project…", systemImage: "plus")
            }
            .disabled(model.store.isReadOnly)
        } label: {
            HStack(spacing: 7) {
                if activeProject != nil {
                    KotoProjectMonogram(
                        projectKey: projectKey,
                        projectName: projectName,
                        size: 20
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
                    .fill(isProjectPickerHovered ? Color.primary.opacity(0.06) : Color.clear)
            )
        }
        .menuStyle(.borderlessButton)
        .menuIndicator(.hidden)
        .fixedSize()
        .onHover { hovering in
            isProjectPickerHovered = hovering
        }
        .kotoPointerCursor()
        .help("切换或登记本机 Project")
    }
}
