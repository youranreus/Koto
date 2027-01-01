import WebKit

@MainActor public enum KotoReaderSVG {
    /// Use WebKit's image decoder, never navigate to the supplied document.
    /// This view has no Koto message handlers or shared storage. Only our
    /// fixed program runs in the isolated client world.
    public static func bitmap(_ data: Data, maxPixel: Int) async throws -> Data {
        guard maxPixel > 0, maxPixel <= 4096, data.count <= 16 * 1024 * 1024,
              String(decoding: data.prefix(4096), as: UTF8.self).contains("<svg") else {
            throw KotoSessionFileFailure.damaged
        }
        try Task.checkCancellation()
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.defaultWebpagePreferences.allowsContentJavaScript = false
        let view = WKWebView(frame: .zero, configuration: config)
        let encoded = try await view.callAsyncJavaScript("""
            const img = new Image();
            img.src = "data:image/svg+xml;base64," + source;
            await img.decode();
            const w = img.naturalWidth, h = img.naturalHeight;
            if (!w || !h || w * h > 64000000) return null;
            const scale = limit / Math.max(w, h);
            const canvas = document.createElement("canvas");
            canvas.width = Math.max(1, Math.round(w * scale));
            canvas.height = Math.max(1, Math.round(h * scale));
            canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
            return canvas.toDataURL("image/png").split(",")[1];
            """, arguments: ["source": data.base64EncodedString(), "limit": maxPixel], in: nil, contentWorld: .defaultClient)
        try Task.checkCancellation()
        guard let string = encoded as? String, let bytes = Data(base64Encoded: string) else {
            throw KotoSessionFileFailure.damaged
        }
        return bytes
    }
}
