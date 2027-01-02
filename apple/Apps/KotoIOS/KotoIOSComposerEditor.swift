import KotoCore
import UniformTypeIdentifiers
import KotoDesign
import KotoProtocol
import SwiftUI
import UIKit

@MainActor @Observable
final class ComposerSelection {
    var reference: String?
    private(set) var trigger: KotoComposerActiveTrigger?
    @ObservationIgnored weak var editor: ComposerTextView?

    func update(_ view: ComposerTextView) {
        trigger = view.activeTrigger
    }

    func startTrigger(_ marker: String) {
        guard let editor, editor.markedTextRange == nil, editor.becomeFirstResponder() else { return }
        let prefix = (editor.text as NSString).substring(to: editor.selectedRange.location)
        editor.insertText(prefix.last?.isWhitespace == false ? " " + marker : marker)
    }

    func startFileSearch() {
        guard let editor, editor.markedTextRange == nil, editor.becomeFirstResponder() else { return }
        let prefix = (editor.text as NSString).substring(to: editor.selectedRange.location)
        let needsSpace = prefix.last.map { !KotoComposerMentionEngine.isAllowedTriggerBoundary($0, for: .file) } ?? false
        editor.insertText(needsSpace ? " @" : "@")
    }

    func insertAtCaret(_ token: String) -> Bool {
        guard let editor, editor.markedTextRange == nil else { return false }
        editor.insertText(token)
        return true
    }

    func insert(_ token: String) -> Bool {
        guard let editor, let trigger, editor.activeTrigger == trigger else { return false }
        editor.selectedRange = trigger.replaceUTF16Range
        if token.isEmpty { editor.deleteBackward() }
        else { editor.insertText(token) }
        return true
    }
}

private final class UploadAttachment: NSTextAttachment {}

final class ComposerTextView: UITextView {
    static let spinnerSpace: CGFloat = 20
    var handlePickerKey: ((UIKeyboardHIDUsage) -> Bool)?

    // UIKit knows about marked text before it can be committed to the Markdown draft.
    private let hint: UILabel = {
        let label = UILabel()
        label.textColor = .secondaryLabel
        label.isAccessibilityElement = false
        label.isUserInteractionEnabled = false
        label.adjustsFontForContentSizeCategory = true
        return label
    }()
    var isCodingEditor = false
    private var restorePop: (() -> Void)?

    var bodyAttributes: [NSAttributedString.Key: Any] {
        [.font: UIFont.preferredFont(forTextStyle: .body, compatibleWith: traitCollection),
         .foregroundColor: UIColor.label]
    }

    func configureHint(_ text: String, coding: Bool) {
        isCodingEditor = coding
        if hint.superview == nil { addSubview(hint) }
        hint.text = text
        hint.textAlignment = coding ? .natural : .center
        setNeedsLayout()
    }

    func restoreTypingStyle() {
        guard markedTextRange == nil, selectedRange.length == 0 else { return }
        let current = typingAttributes
        if current[.font] as? UIFont != UIFont.preferredFont(forTextStyle: .body, compatibleWith: traitCollection)
            || current[.foregroundColor] as? UIColor != .label
            || current[.attachment] != nil || current[.kotoReferenceSource] != nil {
            typingAttributes = bodyAttributes
        }
    }

    private func layoutHint() {
        hint.isHidden = textStorage.length != 0 || markedTextRange != nil || (!isCodingEditor && isFirstResponder)
        guard !hint.isHidden else { return }
        let font = UIFont.preferredFont(forTextStyle: .body, compatibleWith: traitCollection)
        hint.font = font
        let caret = caretRect(for: beginningOfDocument)
        let center = isFirstResponder && !caret.isEmpty ? caret.midY : bounds.midY
        let x = textContainerInset.left + textContainer.lineFragmentPadding
        hint.frame = CGRect(x: x, y: center - font.lineHeight / 2,
                            width: max(0, bounds.width - x - textContainerInset.right), height: font.lineHeight)
    }

