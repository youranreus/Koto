import Foundation
import KotoCore
import KotoProtocol
import Testing
@testable import KotoDesign

@Suite("KotoIOS Presentation Helpers")
struct KotoIOSPresentationTests {
    private func makeTask(
        id: String,
        title: String,
        status: KotoKanbanTaskStatus,
        priority: KotoKanbanTaskPriority = .normal,
        labels: [String] = [],
        updatedAt: String = "2026-12-12T10:00:00Z"
    ) -> KotoKanbanTask {
        KotoKanbanTask(
            taskId: id,
            uri: "koto://kanban/\(id)",
            title: title,
            description: "Description for \(title)",
            status: status,
            priority: priority,
            labels: labels,
            parentIds: [],
            comments: [],
            linkedMindSessionIds: [],
            createdAt: "2026-12-12T08:00:00Z",
            updatedAt: updatedAt
        )
    }

    @Test func iosTabsMatchSpecHeaderAndCapsuleLabels() {
        #expect(KotoIOSTab.allCases == [.mind, .task, .sessions])
        #expect(KotoIOSTab.mind.tabTitle == "Mind")
        #expect(KotoIOSTab.mind.headerTitle == "Mind")
        #expect(KotoIOSTab.task.tabTitle == "Task")
        #expect(KotoIOSTab.task.headerTitle == "Task 看板")
        #expect(KotoIOSTab.sessions.tabTitle == "会话")
        #expect(KotoIOSTab.sessions.headerTitle == "多机实时监看")
    }

    @Test func taskBoardFilteringAndSortingCoverAllFiveFilterChips() {
        let reviewTask = makeTask(id: "t-review", title: "复查 PR", status: .review, priority: .high)
        let researchTask = makeTask(id: "t-research", title: "调研 APNs", status: .inProgress, priority: .normal)
        let labeledResearch = makeTask(id: "t-label-res", title: "Liquid Glass 调研", status: .todo, labels: ["research"])
        let personalTodo = makeTask(id: "t-todo", title: "整理待办", status: .todo, priority: .urgent)
        let doneTask = makeTask(id: "t-done", title: "已完成迁移", status: .done, priority: .urgent)

        let all = [doneTask, researchTask, personalTodo, reviewTask, labeledResearch]

        let allPres = KotoIOSTaskBoardPresentation.build(tasks: all, filter: .all)
        #expect(allPres.count(for: .all) == 5)
        #expect(allPres.count(for: .review) == 1)
        #expect(allPres.count(for: .research) == 2)
        #expect(allPres.count(for: .todo) == 1)
        #expect(allPres.count(for: .done) == 1)
        // Active review first, then active priority order, done last
        #expect(allPres.filteredTasks.first?.taskId == "t-review")
        #expect(allPres.filteredTasks.last?.taskId == "t-done")

        let reviewPres = KotoIOSTaskBoardPresentation.build(tasks: all, filter: .review)
        #expect(reviewPres.filteredTasks.map(\.taskId) == ["t-review"])

        let researchPres = KotoIOSTaskBoardPresentation.build(tasks: all, filter: .research)
        #expect(Set(researchPres.filteredTasks.map(\.taskId)) == Set(["t-research", "t-label-res"]))

        let todoPres = KotoIOSTaskBoardPresentation.build(tasks: all, filter: .todo)
        #expect(todoPres.filteredTasks.map(\.taskId) == ["t-todo"])

        let donePres = KotoIOSTaskBoardPresentation.build(tasks: all, filter: .done)
        #expect(donePres.filteredTasks.map(\.taskId) == ["t-done"])

        // Toggle completion helpers
        #expect(KotoIOSTaskBoardPresentation.nextToggleStatus(for: .todo) == .done)
        #expect(KotoIOSTaskBoardPresentation.nextToggleStatus(for: .review) == .done)
        #expect(KotoIOSTaskBoardPresentation.nextToggleStatus(for: .done) == .todo)
        #expect(KotoIOSTaskBoardPresentation.nextToggleStatus(for: .cancelled) == .todo)
    }

    @Test func approvalOrbPresentationAggregatesProposalsAndRuntimeRequests() {
        let empty = KotoIOSApprovalOrbPresentation(pendingDispatchProposalCount: 0, pendingRuntimeRequestCount: 0)
        #expect(!empty.isHighlighted)
        #expect(empty.totalCount == 0)
        #expect(empty.badgeText == nil)

        let active = KotoIOSApprovalOrbPresentation(pendingDispatchProposalCount: 2, pendingRuntimeRequestCount: 3)
        #expect(active.isHighlighted)
        #expect(active.totalCount == 5)
        #expect(active.badgeText == "5")

        let overflow = KotoIOSApprovalOrbPresentation(pendingDispatchProposalCount: 60, pendingRuntimeRequestCount: 55)
        #expect(overflow.totalCount == 115)
        #expect(overflow.badgeText == "99+")
    }

    @Test func deepLinkParserRoutesEnrollAndContextURIs() throws {
        let enrollURL = URL(string: "koto://enroll?hub=https%3A%2F%2Fhub.example.com&code=one-time-123&role=client")!
        let parsedEnroll = try KotoIOSDeepLink.parse(enrollURL)
        if case .enroll(let uri) = parsedEnroll {
            #expect(uri.hubURL.absoluteString == "https://hub.example.com")
            #expect(uri.code == "one-time-123")
            #expect(uri.role == .client)
        } else {
            Issue.record("Expected .enroll deep link")
        }

        // Rejects role=machine for client deep link
        let machineEnrollURL = URL(string: "koto://enroll?hub=https%3A%2F%2Fhub.example.com&code=abc&role=machine")!
        #expect(throws: KotoCoreError.self) {
            _ = try KotoIOSDeepLink.parse(machineEnrollURL)
        }

        let kanbanURL = URL(string: "koto://kanban/task-42")!
        #expect(try KotoIOSDeepLink.parse(kanbanURL) == .contextReference(.kanbanTask(taskId: "task-42")))

        let sessionURL = URL(string: "koto://machine/m-1/project/p-1/session/s-9")!
        #expect(
            try KotoIOSDeepLink.parse(sessionURL)
                == .contextReference(.codingSession(machineId: "m-1", projectId: "p-1", sessionId: "s-9"))
        )
    }
}
