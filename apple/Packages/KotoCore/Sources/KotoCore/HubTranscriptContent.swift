import CryptoKit
import Foundation
import KotoProtocol

extension HubConnectionRouter {
    // Only hydrate explicitly opened history. List previews use the inline summary.
    func readTranscriptContent(_ entry: KotoHubTranscriptEntry) async throws -> KotoHubTranscriptEntry {
        let invalid = KotoCoreError.decodingFailed("会话内容不完整，请重试")
        guard case .object(let ref) = entry.payload["contentRef"],
              case .int(let count) = ref["partCount"], count > 0,
              case .int(let length) = ref["bytes"], length >= count,
              case .string(let digest) = ref["sha256"] else { throw invalid }
        var data = Data()
        for index in 0..<count {
            try Task.checkCancellation()
            let params: [String: KotoJSONValue] = [
                "sessionId": .string(entry.sessionId), "machineId": .string(entry.machineId),
                "epochId": .string(entry.epochId), "sessionSeq": .int(entry.sessionSeq),
                "index": .int(index),
            ]
            let result: [String: Data] = try await sendRequest(method: "hub.session.content", params: params)
            guard let bytes = result["data"], !bytes.isEmpty, bytes.count <= length - data.count else {
                throw invalid
            }
            data.append(bytes)
        }
        guard data.count == length,
              SHA256.hash(data: data).map({ String(format: "%02x", $0) }).joined() == digest else { throw invalid }
        let payload = try JSONDecoder().decode([String: KotoJSONValue].self, from: data)
        let text: String?
        if case .string(let full) = payload["text"] { text = full } else { text = entry.text }
        return .init(sessionId: entry.sessionId, machineId: entry.machineId,
                     sessionSeq: entry.sessionSeq, epochId: entry.epochId, event: entry.event,
                     turnId: entry.turnId, role: entry.role, text: text, payload: payload,
                     timestamp: entry.timestamp)
    }
}