    // Disable only navigation gestures owned by this editor's enclosing stack.
    func protectEditing() {
        guard isCodingEditor, restorePop == nil else { return }
        var responder: UIResponder? = next
        while let current = responder {
            defer { responder = current.next }
            guard let owner = current as? UIViewController, let nav = owner.navigationController,
                  let page = nav.topViewController, owner === page || isDescendant(of: page.view) else { continue }
            let gestures = [nav.interactivePopGestureRecognizer, nav.interactiveContentPopGestureRecognizer]
                .compactMap { $0 }.filter(\.isEnabled)
            let transition = page.preferredTransition
            page.preferredTransition = nil
            for gesture in gestures { gesture.isEnabled = false }
            restorePop = { [weak page] in
                if page?.preferredTransition == nil { page?.preferredTransition = transition }
                for gesture in gestures { gesture.isEnabled = true }
            }
            return
        }
    }

    func finishEditing() {
        restorePop?()
        restorePop = nil
        setNeedsLayout()
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        if window == nil { finishEditing() }
    }

    override func insertText(_ text: String) {
        if text == "\n", markedTextRange == nil, handlePickerKey?(.keyboardReturnOrEnter) == true { return }
        restoreTypingStyle()
        super.insertText(text)
    }

    override func pressesBegan(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        if markedTextRange == nil, let key = presses.first?.key,
           key.modifierFlags.intersection([.command, .control, .alternate, .shift]).isEmpty,
           handlePickerKey?(key.keyCode) == true { return }
        super.pressesBegan(presses, with: event)
    }

    private var spinners: [ObjectIdentifier: UIActivityIndicatorView] = [:]
    var tracksUploads = false

    override func layoutSubviews() {
        super.layoutSubviews()
        layoutHint()
        guard tracksUploads || !spinners.isEmpty else { return }
        var remaining = spinners
        textStorage.enumerateAttribute(.attachment, in: NSRange(location: 0, length: textStorage.length)) { value, range, _ in
            guard let attachment = value as? UploadAttachment,
                  let start = position(from: beginningOfDocument, offset: range.location),
                  let end = position(from: start, offset: 1),
                  let token = textRange(from: start, to: end) else { return }
            let rect = firstRect(for: token)
            guard !rect.isEmpty, !rect.isInfinite else { return }
            let key = ObjectIdentifier(attachment)
            let spinner = remaining.removeValue(forKey: key) ?? UIActivityIndicatorView(style: .medium)
            if spinner.superview == nil {
                spinner.transform = CGAffineTransform(scaleX: 0.7, y: 0.7)
                spinner.isUserInteractionEnabled = false
                addSubview(spinner)
                spinner.startAnimating()
                spinners[key] = spinner
            }
            spinner.center = CGPoint(x: rect.minX + attachment.bounds.width - Self.spinnerSpace / 2, y: rect.midY)
        }
        for (key, spinner) in remaining {
            spinner.removeFromSuperview()
            spinners[key] = nil
        }
    }

    var activeTrigger: KotoComposerActiveTrigger? {
        guard isFirstResponder, selectedRange.length == 0, markedTextRange == nil else { return nil }
        return KotoComposerMentionEngine.detectActiveTrigger(in: text, cursorUTF16Offset: selectedRange.location)
    }

    // UIKit selects an attachment as one character. Only the draft and clipboard
    // expand that character back to its original Markdown.
    func markdown(_ range: NSRange) -> String {
        textStorage.kotoMarkdown(in: range)
    }

    override func copy(_ sender: Any?) {
        UIPasteboard.general.string = markdown(selectedRange)
    }

    override func cut(_ sender: Any?) {
        copy(sender)
        deleteBackward()
    }

    var pasteAttachments: (([KotoAttachmentImport]) -> Void)?

