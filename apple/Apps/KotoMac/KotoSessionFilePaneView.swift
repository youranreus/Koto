import AppKit
import KotoCore
import KotoDesign
import SwiftUI

struct KotoSessionFilePaneView: View {
    let store: KotoStore
    let sessionID: String
    let pane: KotoSessionFilePane

    var body: some View {
        VStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.sm) {
            HStack {
                Text("文件").font(KotoDesignTokens.Typography.bodyCompact.weight(.semibold))
                Spacer()
                if pane.pendingLocation == nil, pane.failure == nil, let tab = pane.selectedTab {
                    Button("引用选区") { store.quoteSessionFileSelection(sessionID: sessionID) }
                        .disabled(!tab.canQuoteSelection)
                        .kotoPointerCursor()
                }
                closeButton("收起文件") { store.hideSessionFiles(sessionID: sessionID) }
            }
            .padding(.horizontal, KotoDesignTokens.Spacing.md)
            .padding(.top, KotoDesignTokens.Spacing.sm)

            if !pane.tabs.isEmpty {
                ScrollView(.horizontal) {
                    HStack(spacing: KotoDesignTokens.Spacing.xs) {
                        ForEach(pane.tabs) { tab in
                            HStack(spacing: KotoDesignTokens.Spacing.xs) {
                                Button {
                                    store.selectSessionFile(path: tab.path, sessionID: sessionID)
                                } label: {
                                    Text(tab.path.split(separator: "/").last.map(String.init) ?? tab.path)
                                        .lineLimit(1)
                                }
                                .buttonStyle(.plain)
                                .kotoPointerCursor()
                                .help(tab.path)
                                closeButton("关闭文件") { store.closeSessionFile(path: tab.path, sessionID: sessionID) }
                            }
                            .padding(KotoDesignTokens.Spacing.xs)
                            .background(
                                pane.selectedPath == tab.path ? KotoDesignTokens.Colors.fillHover : .clear,
                                in: RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.md, style: .continuous)
                            )
                        }
                    }
                    .padding(.horizontal, KotoDesignTokens.Spacing.md)
                }
                .font(KotoDesignTokens.Typography.caption)
            }

            if let location = pane.pendingLocation {
                status("正在读取文件…", path: location.path)
            } else if let failure = pane.failure {
                status(message(for: failure))
            } else if let tab = pane.selectedTab {
                fileContent(tab)
            }
        }
        .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .background(KotoDesignTokens.Colors.paneBackground)
    }

    private func fileContent(_ tab: KotoSessionFileTab) -> some View {
        let lines = tab.lines
        let start = tab.snapshot.startLine
        let end = tab.snapshot.endLine
        return VStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.sm) {
            Text(verbatim: tab.path)
                .lineLimit(1)
                .truncationMode(.middle)
                .help(tab.path)
            if tab.snapshot.truncated {
                Text("文件内容已截断")
            }
            if lines.isEmpty {
                if tab.targetLines != nil {
                    Text(tab.snapshot.truncated ? "指定行未能载入" : "文件中没有指定行")
                } else {
                    Text("文件为空")
                }
            } else {
                if let target = tab.targetLines, target.upperBound > end {
                    Text(tab.snapshot.truncated ? "部分指定行未能载入" : "部分指定行超出文件范围")
                }
                Text("点按选行，按住 Shift 点按可选范围")
                ScrollViewReader { proxy in
                    ScrollView([.vertical, .horizontal]) {
                        VStack(alignment: .leading, spacing: 0) {
                            ForEach(lines.indices, id: \.self) { offset in
                                let number = start + offset
                                let selected = tab.selection?.contains(number) == true
                                let highlighted = tab.targetLines?.contains(number) == true
                                Button {
                                    store.selectSessionFileLine(number, extending: NSEvent.modifierFlags.contains(.shift), sessionID: sessionID)
                                } label: {
                                    HStack(spacing: KotoDesignTokens.Spacing.md) {
                                        Text(verbatim: String(number))
                                            .monospacedDigit()
                                            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                                            .frame(minWidth: 40, alignment: .trailing)
                                        Text(verbatim: lines[offset].isEmpty ? " " : lines[offset])
                                            .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                                            .fixedSize()
                                    }
                                    .font(KotoDesignTokens.Typography.codeBlock)
                                    .padding(.vertical, KotoDesignTokens.Spacing.xxs)
                                    .frame(maxWidth: .infinity, alignment: .leading)
                                    .background(selected ? KotoDesignTokens.Colors.linkHoverBackground : highlighted ? KotoDesignTokens.Colors.fillHover : .clear)
                                    .contentShape(Rectangle())
                                }
                                .buttonStyle(.plain)
                                .kotoPointerCursor()
                                .accessibilityAddTraits(selected ? .isSelected : [])
                                .id(number)
                            }
                        }
                    }
                    .onChange(of: tab.targetLines, initial: true) { _, target in
                        if let target { proxy.scrollTo(target.lowerBound, anchor: .top) }
                    }
                }
                .id(tab.path)
            }
        }
        .font(KotoDesignTokens.Typography.caption)
        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
        .padding(.horizontal, KotoDesignTokens.Spacing.md)
    }

    private func status(_ text: String, path: String? = nil) -> some View {
        VStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.xs) {
            if let path { Text(verbatim: path).lineLimit(1).truncationMode(.middle) }
            Text(text)
        }
        .font(KotoDesignTokens.Typography.bodyCompact)
        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
        .padding(KotoDesignTokens.Spacing.md)
    }

    private func message(for failure: KotoSessionFileFailure) -> String {
        switch failure {
        case .offline: "目标设备离线，无法读取文件"
        case .forbidden: "没有权限读取此文件"
        case .notFound: "找不到此文件"
        case .unsupported: "此文件无法作为文本预览"
        case .failed: "读取文件失败"
        }
    }

    private func closeButton(_ label: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            KotoIcon(.x, size: KotoDesignTokens.Icon.Size.xs)
        }
        .buttonStyle(.plain)
        .kotoPointerCursor()
        .accessibilityLabel(label)
        .help(label)
    }
}
