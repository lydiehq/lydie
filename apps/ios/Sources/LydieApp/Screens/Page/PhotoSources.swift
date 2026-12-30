import Foundation
import ImageIO
import UIKit
import UniformTypeIdentifiers
import VisionKit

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

// The system's document scanner, once: a JPEG for each page, none when it was cancelled.
final class DocumentScan: NSObject, VNDocumentCameraViewControllerDelegate {
    private var done: ((Result<[URL], Error>) -> Void)?
    // The scanner holds its delegate weakly.
    private var held: DocumentScan?

    static func start(over presenter: UIViewController, done: @escaping (Result<[URL], Error>) -> Void) {
        let scan = DocumentScan()
        scan.done = done
        scan.held = scan
        let camera = VNDocumentCameraViewController()
        camera.delegate = scan
        presenter.present(camera, animated: true)
    }

    private func finish(_ camera: UIViewController, _ result: Result<[URL], Error>) {
        let done = done
        self.done = nil
        held = nil
        camera.dismiss(animated: true) { done?(result) }
    }

    func documentCameraViewController(_ camera: VNDocumentCameraViewController, didFinishWith scan: VNDocumentCameraScan) {
        finish(camera, Result {
            try (0..<scan.pageCount).map { index in
                // A page is tens of megabytes until it is a file.
                try autoreleasepool {
                    let url = FileManager.default.temporaryDirectory.appendingPathComponent("\(UUID().uuidString).jpg")
                    guard let data = scan.imageOfPage(at: index).jpegData(compressionQuality: 0.9) else {
                        throw UnreadablePhoto()
                    }
                    try data.write(to: url)
                    return url
                }
            }
        })
    }

    func documentCameraViewControllerDidCancel(_ camera: VNDocumentCameraViewController) {
        finish(camera, .success([]))
    }

    func documentCameraViewController(_ camera: VNDocumentCameraViewController, didFailWithError error: Error) {
        finish(camera, .failure(error))
    }
}