    override func canPerformAction(_ action: Selector, withSender sender: Any?) -> Bool {
        if action == #selector(paste(_:)), isEditable {
            let board = UIPasteboard.general
            if board.hasImages || board.contains(pasteboardTypes: [UTType.fileURL.identifier, UTType.pdf.identifier]) { return true }
        }
        return super.canPerformAction(action, withSender: sender)
    }

    override func paste(_ sender: Any?) {
        let board = UIPasteboard.general
        let files = board.itemProviders.enumerated().compactMap { index, provider -> KotoAttachmentImport? in
            let types = provider.registeredTypeIdentifiers.compactMap { UTType($0) }
            // Accept representations supplied by the provider. Never open a path from clipboard text.
            let namedType = provider.suggestedName.flatMap { UTType(filenameExtension: ($0 as NSString).pathExtension) }
            let fileType = namedType.flatMap { named in
                types.first { $0.conforms(to: named) && !$0.conforms(to: .url) }
            }
            guard let type = fileType ?? types.first(where: {
                $0.conforms(to: .image) || $0.conforms(to: .pdf)
            }) else { return nil }
            let ext = type.preferredFilenameExtension ?? "bin"
            let name = provider.suggestedName.map { ($0 as NSString).lastPathComponent } ?? "paste-\(index + 1)"
            return KotoAttachmentImport(filename: name.contains(".") ? name : "\(name).\(ext)",
                                        mime: type.preferredMIMEType ?? "application/octet-stream") { file in
                try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
                    provider.loadFileRepresentation(forTypeIdentifier: type.identifier) { url, error in
                        do {
                            guard let url else { throw error ?? CocoaError(.fileReadUnknown) }
                            try FileManager.default.copyItem(at: url, to: file)
                            continuation.resume()
                        } catch { continuation.resume(throwing: error) }
                    }
                }
            }
        }
        if !files.isEmpty { pasteAttachments?(files) }
        else if let text = board.strings?.joined(separator: "\n") {
            if KotoAttachmentComposerPolicy.shouldConvertPastedTextToAttachment(text) {
                let name = KotoAttachmentComposerPolicy.makePastedTextFilename()
                pasteAttachments?([KotoAttachmentImport(filename: name, mime: "text/plain", source: .pasteText) { file in
                    try await Task.detached(priority: .utility) {
                        try Data(text.utf8).write(to: file, options: .atomic)
                    }.value
                }])
            } else { insertText(text) }
        }
    }
}

