import UIKit
import VisionKit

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
