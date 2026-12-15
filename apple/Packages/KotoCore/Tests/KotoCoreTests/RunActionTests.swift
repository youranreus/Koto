import Foundation
import Testing
import KotoCore

@Suite("会话运行操作")
@MainActor
struct RunActionTests {
    @Test func multilineTerminalCommandsStayLocalUntilConfirmed() async throws {
        var sent: [Data] = []
        let first = KotoTerminalCommands()
        let second = KotoTerminalCommands()
        let reply = "请执行\n```bash\necho hello\necho bye\n```\n"
        let commands = KotoTerminalCommands.suggestions(in: reply)
        #expect(commands == ["echo hello\necho bye"])
        first.draft = try #require(commands.first)
        #expect(second.draft == nil)
        #expect(sent.isEmpty)
        await second.confirm { sent.append($0) }
        #expect(sent.isEmpty)
        await first.confirm { sent.append($0) }
        #expect(sent == [Data("echo hello\necho bye\r".utf8)])
        #expect(first.draft == nil)
    }
    #if os(macOS)
    @Test func activeRunActionExitsWithTheCommandStatus() throws {
        let action = try #require(KotoRunAction(name: "验证", command: "printf 'it worked'\nexit 7", directory: "ui"))
        #expect(action.directory == "ui")
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/bin/zsh")
        process.arguments = ["-c", String(decoding: action.launchInput.dropLast(), as: UTF8.self)]
        let output = Pipe()
        process.standardOutput = output
        try process.run()
        process.waitUntilExit()
        #expect(process.terminationStatus == 7)
        #expect(output.fileHandleForReading.readDataToEndOfFile() == Data("it worked".utf8))
    }
    #endif

    @Test func diagnosticUsesTerminalDirectoryWithinSession() {
        func location(_ text: String) -> KotoSessionFileLocation? {
            KotoSessionFileLocation(terminalToken: text, directory: "file://remote/work/ui", workspace: "/work")
        }
        #expect(location("(src/app.ts:7:22)") == KotoSessionFileLocation(path: "ui/src/app.ts", lines: 7...7))
        #expect(location("../util.swift:11:")?.path == "util.swift")
        #expect(location("/work/shared.ts:3")?.path == "shared.ts")
        #expect(location("/work2/secret.ts:3") == nil)
        #expect(location("../../secret.ts:3") == nil)
    }
}