struct KotoIOSComposerEditor: UIViewRepresentable {
    @Binding var draft: String
    let focus: Binding<Bool>
    let selection: ComposerSelection
    let skills: Set<String>?
    let mindReferences: [String: KotoMindReferenceChipPresentation]?
    let placeholder: String
    let uploading: Set<UUID>
    let pasteAttachments: ([KotoAttachmentImport]) -> Void
    var viewportHeight: CGFloat? = nil
    @Environment(\.colorScheme) var scheme

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIView(context: Context) -> ComposerTextView {
        let view = ComposerTextView()
        view.backgroundColor = .clear
        view.textContainer.lineFragmentPadding = 0
        view.adjustsFontForContentSizeCategory = true
        view.font = .preferredFont(forTextStyle: .body)
        view.textColor = .label
        view.delegate = context.coordinator
        view.keyboardDismissMode = .interactive
        view.smartInsertDeleteType = .no
        view.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        selection.editor = view
        return view
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: ComposerTextView, context: Context) -> CGSize? {
        guard let width = proposal.width else { return nil }
        if let viewportHeight { return CGSize(width: width, height: viewportHeight) }
        let height = uiView.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude)).height
        return CGSize(width: width, height: min(height, UIFont.preferredFont(forTextStyle: .body).lineHeight * 5 + 16))
    }

    func updateUIView(_ view: ComposerTextView, context: Context) {
        view.accessibilityLabel = placeholder
        view.configureHint(placeholder, coding: viewportHeight != nil)
        view.pasteAttachments = pasteAttachments
        let coordinator = context.coordinator
        coordinator.parent = self
        if !focus.wrappedValue && view.isFirstResponder { view.resignFirstResponder() }
        guard view.markedTextRange == nil else { return }
        coordinator.render(view)
        // Reading the observable trigger synchronously here can render a stale
        // binding between UIKit selection and text callbacks, resetting the caret.
        if coordinator.renderedSelection != view.activeTrigger {
            Task { @MainActor [weak view] in
                if let view, selection.editor === view { coordinator.refresh(view) }
            }
        }
    }

    @MainActor final class Coordinator: NSObject, UITextViewDelegate {
        var parent: KotoIOSComposerEditor
        var rendering = false
        var renderedSelection: KotoComposerActiveTrigger?
        var lastUploading: Set<UUID> = []
        var lastScheme: ColorScheme?
        var lastSkills: Set<String>?
        var lastReferences: [String: KotoMindReferenceChipPresentation]?
        init(_ parent: KotoIOSComposerEditor) { self.parent = parent }

        func textView(_ textView: UITextView, shouldChangeTextIn range: NSRange, replacementText text: String) -> Bool {
            guard text == "\n", textView.markedTextRange == nil, let view = textView as? ComposerTextView else { return true }
            return view.handlePickerKey?(.keyboardReturnOrEnter) != true
        }

        private func source(in view: UITextView, item: UITextItem) -> String? {
            guard parent.skills != nil, item.range.length == 1, item.range.location < view.textStorage.length else { return nil }
            return view.textStorage.attribute(.kotoReferenceSource, at: item.range.location, effectiveRange: nil) as? String
        }

        func textView(_ textView: UITextView, primaryActionFor textItem: UITextItem,
                      defaultAction: UIAction) -> UIAction? {
            guard let source = source(in: textView, item: textItem) else { return defaultAction }
            return UIAction(title: "查看引用") { [weak self] _ in self?.parent.selection.reference = source }
        }

        func textView(_ textView: UITextView, menuConfigurationFor textItem: UITextItem,
                      defaultMenu: UIMenu) -> UITextItem.MenuConfiguration? {
            guard let source = source(in: textView, item: textItem) else { return .init(menu: defaultMenu) }
            let remove = UIAction(title: "移除引用") { [weak self, weak textView] _ in
                guard let self, let textView, self.source(in: textView, item: textItem) == source else { return }
                textView.selectedRange = textItem.range
                textView.deleteBackward()
            }
            let replace = UIAction(title: "替换引用") { [weak self, weak textView] _ in
                guard let self, let textView, self.source(in: textView, item: textItem) == source else { return }
                textView.selectedRange = textItem.range
                if source.hasPrefix("$") { self.parent.selection.startTrigger("$") }
                else { self.parent.selection.startFileSearch() }
            }
            return .init(menu: UIMenu(children: [replace, remove, defaultMenu]))
        }

        func textViewDidBeginEditing(_ textView: UITextView) {
            (textView as? ComposerTextView)?.protectEditing()
            parent.focus.wrappedValue = true
            refresh(textView)
        }

        func textViewDidEndEditing(_ textView: UITextView) {
            (textView as? ComposerTextView)?.finishEditing()
            parent.focus.wrappedValue = false
            refresh(textView)
        }

        func textViewDidChangeSelection(_ textView: UITextView) { refresh(textView) }

        func refresh(_ textView: UITextView) {
            guard !rendering, let view = textView as? ComposerTextView else { return }
            view.restoreTypingStyle()
            view.setNeedsLayout()
            renderedSelection = view.activeTrigger
            parent.selection.update(view)
        }

        func textViewDidChange(_ textView: UITextView) {
            guard !rendering, let view = textView as? ComposerTextView else { return }
            if view.markedTextRange == nil {
                let text = view.markdown(NSRange(location: 0, length: view.textStorage.length))
                parent.draft = text
                // A pasted link can complete without changing the active trigger.
                // Project it after UIKit finishes the edit, even if no SwiftUI update follows.
                if view.text.contains("](") {
                    Task { @MainActor [weak self, weak view] in
                        guard let self, let view, self.parent.selection.editor === view,
                              view.markedTextRange == nil, self.parent.draft == text else { return }
                        self.render(view)
                    }
                }
            }
            refresh(view)
            view.invalidateIntrinsicContentSize()
        }

        @ViewBuilder
        private func inlineChip(_ part: InlineDraftPart) -> some View {
            if let uri = part.reference {
                let ref = parent.mindReferences?[uri]
                HStack(spacing: 4) {
                    KotoIcon(ref?.icon ?? .link, size: KotoInlineChipMetrics.inlineReference.iconSize)
                    Text(ref?.title ?? uri).lineLimit(1).truncationMode(.middle)
                        .font(.system(size: KotoInlineChipMetrics.inlineReference.fontSize))
                }
                .frame(maxWidth: KotoInlineChipMetrics.inlineReference.maxChipWidth)
                .foregroundStyle(KotoDesignTokens.Colors.accentText)
            } else if case .file(let name, let path, let image) = part.file, path.hasPrefix("koto-attachment://") {
                KotoInlineChipView(segment: .file(basename: name, relativePath: name, isImage: image),
                                   style: .inlineReference, metrics: .inlineReference)
            } else if let segment = part.file {
                KotoInlineChipView(segment: segment, style: .inlineReference, metrics: .inlineReference)
            }
        }

        func render(_ view: ComposerTextView) {
            let draft = parent.draft
            let parts = InlineDraftPart.parse(draft, skills: parent.skills, mind: parent.mindReferences != nil)
            // Keep the skill being typed editable, including a prefix that is itself a skill.
            let trigger = view.activeTrigger
            let skillStart = trigger.flatMap { trigger -> Int? in
                guard trigger.kind == .skill else { return nil }
                return view.markdown(NSRange(location: 0, length: trigger.replaceUTF16Range.location)).utf16.count
            }
            var cursor = 0
            let chips = parts.map { part in
                defer { cursor += part.source.utf16.count }
                if case .skill = part.file, cursor == skillStart { return false }
                return part.file != nil || part.reference != nil
            }
            let projected = zip(parts, chips).map { part, chip in chip ? "\u{FFFC}" : part.source }.joined()
            let original = view.markdown(NSRange(location: 0, length: view.textStorage.length))
            guard lastUploading != parent.uploading || view.text != projected || draft != original || lastScheme != parent.scheme || lastSkills != parent.skills || lastReferences != parent.mindReferences else { return }
            rendering = true
            defer { rendering = false }
            lastUploading = parent.uploading
            lastScheme = parent.scheme
            lastSkills = parent.skills
            lastReferences = parent.mindReferences
            let selection = view.selectedRange
            let start = view.markdown(NSRange(location: 0, length: selection.location)).utf16.count
            let end = start + view.markdown(selection).utf16.count
            var offsets = [start, end]
            let output = NSMutableAttributedString()
            let font = UIFont.preferredFont(forTextStyle: .body)
            let attributes = view.bodyAttributes
            var position = 0
            for (part, isChip) in zip(parts, chips) {
                let length = part.source.utf16.count
                defer { position += length }
                if !isChip {
                    output.append(NSAttributedString(string: part.source, attributes: attributes))
                    continue
                }
                for (i, offset) in [start, end].enumerated() where offset > position {
                    offsets[i] -= min(length, offset - position) - 1
                }
                let uploading = !parent.uploading.isEmpty &&
                    !DraftAttachmentToken.ids(in: part.source).isDisjoint(with: parent.uploading)
                // Reserve the animated indicator's space inside the atomic tag, even at a line break.
                let chip = inlineChip(part).padding(.trailing, uploading ? ComposerTextView.spinnerSpace : 0)
                    .fixedSize().environment(\.colorScheme, parent.scheme)
                let renderer = ImageRenderer(content: chip)
                renderer.scale = view.traitCollection.displayScale
                let attachment = uploading ? UploadAttachment() : NSTextAttachment()
                attachment.image = renderer.uiImage
                let size = attachment.image?.size ?? .zero
                attachment.bounds = CGRect(x: 0, y: (font.capHeight - size.height) / 2, width: size.width, height: size.height)
                let token = NSMutableAttributedString(attachment: attachment)
                token.addAttributes(attributes, range: NSRange(location: 0, length: 1))
                token.addAttribute(.kotoReferenceSource, value: part.source, range: NSRange(location: 0, length: 1))
                output.append(token)
            }
            view.tracksUploads = !parent.uploading.isEmpty
            view.textStorage.setAttributedString(output)
            view.setNeedsLayout()
            view.selectedRange = original == draft
                ? NSRange(location: offsets[0], length: offsets[1] - offsets[0])
                : NSRange(location: output.length, length: 0)
            view.restoreTypingStyle()
            view.invalidateIntrinsicContentSize()
        }
    }
}

