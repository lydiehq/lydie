import ImageIO
import LydieCore
import UniformTypeIdentifiers
import WidgetKit

// What the queue of shared things asks of the system.
@MainActor
func provideCapture(to core: Core) {
    core.provide("widgets.reload") { _ in
        WidgetCenter.shared.reloadAllTimelines()
        return "null"
    }
    // HEIC and the like, which only Apple's systems draw. Without the photo's metadata: only its orientation,
    // applied.
    core.provide("image.jpeg") { json in
        struct Ask: Decodable { let path: String, to: String }
        let ask = try JSONDecoder().decode(Ask.self, from: Data(json.utf8))
        guard let source = CGImageSourceCreateWithURL(URL(fileURLWithPath: ask.path) as CFURL, nil),
            let image = CGImageSourceCreateThumbnailAtIndex(
                source, 0,
                [
                    kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true,
                    kCGImageSourceThumbnailMaxPixelSize: 4096,
                ] as CFDictionary),
            let target = CGImageDestinationCreateWithURL(URL(fileURLWithPath: ask.to) as CFURL, UTType.jpeg.identifier as CFString, 1, nil)
        else { throw CoreError(message: "The image could not be read.") }
        CGImageDestinationAddImage(target, image, [kCGImageDestinationLossyCompressionQuality: 0.88] as CFDictionary)
        guard CGImageDestinationFinalize(target) else { throw CoreError(message: "The image could not be read.") }
        return "null"
    }
}
