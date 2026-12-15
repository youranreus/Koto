import KotoCore
import KotoDesign
import KotoProtocol
import SwiftUI

struct KotoRunActionButton: View {
    let model: KotoMacWorkbenchModel
    let session: KotoCodingSession
    @State private var presented = false

    var body: some View {
        KotoTopRightControlButton(icon: .zap, isActive: presented, isDisabled: false, badgeCount: nil,
                                  helpText: "运行项目脚本或自定义命令") {
            presented.toggle()
        }
        .kotoFloatingMenu(isPresented: $presented, edge: .bottom, alignment: .trailing) {
            RunActionPicker(store: model.store, session: session) { action in
                presented = false
                guard model.selectedSession?.sessionId == session.sessionId else { return }
                model.createTerminal(action: action)
            }
        }
    }
}

private struct RunActionPicker: View {
    let store: KotoStore
    let session: KotoCodingSession
    let run: (KotoRunAction) -> Void
    @State private var scripts: [KotoRunAction] = []
    @State private var custom: [KotoRunAction] = []
    @State private var name = ""
    @State private var command = ""
    @State private var directory = ""
    @State private var loading = true
    @State private var readFailed = false

    private var key: String { "workbench.actions.\(session.machineId).\(session.projectId)" }
    private var projectScripts: [KotoRunAction] {
        guard let project = store.projectsById[session.projectId], project.machineId == session.machineId else { return [] }
        return (project.quickScripts ?? []).compactMap {
            KotoRunAction(name: $0.name, command: $0.command, directory: $0.workingDirectory ?? "")
        }
    }

    private var action: KotoRunAction? { KotoRunAction(name: name, command: command, directory: directory) }

    var body: some View {
        let configured = projectScripts
        KotoMenuPopoverSurface(minWidth: 330, maxWidth: 330) {
            VStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.sm) {
                Text("运行操作").font(KotoDesignTokens.Typography.body)
                if loading {
                    Text("正在查找项目脚本…")
                } else if scripts.isEmpty && configured.isEmpty {
                    Text(readFailed ? "无法读取项目脚本，可填写自定义命令" : "未找到项目脚本，可填写自定义命令")
                }
                if !scripts.isEmpty || !custom.isEmpty || !configured.isEmpty {
                    ScrollView {
                        LazyVStack(spacing: 0) {
                            ForEach(custom.indices, id: \.self) { index in
                                HStack(spacing: 0) {
                                    row(custom[index])
                                    KotoIconButton(.x, size: .xs, accessibilityLabel: "移除运行操作") {
                                        custom.remove(at: index)
                                        save()
                                    }
                                }
                            }
                            ForEach(configured.indices, id: \.self) { index in row(configured[index]) }
                            ForEach(scripts, id: \.name) { item in row(item) }
                        }
                    }
                    .frame(height: min(190, CGFloat(scripts.count + custom.count + configured.count) * 52))
                }
                KotoMenuPopoverDivider()
                Text("自定义命令").font(KotoDesignTokens.Typography.body)
                KotoTextField("名称", text: $name)
                TextField("命令", text: $command, axis: .vertical)
                    .lineLimit(1...4)
                    .kotoInputFieldStyle(monospaced: true)
                KotoTextField("工作目录（默认使用会话目录）", text: $directory, monospaced: true)
                HStack {
                    Button("保存操作") {
                        guard let action else { return }
                        custom.removeAll { $0.name == action.name }
                        custom.append(action)
                        save()
                    }
                    .help("将自定义命令保存到本机，同名操作会被替换")
                    Spacer()
                    Button("运行") { if let action { run(action) } }
                        .help("在当前会话的新终端中运行")
                }
                .buttonStyle(KotoCapsuleButtonStyle(variant: .outline, size: .compact))
                .kotoPointerCursor()
                .disabled(action == nil)
            }
            .padding(KotoDesignTokens.Spacing.sm)
            .font(KotoDesignTokens.Typography.caption)
            .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
        }
        .task(id: session.sessionId) {
            if let data = UserDefaults.standard.data(forKey: key) {
                custom = (try? JSONDecoder().decode([KotoRunAction].self, from: data)) ?? []
            }
            do {
                scripts = try await store.discoverRunActions(sessionID: session.sessionId)
            } catch KotoCoreError.wire(let failure) where failure.code == .notFound {
                scripts = []
            } catch { readFailed = true }
            loading = false
        }
    }

    private func row(_ item: KotoRunAction) -> some View {
        KotoMenuPopoverRow("运行 " + item.name, subtitle: item.command, leadingIcon: .zap) { run(item) }
            .help([item.command, item.directory].compactMap { $0 }.joined(separator: "\n"))
    }

    private func save() {
        UserDefaults.standard.set(try? JSONEncoder().encode(custom), forKey: key)
    }
}

struct KotoSuggestedCommands: View {
    let model: KotoMacWorkbenchModel
    let sessionID: String
    let markdown: String
    @State private var selecting = false
    @State private var command = ""

    var body: some View {
        let suggestions = KotoTerminalCommands.suggestions(in: markdown)
        if !suggestions.isEmpty {
            VStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.xs) {
                ForEach(suggestions.indices, id: \.self) { index in
                    let suggestion = suggestions[index]
                    Button {
                        command = suggestion
                        selecting = true
                    } label: {
                        HStack {
                            KotoIcon(.terminal, size: KotoDesignTokens.Icon.Size.xs)
                            Text("填入终端")
                            Text(verbatim: suggestion).lineLimit(1).truncationMode(.tail)
                                .font(KotoDesignTokens.Typography.monoCaption)
                        }
                    }
                    .help("只填入命令，确认后执行")
                    .buttonStyle(KotoCapsuleButtonStyle(variant: .outline, size: .compact))
                    .kotoPointerCursor()
                }
            }
            .kotoFloatingMenu(isPresented: $selecting, edge: .bottom, alignment: .leading) {
                KotoMenuPopoverSurface {
                    ForEach(model.terminals(in: sessionID), id: \.id) { terminal in
                        KotoMenuPopoverRow(terminal.name, subtitle: terminal.cwd, leadingIcon: .terminal) {
                            selecting = false
                            model.stageCommand(command, terminalID: terminal.id, sessionID: sessionID)
                        }
                    }
                    KotoMenuPopoverRow("新建终端", leadingIcon: .plus) {
                        selecting = false
                        model.stageCommand(command, terminalID: nil, sessionID: sessionID)
                    }
                }
            }
        }
    }
}
