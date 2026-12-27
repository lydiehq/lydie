import ExpoModulesCore
import UIKit
import VisionKit

public class PhotosModule: Module {
    public func definition() -> ModuleDefinition {
        Name("LydiePhotos")

        Constant("hasCamera") { UIImagePickerController.isSourceTypeAvailable(.camera) }
        Constant("canScan") { VNDocumentCameraViewController.isSupported }

        AsyncFunction("prepare") { (url: URL, options: PrepareOptions) -> [String: String] in
            let copy = try photoCopy(
                of: url, maxSide: options.maxSide, quality: options.quality, in: FileManager.default.temporaryDirectory)
            return ["uri": copy.url.absoluteString, "contentType": copy.contentType]
        }

        AsyncFunction("scan") { (promise: Promise) in
            guard let presenter = self.appContext?.utilities?.currentViewController() else {
                return promise.reject(NoScreen())
            }
            DocumentScan.start(over: presenter) { result in
                switch result {
                case .success(let pages): promise.resolve(pages.map(\.absoluteString))
                case .failure(let error): promise.reject(error)
                }
            }
        }.runOnQueue(.main)
    }
}

struct PrepareOptions: Record {
    @Field var maxSide = 3000
    @Field var quality = 0.82
}

struct NoScreen: LocalizedError {
    var errorDescription: String? { "There is no screen to scan over" }
}
