import Foundation
import ImageIO
import LinkPresentation
import UIKit
import UniformTypeIdentifiers

// What another app handed over, its files already copied into the queue's folder.
struct SharedContent {
    var title = ""
    var url: URL?
    var text: String?
    var files: [CaptureFile] = []
    var failure: Error?

    var isEmpty: Bool { url == nil && text == nil && files.isEmpty }

    static func read(_ items: [NSExtensionItem], into queue: CaptureQueue) async -> SharedContent {
        var content = SharedContent()
        var texts: [String] = []
        for item in items {
            for provider in item.attachments ?? [] {
                do {
                    try await content.take(provider, into: queue, texts: &texts)
                } catch {
                    content.failure = content.failure ?? error
                }
            }
            // Safari puts the page's title here, other apps the text itself or a caption.
            guard let caption = item.attributedContentText?.string.trimmed, !caption.isEmpty else { continue }
            if content.url != nil, !caption.contains("\n"), URL(string: caption)?.scheme == nil {
                content.title = String(caption.prefix(255))
            } else if !texts.contains(caption) {
                texts.append(caption)
            }
        }
        texts.removeAll { $0.isEmpty || $0 == content.url?.absoluteString || $0 == content.title }
        content.text = texts.isEmpty ? nil : texts.joined(separator: "\n\n")
        if content.title.isEmpty { content.title = content.suggestedTitle }
        return content
    }

    private var suggestedTitle: String {
        if let line = text?.split(whereSeparator: \.isNewline).first {
            let line = String(line).trimmed
            return line.count <= 80 ? line : String(line.prefix(80)).trimmed + "…"
        }
        if let file = files.first, url == nil { return (file.name as NSString).deletingPathExtension }
        return ""
    }

    private mutating func take(_ provider: NSItemProvider, into queue: CaptureQueue, texts: inout [String]) async throws {
        let types = provider.registeredTypeIdentifiers.compactMap { UTType($0) }
        // An image can come with the address it was at.
        let isFile = types.contains { $0.conforms(to: .fileURL) || $0.conforms(to: .image) }
        if !isFile, types.contains(where: { $0.conforms(to: .url) }) {
            guard let shared = try await provider.item(.url) as? URL else { throw CaptureError.unsupported }
            if ["http", "https"].contains(shared.scheme?.lowercased()) { url = url ?? shared }
            else { texts.append(shared.absoluteString) }
        } else if !isFile, types.contains(where: { $0.conforms(to: .plainText) }) {
            switch try await provider.item(.plainText) {
            case let string as String: texts.append(string.trimmed)
            case let string as NSAttributedString: texts.append(string.string.trimmed)
            case let data as Data: texts.append(String(decoding: data, as: UTF8.self).trimmed)
            default: throw CaptureError.unsupported
            }
        } else {
            files.append(try await provider.copyFile(types: types, into: queue))
        }
    }

    // A title for a link that came without one. The system asks the page for the same as it shows the
    // link in the share sheet.
    @MainActor
    static func title(of url: URL) async -> String? {
        let provider = LPMetadataProvider()
        provider.timeout = 5
        provider.shouldFetchSubresources = false
        return try? await provider.startFetchingMetadata(for: url).title
    }

    // Decodes at the size it is shown: the whole photo can be more than an extension may hold.
    static func thumbnail(of file: URL) -> UIImage? {
        guard let source = CGImageSourceCreateWithURL(file as CFURL, nil) else { return nil }
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageIfAbsent: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: 180,
        ]
        return CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary).map { UIImage(cgImage: $0) }
    }
}

extension String {
    var trimmed: String { trimmingCharacters(in: .whitespacesAndNewlines) }
}

private extension NSItemProvider {
    func item(_ type: UTType) async throws -> NSSecureCoding {
        try await withCheckedThrowingContinuation { done in
            loadItem(forTypeIdentifier: type.identifier) { item, error in
                if let item { done.resume(returning: item) }
                else { done.resume(throwing: error ?? CaptureError.unsupported) }
            }
        }
    }

    func copyFile(types: [UTType], into queue: CaptureQueue) async throws -> CaptureFile {
        // What every Lydie app can show comes before what the app would have to convert.
        let shown: [UTType] = [.jpeg, .png, .gif, .webP]
        let content = types.filter { $0.conforms(to: .data) && !$0.conforms(to: .url) }
        guard let type = shown.first(where: content.contains) ?? content.first else {
            guard let file = try await item(.fileURL) as? URL else { throw CaptureError.unsupported }
            let isScoped = file.startAccessingSecurityScopedResource()
            defer { if isScoped { file.stopAccessingSecurityScopedResource() } }
            guard try file.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile == true
            else { throw CaptureError.unsupported }
            let type = UTType(filenameExtension: file.pathExtension)
            return try queue.add(copying: file, name: file.lastPathComponent, type: type.mime)
        }
        let suggested = suggestedName
        do {
            return try await withCheckedThrowingContinuation { done in
                _ = loadFileRepresentation(forTypeIdentifier: type.identifier) { file, error in
                    // The system deletes the file when this returns.
                    done.resume(with: Result {
                        guard let file else { throw error ?? CaptureError.unsupported }
                        let exact = UTType(filenameExtension: file.pathExtension) ?? type
                        let ending = exact.preferredFilenameExtension
                        var name = suggested ?? file.lastPathComponent
                        if (name as NSString).pathExtension.isEmpty, let ending { name += ".\(ending)" }
                        return try queue.add(copying: file, name: name, type: exact.mime)
                    })
                }
            }
        } catch let error as CaptureError {
            throw error
        } catch {
            // A screenshot straight from the system's editor is an image in memory, not a file.
            guard type.conforms(to: .image), let image = try await item(.image) as? UIImage,
                  let data = image.pngData() else { throw error }
            return try queue.add(data, name: "Image.png", type: "image/png")
        }
    }
}

private extension UTType {
    var mime: String { preferredMIMEType ?? "application/octet-stream" }
}

private extension UTType? {
    var mime: String { self?.mime ?? "application/octet-stream" }
}
