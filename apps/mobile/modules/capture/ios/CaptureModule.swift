import ExpoModulesCore
import ImageIO
import UniformTypeIdentifiers

// The quick action the app was opened with, until JavaScript asks. With scenes, UIKit reports one that
// starts the app before there is any JavaScript, and expo-quick-actions looks for it in the launch
// options, where it no longer is.
final class PendingShortcut {
    static let changed = Notification.Name("co.lydie.capture.shortcut")
    private static let lock = NSLock()
    private static var href: String?

    static func put(_ value: String) {
        lock.withLock { href = value }
        NotificationCenter.default.post(name: changed, object: nil)
    }

    static func take() -> String? {
        lock.withLock {
            defer { href = nil }
            return href
        }
    }
}

public class CaptureAppDelegate: ExpoAppDelegateSubscriber {
    public func application(
        _ application: UIApplication,
        performActionFor shortcutItem: UIApplicationShortcutItem,
        completionHandler: @escaping (Bool) -> Void
    ) {
        let href = shortcutItem.userInfo?["href"] as? String
        if let href { PendingShortcut.put(href) }
        completionHandler(href != nil)
    }
}

struct ImageNotReadable: LocalizedError {
    var errorDescription: String? { "The image could not be read." }
}

public class CaptureModule: Module {
    private var observer: NSObjectProtocol?

    public func definition() -> ModuleDefinition {
        Name("Capture")

        Events("onShortcut")

        OnStartObserving { [weak self] in
            self?.observer = NotificationCenter.default.addObserver(
                forName: PendingShortcut.changed, object: nil, queue: nil
            ) { _ in self?.sendEvent("onShortcut", [:]) }
        }

        OnStopObserving {
            self.observer.map(NotificationCenter.default.removeObserver)
            self.observer = nil
        }

        Function("takeShortcut") { PendingShortcut.take() }

        // HEIC and the like, which only Apple's systems draw. Without the photo's metadata: only its
        // orientation, applied.
        AsyncFunction("writeJPEG") { (from: String, to: String) in
            guard let input = URL(string: from), let output = URL(string: to),
                  let source = CGImageSourceCreateWithURL(input as CFURL, nil),
                  let image = CGImageSourceCreateThumbnailAtIndex(source, 0, [
                      kCGImageSourceCreateThumbnailFromImageAlways: true,
                      kCGImageSourceCreateThumbnailWithTransform: true,
                      kCGImageSourceThumbnailMaxPixelSize: 4096,
                  ] as CFDictionary),
                  let target = CGImageDestinationCreateWithURL(
                      output as CFURL, UTType.jpeg.identifier as CFString, 1, nil)
            else { throw ImageNotReadable() }
            CGImageDestinationAddImage(target, image, [
                kCGImageDestinationLossyCompressionQuality: 0.88,
            ] as CFDictionary)
            guard CGImageDestinationFinalize(target) else { throw ImageNotReadable() }
        }
    }
}
