import SwiftUI

#if canImport(AppKit)
import AppKit
#elseif canImport(UIKit)
import UIKit
#endif

/// Bundled visual assets dedicated to KotoMac's 5-step onboarding experience.
public enum KotoOnboardingAssets: Sendable {
    public static let mascotResourceName = "onboarding-mascot"
    public static let keychainPromptResourceName = "onboarding-keychain-prompt"

    public static var mascotURL: URL? {
        Bundle.module.url(forResource: mascotResourceName, withExtension: "png")
    }

    public static var keychainPromptURL: URL? {
        Bundle.module.url(forResource: keychainPromptResourceName, withExtension: "png")
    }

    #if canImport(AppKit)
    @MainActor
    private static var cachedImages: [String: NSImage] = [:]

    @MainActor
    public static func image(named resourceName: String) -> Image? {
        if let cached = cachedImages[resourceName] {
            return Image(nsImage: cached)
        }
        guard let url = Bundle.module.url(forResource: resourceName, withExtension: "png"),
              let nsImage = NSImage(contentsOf: url) else {
            return nil
        }
        cachedImages[resourceName] = nsImage
        return Image(nsImage: nsImage)
    }

    @MainActor
    public static var mascotImage: Image? {
        image(named: mascotResourceName)
    }

    @MainActor
    public static var keychainPromptImage: Image? {
        image(named: keychainPromptResourceName)
    }
    #elseif canImport(UIKit)
    @MainActor
    public static func image(named resourceName: String) -> Image? {
        guard let url = Bundle.module.url(forResource: resourceName, withExtension: "png"),
              let uiImage = UIImage(contentsOfFile: url.path) else {
            return nil
        }
        return Image(uiImage: uiImage)
    }

    @MainActor
    public static var mascotImage: Image? {
        image(named: mascotResourceName)
    }

    @MainActor
    public static var keychainPromptImage: Image? {
        image(named: keychainPromptResourceName)
    }
    #endif
}
