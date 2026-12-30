import Foundation
import Testing
@testable import KotoDesign
#if canImport(AppKit)
import AppKit
#endif

@Suite("Composer Mentions, Skills & File-Type Icons")
struct KotoComposerMentionsTests {
    @Test func sessionCommandsPrecedeSkillsAndRespectAvailability() {
        let panel = KotoSessionCommands(compact: true, busy: true, context: true, usage: true, supportsFastMode: true)
        let skill = KotoComposerPickerItem.skill(name: "audit", description: "", scope: .project, userInvocationOnly: false)
        #expect(panel.items(.slash, query: "", skills: [skill]).map(\.id) ==
            ["command:compact", "command:context", "command:usage", "command:model", "command:fast", skill.id])
        #expect(panel.items(.skill, query: "", skills: [skill]) == [skill])
        #expect(panel.items(.slash, query: "订阅").first?.id == "command:usage")
        #expect(panel.items(.slash, query: "CONT").first?.id == "command:context")
        #expect(KotoSessionCommands().items(.slash, query: "fast").isEmpty)
    }

    @Test func slashAndDollarRankDisplayNamesAndDeduplicateSkills() {
        let project = KotoComposerPickerItem.skill(name: "audit", description: "", scope: .project, userInvocationOnly: false)
        let user = KotoComposerPickerItem.skill(name: "audit", description: "", scope: .user, userInvocationOnly: false)
        let prefix = KotoComposerPickerItem.skill(name: "review-test", description: "", scope: .project, userInvocationOnly: false)
        for kind in [KotoComposerTriggerKind.skill, .slash] {
            #expect(KotoComposerMentionEngine.filterSkills(
                [user, prefix, project], triggerKind: kind, query: "review",
                displayNames: [project.id: "Review", user.id: "Review"]
            ) == [project, prefix])
        }
    }

    @Test func confirmingACommandUsesCurrentCapabilitiesAndRoutesToTheRightPanel() {
        let idle = KotoSessionCommands(compact: true, context: true, usage: true, supportsFastMode: true)
        let busy = KotoSessionCommands(compact: true, busy: true, context: true, usage: true, supportsFastMode: true)
        let choices = idle.items(.slash, query: "")
        #expect(choices.compactMap { idle.action(for: $0) } == [.compact, .context, .usage, .sessionSettings, .sessionSettings])
        #expect(choices.compactMap { busy.action(for: $0) } == [.context, .usage, .sessionSettings, .sessionSettings])
        #expect(choices.compactMap { KotoSessionCommands().action(for: $0) } == [.sessionSettings])
    }

    @Test func confirmingUsageCommandsRestoresProjectedChipsAndCaret() throws {
        let panel = KotoSessionCommands(context: true, usage: true)
        for name in ["context", "usage"] {
            let prefix = "🚀\u{fffc} "
            let partial = prefix + "/" + name
            let draft = partial + "继续\u{fffc}"
            let position = partial.utf16.count
            #expect(KotoComposerMentionEngine.detectActiveTrigger(in: draft, cursorUTF16Offset: position,
                                                                  hasMarkedText: true) == nil)
            let trigger = try #require(KotoComposerMentionEngine.detectActiveTrigger(in: draft, cursorUTF16Offset: position))
            let item = try #require(panel.items(trigger.kind, query: trigger.query).first)
            let result = KotoComposerMentionEngine.applySelection(item, to: draft, replacing: trigger)
            #expect(result.text == "🚀\u{fffc} 继续\u{fffc}")
            #expect(result.caretUTF16Offset == 4)
            #expect(result.insertedToken.isEmpty)
        }
    }

    @Test func directoryMatchesDesktopMarkdown() {
        let item = KotoComposerPickerItem.file(relativePath: "docs/a (b)%/", basename: "a (b)%/",
                                                 directory: "docs", isImage: false, fileExtension: "")
        #expect(item.insertionToken == "[a (b)%/](docs/a%20%28b%29%25/)")
    }

    @Test func bracketedFilenameStaysOneReference() {
        let item = KotoComposerPickerItem.file(relativePath: "pages/[id].tsx", basename: "[id].tsx",
                                                directory: "pages", isImage: false, fileExtension: "tsx")
        let parts = KotoComposerInlineParser.parse(item.insertionToken, availableSkillNames: [])
        #expect(parts.map(\.displaySegment) == [.file(basename: "[id].tsx", relativePath: "pages/[id].tsx", isImage: false)])
        #expect(parts.toPlainText() == item.insertionToken)
    }

    @Test func adjacentIdenticalReferencesExpandIndividually() {
        let value = NSAttributedString(string: "\u{FFFC}\u{FFFC}", attributes: [.kotoReferenceSource: "[a](a)"])
        #expect(value.kotoMarkdown(in: NSRange(location: 0, length: 2)) == "[a](a)[a](a)")
    }

    @Test func fileIconsPreferExactNamesThenCompoundSuffixThenLanguage() {
        #expect(KotoFileIcon.token(path: "src/VITEST.CONFIG.TS") == "vitest")
        #expect(KotoFileIcon.token(path: "a.b.SPEC.ts") == "typescript-test")
        #expect(KotoFileIcon.token(path: "a.vue", language: "swift") == "vue")
        #expect(KotoFileIcon.token(path: "README", language: "markdown") == "markdown")
        #expect(KotoFileIcon.token(path: "a.unknown") == "default")
        #expect(KotoFileIcon.token(path: "dir/a #.spec.ts#L20-L42") == "typescript-test")
        #expect(KotoFileIcon.token(path: "docs/Agents.MD#L2") == "agents")
        #expect(KotoFileIcon.token(path: "pnpm-lock.yaml") == "pnpm")
        #expect(KotoFileIcon.token(path: "docs/a.PDF") == "pdf")
        #expect(KotoFileIcon.token(path: "driver.constructor") == "default")
    }

    @MainActor @Test func offlineIconsDecodeAtRetinaResolutionInBothAppearances() throws {
        for path in ["App.vue", "main.swift", "x.ts", "a.spec.ts", "package.json", "notes.pdf", "README"] {
            let light = try #require(KotoFileIcon.image(path: path, dark: false))
            let dark = try #require(KotoFileIcon.image(path: path, dark: true))
            #expect(light.width == 48 && dark.width == 48)
            #expect(light.dataProvider?.data as Data? != dark.dataProvider?.data as Data?)
        }
    }

    // MARK: - Slice 1: File-Type Icon Mapping & Fallback

    @Test func fileTypeIconResolverMapsCommonExtensionsAndSpecialFilenames() {
        #expect(KotoFileIcon.token(path: "Sources/App.swift") == "swift")
        #expect(KotoFileIcon.token(path: "src/index.ts") == "typescript")
        #expect(KotoFileIcon.token(path: "src/App.tsx") == "react")
        #expect(KotoFileIcon.token(path: "scripts/build.mjs") == "javascript")
        #expect(KotoFileIcon.token(path: "src/Card.jsx") == "react")
        #expect(KotoFileIcon.token(path: "scripts/train.py") == "python")
        #expect(KotoFileIcon.token(path: "src/main.rs") == "rust")
        #expect(KotoFileIcon.token(path: "cmd/server.go") == "go")
        #expect(KotoFileIcon.token(path: "app.rb") == "ruby")
        #expect(KotoFileIcon.token(path: "Main.java") == "java")
        #expect(KotoFileIcon.token(path: "App.kt") == "kotlin")
        #expect(KotoFileIcon.token(path: "native/engine.cpp") == "cpp")
        #expect(KotoFileIcon.token(path: "native/engine.h") == "c")
        #expect(KotoFileIcon.token(path: "native/core.c") == "c")
        #expect(KotoFileIcon.token(path: "Program.cs") == "csharp")
        #expect(KotoFileIcon.token(path: "index.php") == "php")
        #expect(KotoFileIcon.token(path: "index.html") == "html")
        #expect(KotoFileIcon.token(path: "styles.css") == "css")
        #expect(KotoFileIcon.token(path: "theme.scss") == "sass")
        #expect(KotoFileIcon.token(path: "tsconfig.json") == "typescript")
        #expect(KotoFileIcon.token(path: "config.yml") == "yml")
        #expect(KotoFileIcon.token(path: "pyproject.toml") == "toml")
        #expect(KotoFileIcon.token(path: "Info.xml") == "xml")
        #expect(KotoFileIcon.token(path: "README.md") == "markdown")
        #expect(KotoFileIcon.token(path: "docs/guide.mdx") == "markdown")
        #expect(KotoFileIcon.token(path: "scripts/deploy.sh") == "bash")
        #expect(KotoFileIcon.token(path: "schema.sql") == "database")
        #expect(KotoFileIcon.token(path: "schema.graphql") == "graphql")
        #expect(KotoFileIcon.token(path: "App.vue") == "vue")
        #expect(KotoFileIcon.token(path: "Page.svelte") == "svelte")
        #expect(KotoFileIcon.token(path: "Index.astro") == "astro")
        #expect(KotoFileIcon.token(path: "main.dart") == "dart")
        #expect(KotoFileIcon.token(path: "build.zig") == "zig")
        #expect(KotoFileIcon.token(path: "init.lua") == "lua")
        #expect(KotoFileIcon.token(path: "mix.exs") == "elixir")

        // Special filenames take precedence over generic extension rules
        #expect(KotoFileIcon.token(path: "Dockerfile") == "docker")
        #expect(KotoFileIcon.token(path: "deploy/Dockerfile.prod") == "docker")
        #expect(KotoFileIcon.token(path: "Makefile") == "default")
        #expect(KotoFileIcon.token(path: "apple/Packages/KotoDesign/Package.swift") == "swift")
        #expect(KotoFileIcon.token(path: "crates/core/Cargo.toml") == "toml")
        #expect(KotoFileIcon.token(path: "package.json") == "npm")
        #expect(KotoFileIcon.token(path: ".env") == "text")
        #expect(KotoFileIcon.token(path: ".env.local") == "text")
        #expect(KotoFileIcon.token(path: ".gitignore") == "git")
    }

    @Test func fileTypeIconResolverFallsBackToImageAndGenericFile() {
        for ext in ["png", "jpg", "jpeg", "gif", "webp", "bmp", "tiff", "heic", "avif", "ico"] {
            #expect(KotoFileIcon.token(path: "assets/photo.\(ext)") == "image")
        }

        #expect(KotoFileIcon.token(path: "notes.unknownext") == "default")
        #expect(KotoFileIcon.token(path: "LICENSE") == "default")
    }

    // MARK: - Slice 2: Trigger Detection, Exclusions & Selection Replacement

    @Test func triggerDetectionHandlesBoundariesAndCJKPunctuation() {
        // Start of text
        let atStart = KotoComposerMentionEngine.detectActiveTrigger(in: "@App")
        #expect(atStart?.kind == .file)
        #expect(atStart?.query == "App")
        #expect(atStart?.replaceUTF16Range == NSRange(location: 0, length: 4))

        // After space / newline
        let afterSpace = KotoComposerMentionEngine.detectActiveTrigger(in: "请查看 @src/App.swift")
        #expect(afterSpace?.kind == .file)
        #expect(afterSpace?.query == "src/App.swift")

        let afterNewline = KotoComposerMentionEngine.detectActiveTrigger(in: "第一行\n$tdd")
        #expect(afterNewline?.kind == .skill)
        #expect(afterNewline?.query == "tdd")

        // After CJK & full-width punctuation
        for punct in ["，", "。", "！", "？", "；", "：", "、", "（", "【", "《", "「", "『", "“", "‘"] {
            let text = "你好\(punct)@file"
            let trigger = KotoComposerMentionEngine.detectActiveTrigger(in: text)
            #expect(trigger?.kind == .file, "Expected @ to trigger after \(punct)")
            #expect(trigger?.query == "file")
        }

        // Slash trigger with /skill: prefix
        let slashTrigger = KotoComposerMentionEngine.detectActiveTrigger(in: "运行 /skill:code-rev")
        #expect(slashTrigger?.kind == .slash)
        #expect(slashTrigger?.query == "skill:code-rev")

        // Mid-Chinese-sentence triggers without intervening whitespace or punctuation (User Story 13)
        let cjkFile = KotoComposerMentionEngine.detectActiveTrigger(in: "请看@foo")
        #expect(cjkFile?.kind == .file)
        #expect(cjkFile?.query == "foo")
        #expect(cjkFile?.replaceUTF16Range == NSRange(location: 2, length: 4))

        let cjkSkill = KotoComposerMentionEngine.detectActiveTrigger(in: "用$review")
        #expect(cjkSkill?.kind == .skill)
        #expect(cjkSkill?.query == "review")
        #expect(cjkSkill?.replaceUTF16Range == NSRange(location: 1, length: 7))

        let cjkSlash = KotoComposerMentionEngine.detectActiveTrigger(in: "执行/skill:tdd")
        #expect(cjkSlash?.kind == .slash)
        #expect(cjkSlash?.query == "skill:tdd")
        #expect(cjkSlash?.replaceUTF16Range == NSRange(location: 2, length: 10))

        // `@` path containing a CJK directory before `/` stays a `.file` trigger
        let cjkFolderFile = KotoComposerMentionEngine.detectActiveTrigger(in: "请看@目录/App.swift")
        #expect(cjkFolderFile?.kind == .file)
        #expect(cjkFolderFile?.query == "目录/App.swift")
    }

    @Test func triggerDetectionExcludesCurrencyPathsEmailsAndIMEComposing() {
        // Currency amounts with $
        #expect(KotoComposerMentionEngine.detectActiveTrigger(in: "$5") == nil)
        #expect(KotoComposerMentionEngine.detectActiveTrigger(in: "预算 $100") == nil)
        #expect(KotoComposerMentionEngine.detectActiveTrigger(in: "订阅 $20/月") == nil)

        // Multi-segment file paths & backslashes with /
        #expect(KotoComposerMentionEngine.detectActiveTrigger(in: "/usr/local/bin") == nil)
        #expect(KotoComposerMentionEngine.detectActiveTrigger(in: "检查 /a/b") == nil)
        #expect(KotoComposerMentionEngine.detectActiveTrigger(in: "/a/") == nil)
        #expect(KotoComposerMentionEngine.detectActiveTrigger(in: "//comment") == nil)
        #expect(KotoComposerMentionEngine.detectActiveTrigger(in: "/skill:a\\b") == nil)

        // Mid-word symbols
        #expect(KotoComposerMentionEngine.detectActiveTrigger(in: "dev@example.com") == nil)
        #expect(KotoComposerMentionEngine.detectActiveTrigger(in: "foo$bar") == nil)
        #expect(KotoComposerMentionEngine.detectActiveTrigger(in: "a/b") == nil)
        #expect(KotoComposerMentionEngine.detectActiveTrigger(in: "http://example.com") == nil)

        // IME composing state must never trigger
        #expect(KotoComposerMentionEngine.detectActiveTrigger(in: "@App", hasMarkedText: true) == nil)
        #expect(KotoComposerMentionEngine.detectActiveTrigger(in: "$tdd", hasMarkedText: true) == nil)
        #expect(KotoComposerMentionEngine.detectActiveTrigger(in: "/skill:", hasMarkedText: true) == nil)
    }

    @Test func selectionReplacementInsertsMarkdownTokenWithTrailingSpaceAndUpdatesCaret() throws {
        // @ file replacement in middle of CJK + emoji text
        let fileText = "🚀看下 @Des 后面的代码"
        let cursorAfterQuery = ("🚀看下 @Des" as NSString).length
        let fileTrigger = try #require(
            KotoComposerMentionEngine.detectActiveTrigger(in: fileText, cursorUTF16Offset: cursorAfterQuery)
        )
        let fileItem = KotoComposerPickerItem.file(
            relativePath: "apple/Packages/KotoDesign/Sources/KotoDesign.swift",
            basename: "KotoDesign.swift",
            directory: "apple/Packages/KotoDesign/Sources",
            isImage: false,
            fileExtension: "swift"
        )
        let fileResult = KotoComposerMentionEngine.applySelection(fileItem, to: fileText, replacing: fileTrigger)
        #expect(
            fileResult.text == "🚀看下 [KotoDesign.swift](apple/Packages/KotoDesign/Sources/KotoDesign.swift)  后面的代码"
        )
        let expectedFilePrefix = "🚀看下 [KotoDesign.swift](apple/Packages/KotoDesign/Sources/KotoDesign.swift) " as NSString
        #expect(fileResult.caretUTF16Offset == expectedFilePrefix.length)

        // $ skill replacement
        let skillText = "请使用 $cod"
        let skillTrigger = try #require(KotoComposerMentionEngine.detectActiveTrigger(in: skillText))
        let skillItem = KotoComposerPickerItem.skill(
            name: "code-review",
            description: "Review branch changes",
            scope: .project,
            userInvocationOnly: false
        )
        let skillResult = KotoComposerMentionEngine.applySelection(skillItem, to: skillText, replacing: skillTrigger)
        #expect(skillResult.text == "请使用 $code-review ")
        #expect(skillResult.caretUTF16Offset == ("请使用 $code-review " as NSString).length)

        // /skill:xxx replacement ALSO produces $skill-name + space
        let slashText = "请使用 /skill:cod"
        let slashTrigger = try #require(KotoComposerMentionEngine.detectActiveTrigger(in: slashText))
        let slashResult = KotoComposerMentionEngine.applySelection(skillItem, to: slashText, replacing: slashTrigger)
        #expect(slashResult.text == "请使用 $code-review ")
        #expect(slashResult.caretUTF16Offset == ("请使用 $code-review " as NSString).length)
    }

    // MARK: - Slice 3: Bidirectional Inline Parser

    @Test func inlineParserParsesFilesImagesKnownSkillsAndPreservesURLsAndShellVars() {
        let prompt = """
        请用 $tdd 检查 [App.swift](Sources/App.swift) 和 [mock.png](assets/mock.png)，
        参考 [文档](https://example.com/docs) 与 [会话](koto://session/1) 以及 [邮件](mailto:a@b.com)，
        不要改 $PATH、$HOME、$5 或 $unknown-skill，也不要误伤 foo$tdd。
        """
        let availableSkills: Set<String> = ["tdd", "code-review"]

        let segments = KotoComposerInlineParser.parse(prompt, availableSkillNames: availableSkills)

        #expect(segments.contains(.skill(name: "tdd")))
        #expect(segments.contains(.file(basename: "App.swift", relativePath: "Sources/App.swift", isImage: false)))
        #expect(segments.contains(.file(basename: "mock.png", relativePath: "assets/mock.png", isImage: true)))

        // Ensure URLs, shell vars, unknown skills, and mid-word $ were NOT turned into chips
        let skillNames = segments.compactMap { segment -> String? in
            if case .skill(let name) = segment { return name }
            return nil
        }
        #expect(skillNames == ["tdd"])

        let filePaths = segments.compactMap { segment -> String? in
            if case .file(_, let path, _) = segment { return path }
            return nil
        }
        #expect(filePaths == ["Sources/App.swift", "assets/mock.png"])

        // 100% lossless round-trip serialization back to plain-text Markdown
        #expect(KotoComposerInlineParser.toPlainText(segments) == prompt)
        #expect(segments.toPlainText() == prompt)
    }

    @Test func inlineParserHandlesCJKBoundariesAndAdjacentTokensLosslessly() {
        let prompt = "你好，$code-review！看[a.ts](src/a.ts)[b.webp](img/b.webp)和$tdd。"
        let segments = KotoComposerInlineParser.parse(prompt, availableSkillNames: ["code-review", "tdd"])

        #expect(segments == [
            .text("你好，"),
            .skill(name: "code-review"),
            .text("！看"),
            .file(basename: "a.ts", relativePath: "src/a.ts", isImage: false),
            .file(basename: "b.webp", relativePath: "img/b.webp", isImage: true),
            .text("和"),
            .skill(name: "tdd"),
            .text("。"),
        ])
        #expect(segments.toPlainText() == prompt)
    }

    @Test func inlineParserSupportsSpacesInFilePathsAndBalancedParens() {
        let prompt = "查看 [My Notes.md](docs/My Notes.md) 和 [screen shot.png](assets/my folder/screen shot.png) 与 [Spec (v2).md](docs/Spec (v2).md)"
        let segments = KotoComposerInlineParser.parse(prompt, availableSkillNames: [])

        #expect(segments == [
            .text("查看 "),
            .file(basename: "My Notes.md", relativePath: "docs/My Notes.md", isImage: false),
            .text(" 和 "),
            .file(basename: "screen shot.png", relativePath: "assets/my folder/screen shot.png", isImage: true),
            .text(" 与 "),
            .file(basename: "Spec (v2).md", relativePath: "docs/Spec (v2).md", isImage: false),
        ])
        #expect(segments.toPlainText() == prompt)

        // Reject whitespace-only, tab, or newline paths
        #expect(KotoComposerInlineParser.parse("[bad](   )", availableSkillNames: []) == [.text("[bad](   )")])
        #expect(KotoComposerInlineParser.parse("[bad](a\tb.md)", availableSkillNames: []) == [.text("[bad](a\tb.md)")])
        #expect(KotoComposerInlineParser.parse("[bad](a\nb.md)", availableSkillNames: []) == [.text("[bad](a\nb.md)")])
    }

    @Test func inlineParserTrimsTrailingSentencePeriodAndColonFromSkillTokens() {
        let skills: Set<String> = ["review", "ns:review", "v1.0"]

        let periodSegments = KotoComposerInlineParser.parse("Please run $review.", availableSkillNames: skills)
        #expect(periodSegments == [.text("Please run "), .skill(name: "review"), .text(".")])
        #expect(periodSegments.toPlainText() == "Please run $review.")

        let colonSegments = KotoComposerInlineParser.parse("$review: check auth.ts", availableSkillNames: skills)
        #expect(colonSegments == [.skill(name: "review"), .text(": check auth.ts")])
        #expect(colonSegments.toPlainText() == "$review: check auth.ts")

        // Internal `.` and `:` remain intact while trailing `.` / `:` are trimmed
        let internalSegments = KotoComposerInlineParser.parse("Use $ns:review. Also $v1.0:", availableSkillNames: skills)
        #expect(internalSegments == [
            .text("Use "),
            .skill(name: "ns:review"),
            .text(". Also "),
            .skill(name: "v1.0"),
            .text(":"),
        ])
        #expect(internalSegments.toPlainText() == "Use $ns:review. Also $v1.0:")
    }

    // MARK: - Slice 4: Skill Filtering & Picker State Machine

    @Test func skillFilteringHandlesDollarAndSlashQueriesWithDeterministicRanking() {
        let skills: [KotoComposerPickerItem] = [
            .skill(name: "tdd", description: "Red-green test loop", scope: .user, userInvocationOnly: false),
            .skill(name: "code-review", description: "Review branch changes", scope: .project, userInvocationOnly: false),
            .skill(name: "tdd-helper", description: "Extra TDD utilities", scope: .project, userInvocationOnly: false),
            .skill(name: "deploy", description: "Release workflow", scope: .user, userInvocationOnly: true),
        ]

        // `$tdd` ranks exact match `tdd` above prefix `tdd-helper`
        let dollarMatches = KotoComposerMentionEngine.filterSkills(skills, triggerKind: .skill, query: "tdd")
        #expect(dollarMatches.map(\.insertionToken) == ["$tdd", "$tdd-helper"])

        // Only a complete skill: prefix is reserved.
        let slashPrefix = KotoComposerMentionEngine.filterSkills(skills, triggerKind: .slash, query: "sk")
        #expect(slashPrefix.isEmpty)

        // `/skill:rev` matches `code-review`
        let slashSkillQuery = KotoComposerMentionEngine.filterSkills(skills, triggerKind: .slash, query: "skill:rev")
        #expect(slashSkillQuery.map(\.insertionToken) == ["$code-review"])

        // Description match works too
        let descMatch = KotoComposerMentionEngine.filterSkills(skills, triggerKind: .skill, query: "release")
        #expect(descMatch.map(\.insertionToken) == ["$deploy"])
    }

    @Test func pickerStateMachineHandlesNavigationSelectionPreservationResetAndChineseEmptyCopy() throws {
        let items: [KotoComposerPickerItem] = [
            .file(relativePath: "a.swift", basename: "a.swift", directory: "", isImage: false, fileExtension: "swift"),
            .file(relativePath: "b.ts", basename: "b.ts", directory: "src", isImage: false, fileExtension: "ts"),
            .file(relativePath: "c.png", basename: "c.png", directory: "assets", isImage: true, fileExtension: "png"),
        ]
        let fileTrigger = try #require(KotoComposerMentionEngine.detectActiveTrigger(in: "@"))

        var state = KotoComposerPickerState()
        #expect(!state.isPresented)
        #expect(state.selectedItem == nil)

        state.update(trigger: fileTrigger, items: items)
        #expect(state.isPresented)
        #expect(state.selectedIndex == 0)
        #expect(state.selectedItem == items[0])
        #expect(state.emptyMessage == "没有匹配的文件")
        #expect(state.loadingMessage == "正在搜索…")

        state.selectIndex(2)
        state.selectIndex(0)
        #expect(state.keyboardNavigation == 0)
        // Down / up wrapping navigation
        state.moveDown()
        #expect(state.selectedIndex == 1)
        #expect(state.selectedItem == items[1])
        #expect(state.keyboardNavigation == 1)

        state.moveDown()
        #expect(state.selectedIndex == 2)

        state.moveDown()
        #expect(state.selectedIndex == 0)

        state.moveUp()
        #expect(state.selectedIndex == 2)

        // Selection preserved by ID when list updates and still contains the item
        state.update(trigger: fileTrigger, items: [items[0], items[2]])
        #expect(state.selectedIndex == 1)
        #expect(state.selectedItem == items[2])

        // Empty skill state copy
        let skillTrigger = try #require(KotoComposerMentionEngine.detectActiveTrigger(in: "$nope"))
        state.update(trigger: skillTrigger, items: [])
        #expect(state.selectedItem == nil)
        #expect(state.emptyMessage == "没有匹配的技能")
        state.moveDown()
        state.moveUp()
        #expect(state.selectedIndex == 0)

        // Reset dismisses popover
        state.reset()
        #expect(!state.isPresented)
        #expect(state.items.isEmpty)
        #expect(state.selectedIndex == 0)
    }

    @MainActor
    @Test func pickerPopoverConstructsAcrossTriggerModesAndEmptyLoadingStates() throws {
        let fileTrigger = try #require(KotoComposerMentionEngine.detectActiveTrigger(in: "@App"))
        let skillTrigger = try #require(KotoComposerMentionEngine.detectActiveTrigger(in: "$tdd"))
        let slashTrigger = try #require(KotoComposerMentionEngine.detectActiveTrigger(in: "/skill:tdd"))

        let states: [KotoComposerPickerState] = [
            KotoComposerPickerState(
                trigger: fileTrigger,
                items: [
                    .file(relativePath: "Sources/App.swift", basename: "App.swift", directory: "Sources", isImage: false, fileExtension: "swift"),
                ]
            ),
            KotoComposerPickerState(
                trigger: skillTrigger,
                items: [
                    .skill(name: "tdd", description: "Test-driven development", scope: .project, userInvocationOnly: false),
                ]
            ),
            KotoComposerPickerState(
                trigger: slashTrigger,
                items: [
                    .skill(name: "tdd", description: "Test-driven development", scope: .user, userInvocationOnly: false),
                ]
            ),
            KotoComposerPickerState(trigger: fileTrigger, items: [], isLoading: true),
            KotoComposerPickerState(trigger: skillTrigger, items: [], isLoading: false),
        ]

        for state in states {
            let popover = KotoComposerPickerPopover(state: state, onSelect: { _ in }, onHoverIndex: { _ in })
            _ = popover.body
        }
    }

    // MARK: - Slice 5: Inline Chip Renderer & Metrics

    @Test func mentionTokensAndRequiredKubaiIconsAreAvailable() {
        // Verify semantic mention tokens are generated from tokens.json
        #expect(KotoGeneratedTokens.Mentions.fileText.light.rgb == 0x0B6DD3)
        #expect(KotoGeneratedTokens.Mentions.fileText.dark.rgb == 0x4D9BFF)
        #expect(KotoGeneratedTokens.Mentions.skillText.light.rgb == 0x7547D0)
        #expect(KotoGeneratedTokens.Mentions.skillText.dark.rgb == 0xA582FF)

        // Verify required Kubai icons are loaded
        for icon: KotoIconName in [.folder, .folderOpen, .user, .file, .image, .cube] {
            #expect(KotoIconName.isLoaded(icon), "Expected Kubai icon \(icon.rawValue) to load")
        }
    }

    #if os(macOS)
    @MainActor
    @Test func inlineChipRendererProducesUniformHeightImagesAndCenteredAttachmentBounds() {
        let metrics = KotoInlineChipMetrics.composer
        let font = NSFont.systemFont(ofSize: metrics.fontSize, weight: .regular)
        let baselineOffset = metrics.baselineOffset(for: font)
        #expect(metrics.chipHeight <= metrics.lineHeight)
        #expect(baselineOffset.isFinite)

        let fileImage = KotoInlineChipRenderer.renderChipImage(
            for: .file(basename: "KotoDesign.swift", relativePath: "Sources/KotoDesign.swift", isImage: false),
            style: .standard,
            metrics: metrics
        )
        let imageFallback = KotoInlineChipRenderer.renderChipImage(
            for: .file(basename: "hero.png", relativePath: "assets/hero.png", isImage: true),
            thumbnail: nil,
            style: .standard,
            metrics: metrics
        )
        let sampleThumb = NSImage(size: NSSize(width: 24, height: 24))
        let imageWithThumb = KotoInlineChipRenderer.renderChipImage(
            for: .file(basename: "hero.png", relativePath: "assets/hero.png", isImage: true),
            thumbnail: sampleThumb,
            style: .onAccentBubble,
            metrics: metrics
        )
        let skillImage = KotoInlineChipRenderer.renderChipImage(
            for: .skill(name: "code-review"),
            style: .standard,
            metrics: metrics
        )

        // All chip variants MUST have strictly identical height for zero line-height jitter
        #expect(fileImage.size.height == metrics.chipHeight)
        #expect(imageFallback.size.height == metrics.chipHeight)
        #expect(imageWithThumb.size.height == metrics.chipHeight)
        #expect(skillImage.size.height == metrics.chipHeight)
        #expect(fileImage.size.width > metrics.chipHeight)
        #expect(skillImage.size.width > metrics.chipHeight)

        // Attachment preserves lossless plain text and exact vertical baseline offset
        let attachment = KotoInlineChipAttachment(
            segment: .skill(name: "code-review"),
            style: .standard,
            metrics: metrics,
            textFont: font
        )
        #expect(attachment.plainTextRepresentation == "$code-review")
        let bounds = attachment.attachmentBounds(
            for: nil,
            proposedLineFragment: CGRect(x: 0, y: 0, width: 320, height: metrics.lineHeight),
            glyphPosition: .zero,
            characterIndex: 0
        )
        #expect(bounds.height == metrics.chipHeight)
        #expect(bounds.origin.y == baselineOffset)
        #expect(bounds.width == attachment.image?.size.width)

        // SwiftUI chip view constructs cleanly
        _ = KotoInlineChipView(
            segment: .file(basename: "KotoDesign.swift", relativePath: "Sources/KotoDesign.swift", isImage: false)
        ).body
        _ = KotoInlineChipView(segment: .skill(name: "tdd"), style: .onAccentBubble).body
    }
    #endif
}