extension KotoProjectFileSearchEntry {
    var composerItem: KotoComposerPickerItem {
        func withSlash(_ value: String) -> String {
            isDirectory == true && !value.hasSuffix("/") ? value + "/" : value
        }
        return .file(relativePath: withSlash(relativePath), basename: withSlash(basename),
                     directory: directory, isImage: isImage, fileExtension: fileExtension ?? "")
    }
}

struct ProjectCompletions: View {
    let model: KotoIOSModel
    let machine: String
    let harness: KotoHarnessId
    let cwd: String
    let trigger: KotoComposerActiveTrigger
    let selection: ComposerSelection

    let commands: KotoSessionCommands
    let run: (KotoSessionCommands.Action) -> Void

    private struct Request: Equatable {
        let machine: String
        let harness: KotoHarnessId
        let cwd: String
        let fileQuery: String?
    }

    @State private var response: (Request, [KotoComposerPickerItem])?

    private var request: Request {
        Request(machine: machine, harness: harness, cwd: cwd,
                fileQuery: trigger.kind == .file ? trigger.query : nil)
    }

    private var items: [KotoComposerPickerItem]? {
        if trigger.kind == .file { return response?.0 == request ? response?.1 : nil }
        guard let skills = model.store.harnessSkillCatalog(
            machineId: machine, harnessId: harness, cwd: cwd
        ) else { return nil }
        var names: [String: String] = [:]
        let choices = skills.filter { !$0.name.contains(where: \.isWhitespace) }.map { skill in
            let item = KotoComposerPickerItem.skill(
                name: skill.name, description: skill.description, scope: skill.scope == .project ? .project : .user,
                userInvocationOnly: skill.userInvocationOnly
            )
            names[item.id] = skill.displayName
            return item
        }
        return KotoComposerMentionEngine.filterSkills(
            choices, triggerKind: trigger.kind, query: trigger.query, displayNames: names
        )
    }

