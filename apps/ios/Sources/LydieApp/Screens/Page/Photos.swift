import AVFoundation
import LydieCore
import PhotosUI
import UIKit
import VisionKit

// Photos put into a page. Offered where the core says so (`TextState.takesPhotos`, off in `PHOTOS_ON` until a
// phone has run it).
@MainActor
final class Photos: NSObject {
    enum Source: String, CaseIterable, Identifiable {
        case library, camera, scan, clipboard
        var id: Self { self }
        var label: String {
            switch self {
            case .library: "Photo"
            case .camera: "Take photo"
            case .scan: "Scan document"
            case .clipboard: "Paste image"
            }
        }
        var symbol: String {
            switch self {
            case .library: "photo"
            case .camera: "camera"
            case .scan: "doc.viewfinder"
            case .clipboard: "doc.on.clipboard"
            }
        }
        @MainActor static var here: [Source] {
            allCases.filter {
                switch $0 {
                case .library: true
                case .camera: UIImagePickerController.isSourceTypeAvailable(.camera)
                case .scan: VNDocumentCameraViewController.isSupported
                case .clipboard: UIPasteboard.general.hasImages
                }
            }
        }
    }
    private struct Picked: Encodable { let path: String, contentType: String, name: String? }
    private struct Refused: Error {}

    // One at a time: two pickers cannot be open, and photos go in in the order they were chosen.
    private static var isBusy = false
    private var waiting: CheckedContinuation<[(url: URL, name: String?)], Error>?

    static func add(_ source: Source, to text: PageText, _ shell: Shell) { run(source, text, shell) { try await Photos().pick(source) } }
    static func paste(_ files: [URL], to text: PageText, _ shell: Shell) { run(.clipboard, text, shell) { files.map { ($0, nil) } } }

