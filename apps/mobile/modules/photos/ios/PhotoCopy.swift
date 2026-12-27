import Foundation
import ImageIO
import UniformTypeIdentifiers

struct UnreadablePhoto: LocalizedError {
    var errorDescription: String? { "This image could not be read" }
}

// A copy of an image for a page: upright, no side longer than `maxSide`, and only its pixels, so
// neither the place it was taken at nor the camera's other notes. Read at the size it is written,
// which keeps a 48-megapixel photo out of memory.
func photoCopy(of url: URL, maxSide: Int, quality: Double, in folder: URL) throws -> (url: URL, contentType: String) {
    guard let source = CGImageSourceCreateWithURL(url as CFURL, nil),
        let type = CGImageSourceGetType(source).flatMap({ UTType($0 as String) }),
        let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
        let width = properties[kCGImagePropertyPixelWidth] as? Int,
        let height = properties[kCGImagePropertyPixelHeight] as? Int
    else { throw UnreadablePhoto() }
    let name = folder.appendingPathComponent(UUID().uuidString)
    // Its frames would be lost. The format has no place for metadata of a camera.
    if type == .gif {
        let copy = name.appendingPathExtension("gif")
        try FileManager.default.copyItem(at: url, to: copy)
        return (copy, "image/gif")
    }
    let options: [CFString: Any] = [
        kCGImageSourceCreateThumbnailFromImageAlways: true,
        kCGImageSourceCreateThumbnailWithTransform: true,
        kCGImageSourceShouldCacheImmediately: true,
        kCGImageSourceThumbnailMaxPixelSize: min(maxSide, max(width, height)),
    ]
    guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else {
        throw UnreadablePhoto()
    }
    let isPNG = type == .png || properties[kCGImagePropertyHasAlpha] as? Bool == true
    let format: UTType = isPNG ? .png : .jpeg
    let copy = name.appendingPathExtension(isPNG ? "png" : "jpg")
    guard let destination = CGImageDestinationCreateWithURL(copy as CFURL, format.identifier as CFString, 1, nil) else {
        throw UnreadablePhoto()
    }
    CGImageDestinationAddImage(destination, image, [kCGImageDestinationLossyCompressionQuality: quality] as CFDictionary)
    guard CGImageDestinationFinalize(destination) else { throw UnreadablePhoto() }
    return (copy, isPNG ? "image/png" : "image/jpeg")
}