    private func choose(_ item: KotoComposerPickerItem) {
        guard selection.trigger == trigger else { return }
        if case .command = item {
            guard let action = commands.action(for: item), selection.insert(item.insertionToken) else { return }
            run(action)
        } else {
            _ = selection.insert(item.insertionToken + " ")
        }
    }

    var body: some View {
        let matches = items
        let choices = commands.items(trigger.kind, query: trigger.query, skills: matches ?? [])
        let key = request
        ComposerCompletionPicker(
            trigger: trigger, selection: selection, choices: choices,
            loading: key.fileQuery != nil && matches == nil,
            emptyLabel: key.fileQuery != nil ? "没有找到文件" : (matches == nil ? nil : "没有匹配项"),
            disabled: { item in
                if case .command = item { return commands.action(for: item) == nil }
                return false
            },
            opensSettings: { commands.action(for: $0) == .sessionSettings },
            choose: choose
        )
        .task(id: key) {
            if let query = key.fileQuery {
                let files = await model.store.searchProjectFiles(machineId: key.machine, cwd: key.cwd, query: query)
                guard !Task.isCancelled else { return }
                response = (key, files.map(\.composerItem))
            } else {
                _ = await model.store.fetchHarnessSkills(machineId: key.machine, harnessId: key.harness, cwd: key.cwd)
            }
        }
    }
}

struct ComposerCompletionPicker: View {
    let trigger: KotoComposerActiveTrigger
    let selection: ComposerSelection
    let choices: [KotoComposerPickerItem]
    var loading = false
    var emptyLabel: String?
    var notice: String? = nil
    var disabled: (KotoComposerPickerItem) -> Bool = { _ in false }
    var opensSettings: (KotoComposerPickerItem) -> Bool = { _ in false }
    let choose: (KotoComposerPickerItem) -> Void

    @State private var highlight: String?

    private struct PickerContent: Equatable {
        let trigger: KotoComposerActiveTrigger
        let choices: [KotoComposerPickerItem]
    }

    private func keyPressed(_ code: UIKeyboardHIDUsage, choices: [KotoComposerPickerItem]) -> Bool {
        guard selection.editor?.activeTrigger == trigger, !choices.isEmpty else { return false }
        let index = choices.firstIndex { $0.id == highlight } ?? 0
        switch code {
        case .keyboardUpArrow, .keyboardDownArrow:
            let step = code == .keyboardUpArrow ? -1 : 1
            highlight = choices[(index + step + choices.count) % choices.count].id
        case .keyboardEscape:
            _ = selection.insert("")
        case .keyboardRightArrow:
            guard opensSettings(choices[index]) else { return false }
            choose(choices[index])
        case .keyboardReturnOrEnter, .keypadEnter: choose(choices[index])
        default: return false
        }
        return true
    }

