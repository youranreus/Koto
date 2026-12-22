import Foundation

public enum AttachmentPreview {
    public static func gallery(selected: String, imageIDs: [String], inlineIDs: [String]) -> [String] {
        var remaining = Set(imageIDs)
        guard remaining.contains(selected) else { return [selected] }
        return (inlineIDs + imageIDs).filter { remaining.remove($0) != nil }
    }

    /// Caller owns the task lifetime, including cancellation on a route change.
    @MainActor public static func fetch(
        sleep: (Int) async throws -> Void = { try await Task.sleep(for: .seconds($0)) },
        request: () async throws -> AttachmentDownloadResult
    ) async -> Data? {
        var delay = 1
        while !Task.isCancelled {
            do {
                switch try await request() {
                case .available(let data, _): return Task.isCancelled ? nil : data
                case .expired: return nil
                case .notFound: break // The backup may still be in flight.
                }
            } catch {
                guard transient(error) else { return nil }
            }
            guard !Task.isCancelled else { return nil }
            do { try await sleep(delay) } catch { return nil }
            delay = min(30, delay * 2)
        }
        return nil
    }

    private static func transient(_ error: Error) -> Bool {
        if let network = error as? URLError {
            switch network.code {
            case .timedOut, .networkConnectionLost, .notConnectedToInternet, .cannotConnectToHost,
                 .cannotFindHost, .dnsLookupFailed, .dataNotAllowed: return true
            default: return false
            }
        }
        guard let failure = error as? KotoCoreError else { return false }
        switch failure {
        case .readOnlyDisconnected, .transportClosed, .timeout: return true
        case .wire(let response):
            switch response.code {
            case .timeout, .machineDisconnected, .rateLimited: return true
            case .internalError: return response.retryable
            default: return false
            }
        default: return false
        }
    }
}
