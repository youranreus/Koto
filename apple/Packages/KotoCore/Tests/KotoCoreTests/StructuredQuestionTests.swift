import KotoCore
import KotoProtocol
import Testing

@Suite("Structured question interaction")
struct StructuredQuestionTests {
    @Test func submitOnlyAfterAllRequiredQuestionsHaveIndependentAnswers() throws {
        let request = KotoRuntimeRequest(
            requestId: "r", sessionId: "s", turnId: "t", kind: .elicitation, status: .pending,
            title: "配置", options: [], requestedSchema: ["questions": .array([
                .object(["id": .string("platform"), "question": .string("平台？"),
                         "options": .array([.object(["label": .string("手机"), "value": .string("mobile")])])]),
                .object(["id": .string("name"), "question": .string("名称？")])
            ])], createdAt: "2026-12-23"
        )
        let group = try #require(request.questionGroup)
        var draft = QuestionDraft()
        draft.toggle("mobile", for: group.questions[0])
        draft.write("   ", for: group.questions[1])
        #expect(draft.answers(for: group) == nil)
        draft.write(" Koto ", for: group.questions[1])
        #expect(draft.answers(for: group) == ["platform": .string("mobile"), "name": .string("Koto")])
        #expect(!group.dismissible)
        #expect(group.questions[0].answerLabel(.string("mobile")) == "手机")
        #expect(group.questions[1].answerLabel(.string("Koto")) == "Koto")
    }

    @Test func multiSelectKeepsCustomAnswerWhenDeselectingAndAllowsOptionalBlanks() throws {
        let request = KotoRuntimeRequest(
            requestId: "r", sessionId: "s", turnId: "t", kind: .elicitation, status: .pending,
            title: "配置", options: [], requestedSchema: ["dismissible": .bool(true), "questions": .array([
                .object(["id": .string("targets"), "question": .string("平台？"), "multiSelect": .bool(true),
                         "options": .array([.object(["label": .string("Mac")]), .object(["label": .string("iOS")])])]),
                .object(["id": .string("name"), "question": .string("名称？"), "required": .bool(false)])
            ])], createdAt: "2026-12-23"
        )
        let group = try #require(request.questionGroup)
        #expect(group.dismissible)
        var draft = QuestionDraft()
        let targets = group.questions[0]
        draft.toggle("Mac", for: targets)
        draft.toggle("iOS", for: targets)
        draft.write("Linux", for: targets)
        draft.toggle("Mac", for: targets)
        #expect(draft.answers(for: group) == ["targets": .array([.string("iOS"), .string("Linux")])])
    }
}
