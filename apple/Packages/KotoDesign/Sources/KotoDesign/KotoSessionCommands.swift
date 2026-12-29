import Foundation
import KotoProtocol

public struct KotoSessionCommands: Sendable {
    private let commands: [KotoComposerPickerItem]
    public enum Action: Sendable, Equatable {
        case compact, context, usage, model, fast(Bool)
    }
    private let actions: [String: Action]

    public init(compact: Bool = false, busy: Bool = false, context: Bool = false,
                usage: Bool = false, model: Bool = true, fast: Bool? = nil) {
        var actions: [String: Action] = [:]
        var rows: [KotoComposerPickerItem] = []
        func append(_ id: String, _ action: Action?, _ subtitle: String) {
            actions[id] = action
            rows.append(.command(id: id, title: "/" + id, subtitle: subtitle))
        }
        if compact { append("compact", busy ? nil : .compact, busy ? "压缩上下文 · 请等待当前任务结束" : "压缩上下文") }
        if context { append("context", .context, "查看上下文用量") }
        if usage { append("usage", .usage, "查看订阅用量") }
        if model { append("model", .model, "选择模型和思考深度") }
        if let fast { append("fast", .fast(!fast), "快速模式 · " + (fast ? "已开启" : "已关闭")) }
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

public struct KotoSessionModelMenu: Sendable, Equatable {
    public enum Action: Equatable, Sendable {
        case showFast, showThinking
        case fast(Bool), thinking(String), model(KotoHarnessId, String, fast: Bool)
    }

    public struct Row: Identifiable, Equatable, Sendable {
        public let id: String
        public let title: String
        public let detail: String
        public let action: Action
        public let selected: Bool
    }

    public let picker: KotoComposerModelPickerPresentation
    public let fast: Bool?
    private var submenu: Action?
    private var previousQuery = ""
    private var focus: String?
    public var query = "" { didSet { focus = nil } }

    public init(picker: KotoComposerModelPickerPresentation, fast: Bool) {
        self.picker = picker
        let active = picker.groups.first { $0.harnessId == picker.activeHarnessId }?
            .models.first { $0.id == picker.activeModelId }
        self.fast = active?.supportsFastMode == true ? fast : nil
    }

    public var title: String {
        switch submenu {
        case .showFast: "快速模式"
        case .showThinking: "思考深度"
        default: "模型"
        }
    }

    private func thinkingLabel(_ option: KotoHarnessThinkingOption) -> String {
        switch option.value {
        case "default": "默认"
        case "minimal": "极低"
        case "low": "低"
        case "medium": "中"
        case "high": "高"
        case "xhigh": "极高"
        case "max": "最高"
        case "none": "关闭"
        default: option.label
        }
    }

    public var rows: [Row] {
        var choices: [Row] = []
        switch submenu {
        case .showFast:
            choices = [false, true].map {
                Row(id: "fast:\($0)", title: $0 ? "开启" : "关闭", detail: "", action: .fast($0), selected: fast == $0)
            }
        case .showThinking:
            choices = picker.availableThinkingLevels.map {
                Row(id: "level:" + $0.value, title: thinkingLabel($0), detail: "", action: .thinking($0.value),
                    selected: $0.value == picker.activeThinkingLevel)
            }
        default:
            if let fast {
                choices.append(Row(id: "fast", title: "快速模式", detail: fast ? "开启" : "关闭",
                                   action: .showFast, selected: false))
            }
            if picker.showsThinkingPicker {
                let current = picker.availableThinkingLevels.first { $0.value == picker.activeThinkingLevel }
                choices.append(Row(id: "thinking", title: "思考深度", detail: current.map(thinkingLabel) ?? "默认",
                                   action: .showThinking, selected: false))
            }
            for group in picker.groups where group.isSelectable {
                for model in group.models {
                    let current = group.harnessId == picker.activeHarnessId && model.id == picker.activeModelId
                    choices.append(Row(id: "model:" + group.id + ":" + model.id, title: model.name, detail: group.displayName,
                                       action: .model(group.harnessId, model.id, fast: fast == true && model.supportsFastMode == true),
                                       selected: current))
                }
            }
        }
        return choices.filter {
            query.isEmpty || [$0.id, $0.title, $0.detail].contains { $0.localizedCaseInsensitiveContains(query) }
        }
    }

    public var highlighted: Row? {
        let options = rows
        return options.first { $0.id == focus } ?? options.first(where: \.selected) ?? options.first
    }

    public mutating func move(_ delta: Int) {
        let options = rows
        guard let id = highlighted?.id, let i = options.firstIndex(where: { $0.id == id }) else { return }
        focus = options[(i + delta + options.count) % options.count].id
    }

    public mutating func enter(_ row: Row? = nil) {
        guard let choice = row ?? highlighted, choice.action == .showFast || choice.action == .showThinking else { return }
        submenu = choice.action
        previousQuery = query
        query = ""
    }

    public mutating func back() -> Bool {
        guard let submenu else { return false }
        self.submenu = nil
        query = previousQuery
        focus = submenu == .showFast ? "fast" : "thinking"
        return true
    }
}
