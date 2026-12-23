import Foundation
import KotoProtocol

public struct QuestionGroup: Sendable {
    public struct Option: Sendable {
        public let value: String
        public let label: String
        public let description: String?
    }

    public struct Question: Sendable {
        public let id: String
        public let text: String
        public let header: String?
        public let options: [Option]
        public let multiSelect: Bool
        public let required: Bool
        public let allowsCustom: Bool

        public func answerLabel(_ answer: KotoJSONValue?) -> String? {
            guard let answer else { return nil }
            let values: [KotoJSONValue]
            if case .array(let items) = answer { values = items } else { values = [answer] }
            let labels = values.compactMap { item -> String? in
                guard case .string(let value) = item else { return nil }
                return options.first { $0.value == value }?.label ?? value
            }
            return labels.isEmpty ? nil : labels.joined(separator: "、")
        }
    }

    public let questions: [Question]
    public let dismissible: Bool
}

private extension Dictionary where Key == String, Value == KotoJSONValue {
    func text(_ key: String) -> String? {
        guard case .string(let value) = self[key], !value.isEmpty else { return nil }
        return value
    }
}

public extension KotoRuntimeRequest {
    var questionGroup: QuestionGroup? {
        guard kind == .elicitation, case .array(let rows) = requestedSchema?["questions"],
              !rows.isEmpty else { return nil }
        var questions: [QuestionGroup.Question] = []
        for row in rows {
            guard case .object(let fields) = row, let id = fields.text("id"),
                  let text = fields.text("question"), !questions.contains(where: { $0.id == id }) else { return nil }
            var options: [QuestionGroup.Option] = []
            if case .array(let choices) = fields["options"] {
                for choice in choices {
                    guard case .object(let item) = choice, let label = item.text("label") else { return nil }
                    options.append(.init(value: item.text("value") ?? label, label: label,
                                         description: item.text("description")))
                }
            }
            questions.append(.init(id: id, text: text, header: fields.text("header"), options: options,
                                   multiSelect: fields["multiSelect"] == .bool(true),
                                   required: fields["required"] != .bool(false),
                                   allowsCustom: fields["allowCustom"] != .bool(false)))
        }
        return .init(questions: questions, dismissible: requestedSchema?["dismissible"] == .bool(true))
    }
}

public struct QuestionDraft: Sendable {
    public private(set) var selections: [String: [String]] = [:]
    public private(set) var text: [String: String] = [:]

    public init() {}

    public mutating func toggle(_ value: String, for question: QuestionGroup.Question) {
        guard question.options.contains(where: { $0.value == value }) else { return }
        if selections[question.id]?.contains(value) == true {
            selections[question.id]?.removeAll { $0 == value }
        } else if question.multiSelect {
            selections[question.id, default: []].append(value)
        } else {
            selections[question.id] = [value]
            text[question.id] = nil
        }
    }

    public mutating func write(_ value: String, for question: QuestionGroup.Question) {
        guard question.allowsCustom else { return }
        text[question.id] = value
        if !question.multiSelect { selections[question.id] = nil }
    }

    public func values(for question: QuestionGroup.Question) -> [String] {
        var values = selections[question.id] ?? []
        if let custom = text[question.id]?.trimmingCharacters(in: .whitespacesAndNewlines),
           !custom.isEmpty, !values.contains(custom) {
            values.append(custom)
        }
        return values
    }

    public func answers(for group: QuestionGroup) -> [String: KotoJSONValue]? {
        var answers: [String: KotoJSONValue] = [:]
        for question in group.questions {
            let parts = values(for: question)
            if let first = parts.first {
                answers[question.id] = question.multiSelect ? .array(parts.map(KotoJSONValue.string)) : .string(first)
            } else if question.required {
                return nil
            }
        }
        return answers
    }
}
