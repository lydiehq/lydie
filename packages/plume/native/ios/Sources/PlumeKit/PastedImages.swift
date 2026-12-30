import UIKit
import UniformTypeIdentifiers

extension PlumeEditor {
    // The images on the pasteboard as files in the temporary folder, as they are, when they are what was
    // copied: beside HTML with text (from Word, a web page) an image is only a part or a picture of it.
    func pastedImages(_ pasteboard: UIPasteboard) -> [URL] {
        guard pasteboard.hasImages, !Self.hasText(Self.html(on: pasteboard)) else { return [] }
        return (0..<pasteboard.numberOfItems).compactMap { index in
            let item = IndexSet(integer: index)
            guard let names = pasteboard.types(forItemSet: item)?.first,
                let type = names.lazy.compactMap({ UTType($0) }).first(where: { $0.conforms(to: .image) }),
                let data = pasteboard.data(forPasteboardType: type.identifier, inItemSet: item)?.first,
                !data.isEmpty
            else { return nil }
            let file = FileManager.default.temporaryDirectory
                .appendingPathComponent(UUID().uuidString)
                .appendingPathExtension(type.preferredFilenameExtension ?? "png")
            return (try? data.write(to: file)) == nil ? nil : file
        }
    }

    static func html(on pasteboard: UIPasteboard) -> String? {
        pasteboard.data(forPasteboardType: UTType.html.identifier).flatMap { String(data: $0, encoding: .utf8) }
            ?? pasteboard.value(forPasteboardType: UTType.html.identifier) as? String
    }

    // Style sheets, scripts and comments (Word's HTML is mostly those) are not text.
    static func hasText(_ html: String?) -> Bool {
        guard var text = html else { return false }
        for pattern in ["(?s)<!--.*?-->", "(?is)<(style|script|head|title)\\b.*?</\\1\\s*>", "<[^>]*>", "(?i)&nbsp;|&#160;"] {
            text = text.replacingOccurrences(of: pattern, with: " ", options: .regularExpression)
        }
        return !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }
}