    private static func run(_ source: Source, _ text: PageText, _ shell: Shell, _ pick: @escaping () async throws -> [(url: URL, name: String?)]) {
        guard !isBusy else { return }
        isBusy = true
        Task {
            defer { isBusy = false }
            do {
                let picked = try await pick()
                if !picked.isEmpty { try await store(picked, source, text, shell) }
            } catch is Refused {
                shell.ask("Lydie may not use the camera", detail: "You can allow it in Settings.", confirm: "Open Settings", isDestructive: false) {
                    if $0, let url = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(url) }
                }
            } catch { shell.say(.error, "Could not add the photo", detail: error.localizedDescription) }
        }
    }

    private static func store(_ picked: [(url: URL, name: String?)], _ source: Source, _ text: PageText, _ shell: Shell) async throws {
        struct Ask: Encodable { let text: Int, source: String, picked: [Picked] }
        struct Result: Decodable { let failed: Int, lost: Bool, error: String? }
        // One after another: a photo takes tens of megabytes while it is read.
        let copies = await Task.detached(priority: .userInitiated) {
            picked.map { photo -> Picked? in
                defer { try? FileManager.default.removeItem(at: photo.url) }
                // Longer than any iPhone's screenshot, so those keep their pixels.
                guard let copy = try? autoreleasepool(invoking: { try photoCopy(of: photo.url, maxSide: 3_000, quality: 0.82, in: .temporaryDirectory) }) else { return nil }
                return Picked(path: copy.url.path(percentEncoded: false), contentType: copy.contentType, name: photo.name)
            }
        }.value
        let readable = copies.compactMap { $0 }
        var failed = copies.count - readable.count
        var why = failed > 0 ? UnreadablePhoto().errorDescription : nil
        if !readable.isEmpty {
            let result = try await text.core.call("addPhotos", Ask(text: text.number, source: source.rawValue, picked: readable), as: Result.self)
            if result.lost { return shell.say(.error, "The photo was not added", detail: "The page was closed first.") }
            failed += result.failed
            why = result.error ?? why
        }
        if failed > 0 { shell.say(.error, picked.count == 1 ? "Could not add the photo" : "Could not add \(failed) of \(picked.count) photos", detail: why) }
    }

    private func pick(_ source: Source) async throws -> [(url: URL, name: String?)] {
        guard let presenter = UIApplication.shared.connectedScenes.compactMap({ ($0 as? UIWindowScene)?.keyWindow }).first?.top else { return [] }
        switch source {
        case .library:
            var wanted = PHPickerConfiguration()
            (wanted.filter, wanted.selection, wanted.selectionLimit) = (.images, .ordered, 20)
            // Not HEIC, which only Apple's systems draw.
            wanted.preferredAssetRepresentationMode = .compatible
            let picker = PHPickerViewController(configuration: wanted)
            picker.delegate = self
            return try await present(picker, over: presenter)
        case .camera:
            guard await AVCaptureDevice.requestAccess(for: .video) else { throw Refused() }
            let camera = UIImagePickerController()
            camera.sourceType = .camera
            camera.delegate = self
            return try await present(camera, over: presenter)
        case .scan:
            return try await withCheckedThrowingContinuation { done in
                DocumentScan.start(over: presenter) { result in done.resume(with: result.map { $0.map { ($0, nil) } }) }
            }
        case .clipboard:
            guard let data = UIPasteboard.general.image?.pngData() else { return [] }
            return [(try Self.file(data, "png"), nil)]
        }
    }
    private func present(_ picker: UIViewController, over presenter: UIViewController) async throws -> [(url: URL, name: String?)] {
        // Held by this call: a picker holds its delegate weakly.
        defer { withExtendedLifetime(self) {} }
        return try await withCheckedThrowingContinuation { continuation in
            waiting = continuation
            picker.presentationController?.delegate = self
            presenter.present(picker, animated: true)
        }
    }
    private func finish(_ result: Result<[(url: URL, name: String?)], Error>) {
        waiting?.resume(with: result)
        waiting = nil
    }
    private nonisolated static func file(_ data: Data, _ kind: String) throws -> URL {
        let url = URL.temporaryDirectory.appending(path: "\(UUID().uuidString).\(kind)")
        try data.write(to: url)
        return url
    }
}

extension Photos: PHPickerViewControllerDelegate, UIImagePickerControllerDelegate, UINavigationControllerDelegate, UIAdaptivePresentationControllerDelegate {
    func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
        picker.dismiss(animated: true)
        Task {
            var picked: [(url: URL, name: String?)] = []
            for result in results {
                let provider = result.itemProvider
                let url: URL? = await withCheckedContinuation { done in
                    // The file is gone when this returns.
                    provider.loadFileRepresentation(forTypeIdentifier: UTType.image.identifier) { url, _ in
                        done.resume(returning: url.flatMap { url in (try? Data(contentsOf: url)).flatMap { try? Self.file($0, url.pathExtension) } })
                    }
                }
                if let url { picked.append((url, provider.suggestedName.map { "\($0).\(url.pathExtension)" })) }
            }
            finish(picked.isEmpty && !results.isEmpty ? .failure(UnreadablePhoto()) : .success(picked))
        }
    }
    func imagePickerController(_ picker: UIImagePickerController, didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
        picker.dismiss(animated: true)
        finish(
            Result {
                guard let data = (info[.originalImage] as? UIImage)?.jpegData(compressionQuality: 0.95) else { throw UnreadablePhoto() }
                return [(try Self.file(data, "jpg"), nil)]
            })
    }
    func imagePickerControllerDidCancel(_ picker: UIImagePickerController) {
        picker.dismiss(animated: true)
        finish(.success([]))
    }
    func presentationControllerDidDismiss(_: UIPresentationController) { finish(.success([])) }
}

extension UIWindow {
    fileprivate var top: UIViewController? {
        var top = rootViewController
        while let next = top?.presentedViewController { top = next }
        return top
    }
}
