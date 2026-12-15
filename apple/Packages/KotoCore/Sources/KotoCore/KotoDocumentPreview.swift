import Foundation
import KotoProtocol

public enum KotoDocumentFormat: Sendable {
    case markdown, svg, image, pdf

    public init?(path: String) {
        switch (path as NSString).pathExtension.lowercased() {
        case "md", "markdown": self = .markdown
        case "svg": self = .svg
        case "pdf": self = .pdf
        case "png", "jpg", "jpeg", "gif", "webp", "heic", "heif", "tif", "tiff", "bmp", "avif": self = .image
        default: return nil
        }
    }

    public var requiresBinary: Bool { self == .image || self == .pdf }
    public static let maxBytes = 2 * 1024 * 1024
}

extension KotoStore {
    /// A line jump or a paged read is not a complete document. Fetch the
    /// original bytes at the same revision instead of rendering a fragment.
    public func documentPreview(for tab: KotoSessionFileTab, sessionID: String) async throws(KotoSessionFileFailure) -> Data {
        let page = tab.snapshot
        guard let session = sessionsById[sessionID], session.projectId == page.projectId,
              session.machineId == page.machineId,
              let format = KotoDocumentFormat(path: page.path) else { throw .forbidden }
        var result = page
        if !format.requiresBinary {
            if page.startLine == 1, !page.truncated, page.firstLinePartial != true, page.endLine == page.totalLines {
                return Data(page.content.utf8)
            }
            guard let revision = page.revision else { throw .unsupported }
            do {
                result = try await sendRoutedMachineRequest(
                    targetMachineId: session.machineId, method: "project.file.read",
                    params: KotoProjectFileReadParams(
                        preview: true, projectId: session.projectId, path: page.path,
                        sessionId: sessionID, revision: revision
                    )
                )
            } catch {
                throw KotoSessionFileFailure(error)
            }
            guard result.machineId == page.machineId, result.projectId == page.projectId,
                  result.path == page.path, result.revision == revision else { throw .failed }
        }
        guard let encoded = result.previewBase64 else { throw .unsupported }
        guard let data = Data(base64Encoded: encoded), data.count == result.byteLength else { throw .damaged }
        guard data.count <= KotoDocumentFormat.maxBytes else { throw .tooLarge }
        return data
    }
}