    var body: some View {
        let selected = choices.first { $0.id == highlight } ?? choices.first
        ComposerSuggestions(
            items: choices,
            loading: loading,
            emptyLabel: notice ?? emptyLabel,
            notice: notice,
            highlighted: selected?.id,
            disabled: disabled,
            select: choose
        ) { choice in
            switch choice {
            case .file(let path, let name, let folder, _, _):
                if path.hasSuffix("/") { KotoIcon(.folder) }
                else { KotoFileIcon(path: path) }
                ComposerSuggestionLabel(title: name, detail: folder)
            case .skill(let name, let description, let scope, _):
                KotoIcon(.zap, color: KotoDesignTokens.Colors.iconSecondary)
                ComposerSuggestionLabel(title: name, detail: scope.displayLabel + " · " + description)
            case .command(_, let title, let detail):
                ComposerSuggestionLabel(title: title, detail: detail)
            }
        }
        .onChange(of: trigger) { highlight = nil }
        .onChange(of: PickerContent(trigger: trigger, choices: choices), initial: true) {
            guard trigger.kind == .slash else { selection.editor?.handlePickerKey = nil; return }
            selection.editor?.handlePickerKey = { keyPressed($0, choices: choices) }
        }
        .onDisappear { selection.editor?.handlePickerKey = nil }
    }
}

struct ComposerSuggestions<Item: Identifiable, Row: View>: View {
    let items: [Item]
    var loading = false
    var emptyLabel: String? = nil
    var notice: String? = nil
    var highlighted: Item.ID? = nil
    var disabled: (Item) -> Bool = { _ in false }
    let select: (Item) -> Void
    @ViewBuilder let row: (Item) -> Row

    var body: some View {
        let panelInset: CGFloat = 8
        let panelHeight = min(242, CGFloat(max(1, items.count)) * 56)
        // Keep a stable container while the asynchronous search has no rows.
        VStack(spacing: 0) {
            if loading || !items.isEmpty || emptyLabel != nil {
                Group {
                    if loading {
                        ProgressView("正在查找文件…")
                            .progressViewStyle(.circular)
                            .controlSize(.small)
                    } else if items.isEmpty, let emptyLabel {
                        Text(emptyLabel).font(.subheadline).foregroundStyle(.secondary)
                    } else {
                        ScrollViewReader { proxy in
                            ScrollView {
                                LazyVStack(spacing: 0) {
                                    if let notice {
                                        Text(notice).font(.footnote).foregroundStyle(.secondary)
                                    }
                                    ForEach(items) { item in
                                        Button { select(item) } label: {
                                            HStack(spacing: 12) { row(item) }
                                                .padding(9)
                                                .frame(maxWidth: .infinity, minHeight: 50, alignment: .leading)
                                                .contentShape(Rectangle())
                                        }
                                        .buttonStyle(.plain)
                                        .disabled(disabled(item))
                                        .background(item.id == highlighted ? KotoDesignTokens.Colors.fillHover : .clear,
                                                    in: RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.xxl, style: .continuous))
                                        .id(item.id)
                                    }
                                }
                            }
                            .onChange(of: highlighted) { if let highlighted { proxy.scrollTo(highlighted) } }
                        }
                    }
                }
                .frame(maxWidth: .infinity)
                .frame(height: panelHeight)
                .padding(panelInset)
                .kotoFloatingComposerGlass(cornerRadius: KotoDesignTokens.Radius.settingsCard)
            }
        }
        // Anchor the panel's bottom above the editor without enlarging its safe-area bar.
        .fixedSize(horizontal: false, vertical: true)
        .offset(y: -(panelHeight + 2 * panelInset + 6))
    }
}

struct ComposerSuggestionLabel: View {
    let title: String
    let detail: String

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(title).font(.body)
            if !detail.isEmpty { Text(detail).font(.caption).foregroundStyle(.secondary) }
        }
        .lineLimit(1)
        .truncationMode(.middle)
    }
}
