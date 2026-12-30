import Foundation

public struct KotoSessionCommands: Sendable {
    private let commands: [KotoComposerPickerItem]
    public enum Action: Sendable, Equatable {
        case compact, context, usage, sessionSettings
    }
    private let actions: [String: Action]

    public init(compact: Bool = false, busy: Bool = false, context: Bool = false,
                usage: Bool = false, supportsFastMode: Bool = false) {
        var actions: [String: Action] = [:]
        var rows: [KotoComposerPickerItem] = []
        func append(_ id: String, _ action: Action?, _ subtitle: String) {
            actions[id] = action
            rows.append(.command(id: id, title: "/" + id, subtitle: subtitle))
        }
        if compact { append("compact", busy ? nil : .compact, busy ? "压缩上下文 · 请等待当前任务结束" : "压缩上下文") }
        if context { append("context", .context, "查看上下文用量") }
        if usage { append("usage", .usage, "查看订阅用量") }
        append("model", .sessionSettings, "打开会话设置")
        if supportsFastMode { append("fast", .sessionSettings, "打开会话设置") }
        self.actions = actions
        commands = rows
    }

    public func action(for item: KotoComposerPickerItem) -> Action? {
        guard case .command(let id, _, _) = item else { return nil }
        return actions[id]
    }

    public func items(_ kind: KotoComposerTriggerKind, query: String,
                      skills: [KotoComposerPickerItem] = []) -> [KotoComposerPickerItem] {
        guard kind == .slash else { return skills }
        return commands.filter {
            guard case .command(_, let title, let detail) = $0 else { return false }
            return query.isEmpty || title.localizedCaseInsensitiveContains(query) || detail.contains(query)
        } + skills
    }
}
