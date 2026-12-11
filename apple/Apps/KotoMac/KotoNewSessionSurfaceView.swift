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
        .task(id: "\(model.effectiveDraftProjectId ?? "")|\(model.store.isHubConnected)") {
            if let projectId = model.effectiveDraftProjectId,
               let machineId = model.store.projectsById[projectId]?.machineId,
               !model.store.isLocalMachine(machineId) {
                model.ensureHarnessCatalogLoaded(forMachineId: machineId)
            }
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
        .disabled(model.store.isLocalMachineReadOnly)
        .opacity(model.store.isLocalMachineReadOnly ? 0.5 : 1.0)
        .onHover { hovering in
            isProjectPickerHovered = hovering
        }
        .kotoPointerCursor(!model.store.isLocalMachineReadOnly)
        .help("添加新项目")
    }

    private var projectSelectorMenu: some View {
        let activeProject = model.selectedProject
        let projectName = activeProject?.name ?? "选择 Project"
        let projectKey = activeProject?.projectId ?? projectName
        let machineGroups = model.draftProjectMachineGroups
        let showMachineGroups = machineGroups.count > 1 || model.isMultiMachineActive
        let isRemoteDraft = activeProject.map { !model.store.isLocalMachine($0.machineId) } ?? false
        let activeMachineName = activeProject.flatMap { model.store.machinesById[$0.machineId]?.name }
        let activeMachineWritable = activeProject.map { model.store.isProjectWritable($0.projectId) } ?? false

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
                if isRemoteDraft, let activeMachineName {
                    HStack(spacing: 4) {
                        Circle()
                            .fill(activeMachineWritable ? KotoDesignTokens.Colors.statusOnline : KotoDesignTokens.Colors.statusOffline)
                            .frame(width: 6, height: 6)
                        Text(activeMachineName)
                            .font(.system(size: 11.5, weight: .medium))
                            .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                            .lineLimit(1)
                    }
                    .padding(.horizontal, 7)
                    .padding(.vertical, 3)
                    .background(
                        Capsule().fill(KotoDesignTokens.Colors.surfaceSubtle)
                    )
                }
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
                    VStack(alignment: .leading, spacing: showMachineGroups ? 8 : 2) {
                        if showMachineGroups {
                            ForEach(machineGroups) { group in
                                VStack(alignment: .leading, spacing: 2) {
                                    HStack(spacing: 5) {
                                        Circle()
                                            .fill(group.isWritable ? KotoDesignTokens.Colors.statusOnline : KotoDesignTokens.Colors.statusOffline)
                                            .frame(width: 5.5, height: 5.5)
                                        Image(systemName: group.isLocalMachine ? "laptopcomputer" : "server.rack")
                                            .font(.system(size: 9.5, weight: .semibold))
                                            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                                        Text(group.isLocalMachine ? "\(group.machineName)（本机）" : group.machineName)
                                            .font(.system(size: 10.5, weight: .semibold))
                                            .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                                            .lineLimit(1)
                                        Spacer(minLength: 4)
                                        if !group.isWritable {
                                            Text("离线")
                                                .font(.system(size: 9.5, weight: .medium))
                                                .foregroundStyle(KotoDesignTokens.Colors.statusOffline)
                                        }
                                    }
                                    .padding(.horizontal, 8)
                                    .padding(.top, 2)
                                    .padding(.bottom, 1)

                                    ForEach(group.projects, id: \.projectId) { project in
                                        let isSelected = model.effectiveDraftProjectId == project.projectId
                                        KotoProjectPickerRow(
                                            project: project,
                                            isSelected: isSelected,
                                            isDisabled: !group.isWritable
                                        ) {
                                            model.selectDraftProject(project.projectId)
                                            isProjectPickerPresented = false
                                        }
                                    }
                                }
                            }
                        } else {
                            ForEach(model.store.projects, id: \.projectId) { project in
                                let isSelected = model.effectiveDraftProjectId == project.projectId
                                KotoProjectPickerRow(
                                    project: project,
                                    isSelected: isSelected,
                                    isDisabled: false
                                ) {
                                    model.selectDraftProject(project.projectId)
                                    isProjectPickerPresented = false
                                }
                            }
                        }
                    }
                }
                .frame(maxHeight: 280)

                Divider()
                    .opacity(0.5)
                    .padding(.vertical, 4)

                KotoProjectPickerActionRow(
                    title: "添加本地 Project…",
                    systemImage: "plus",
                    isDisabled: model.store.isLocalMachineReadOnly
                ) {
                    isProjectPickerPresented = false
                    model.presentRegisterProjectPicker()
                }
            }
            .padding(8)
            .frame(width: showMachineGroups ? 304 : 268)
        }
    }
}

private struct KotoProjectPickerRow: View {
    let project: KotoProject
    let isSelected: Bool
    var isDisabled: Bool = false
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
                .opacity(isDisabled ? 0.5 : 1.0)
                VStack(alignment: .leading, spacing: 1) {
                    Text(project.name)
                        .font(.system(size: 12.5, weight: isSelected ? .semibold : .regular))
                        .foregroundStyle(isDisabled ? KotoDesignTokens.Colors.textTertiary : KotoDesignTokens.Colors.textPrimary)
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
                    .fill(isHovered && !isDisabled ? Color.primary.opacity(0.055) : Color.clear)
            )
            .contentShape(RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.md, style: .continuous))
        }
        .buttonStyle(.plain)
        .disabled(isDisabled)
        .onHover { hovering in
            isHovered = hovering
        }
        .kotoPointerCursor(!isDisabled)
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
