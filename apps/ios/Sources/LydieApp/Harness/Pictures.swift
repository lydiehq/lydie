#if DEBUG || HARNESS
import CoreText
import LydieContracts
import LydieCore
import SwiftUI

// What the replays cannot see: they read what VoiceOver is told, so a wrong font, colour or height passes.
@MainActor
enum Pictures {
    private struct Shown: Decodable { let page: String, long: String, collection: String }

    // The app on one screen of notes that are the same each time. verify.ts takes the picture once this says so.
    static func show(_ what: String, show: (AppModel) -> Void) async {
        let root = URL.temporaryDirectory.appending(path: "pictures")
        try? FileManager.default.removeItem(at: root)
        do {
            let folders = try Folders.inside(root)
            let line = #"["2026-12-28 21:58:03  download  401 PSYNC_S2103  2 waiting"]"#
            if what == "diagnostics" { try Data(line.utf8).write(to: folders.library.appending(path: "sync-log.json")) }
            let app = AppModel(core: Core(script: Scripts.bench, folders: folders, secrets: MemorySecrets()), setup: .init())
            for _ in 0..<600 where app.workspace?.kind != .open { try await Task.sleep(for: .milliseconds(20)) }
            let shown = try await app.core.call("pictured", ["view": what == "board" ? "board" : "table"], as: Shown.self)
            if what == "diagnostics" { app.shell.present(.workspaces) } else if what != "home" { app.shell.path = [.page(id: ["collection", "board"].contains(what) ? shown.collection : what == "pageTitle" || what.hasPrefix("pageBar") ? shown.long : shown.page, isNew: false)] }
            show(app)
            try await Task.sleep(for: .seconds(2))
            // Its title halfway under the bar.
            if what == "pageTitle", let text = text() {
                text.setContentOffset(CGPoint(x: 0, y: text.contentOffset.y + 90), animated: false)
                try await Task.sleep(for: .milliseconds(600))
            }
            // The keyboard over long text, with a word that is bold; "Panel": what the "+" shows.
            if what.hasPrefix("pageBar"), let text = text(), let shown = PageText.shown(shown.long) {
                text.becomeFirstResponder()
                text.setContentOffset(CGPoint(x: 0, y: text.contentOffset.y + 160), animated: false)
                try await Task.sleep(for: .seconds(1))
                shown.run("bold")
                if what == "pageBarPanel" { shown.panel = .insert }
                try await Task.sleep(for: .seconds(1))
            }
            if what == "pageEnd", let text = text() {
                // Twice: the first makes the layout that says how far it is.
                for _ in 0..<3 {
                    text.setContentOffset(CGPoint(x: 0, y: text.contentSize.height + text.adjustedContentInset.bottom - text.bounds.height), animated: false)
                    try await Task.sleep(for: .milliseconds(400))
                }
            }
            HostTests.finish([("\(what) is there", nil)])
        } catch { HostTests.finish([("\(what) is there", "\(error)")]) }
    }

    private static func text(in view: UIView? = nil) -> UITextView? {
        guard let view else { return UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.keyWindow }.first.flatMap { text(in: $0) } }
        if let found = view as? UITextView, found.accessibilityIdentifier == "text" { return found }
        return view.subviews.lazy.compactMap { text(in: $0) }.first
    }

    // MARK: What is drawn by a name

    static func drawn(_ symbols: [String]) async {
        var checks: [(name: String, detail: String?)] = []
        func check(_ name: String, _ ok: Bool, _ detail: String) { checks.append((name, ok ? nil : detail)) }

        let file = Bundle.main.url(forResource: "page-icons", withExtension: "otf").flatMap { CTFontManagerCreateFontDescriptorsFromURL($0 as CFURL) as? [CTFontDescriptor] }?.first
        guard let file else { return HostTests.finish([("the icon font is in the app", "no page-icons.otf")]) }
        for (icon, glyph, size) in [("doodle:star:gray", "doodle:star", 20), ("doodle:star:gray", "doodle:star", 40), ("mingcute:pizza:gray", "mingcute:pizza", 20)] {
            let have = pixels(PageMark(icon: icon, size: CGFloat(size)))
            let code = (PageIcons.glyphs[glyph] ?? 0) + (icon.hasPrefix("doodle") && size > 30 ? 1 : 0)
            // From the file itself, by no name.
            let font = Font(CTFontCreateWithFontDescriptor(file, CGFloat(size), nil))
            let want = pixels(
                Text(String(Unicode.Scalar(code)!)).font(font).foregroundStyle(PageIcons.colors["gray"]!)
                    .frame(width: CGFloat(size) + 4, height: CGFloat(size) + 4))
            check("\(icon) at \(size) is drawn", have.contains { $0 != 0 }, "nothing is")
            check("\(icon) at \(size) is the icon font's", have == want, "other pixels than the font's own")
        }
        // What is seen of a finger on a card: all of the card and nothing beside it.
        for (name, card) in [("a card to go back to", AnyView(JumpCard(icon: nil, isCollection: false, title: "Trip", width: 132)))] {
            let (rest, held) = (pixels(card.pressed(false, radius: Row.radius)), pixels(card.pressed(true, radius: Row.radius)))
            let width = 132 * 3 * 4
            let middle = held.count / 2 / width * width + width / 2 / 4 * 4
            check("a finger on \(name) shows in its middle", rest.count == held.count && rest[middle..<middle + 3] != held[middle..<middle + 3], "no difference")
            check("and not in its corners", rest.prefix(12) == held.prefix(12), "\(rest.prefix(4)) \(held.prefix(4))")
        }
        let font = CTFontCreateWithFontDescriptor(file, 20, nil)
        let missing = PageIcons.glyphs.filter { name, code in
            (name.hasPrefix("doodle:") ? [code, code + 1] : [code]).contains { scalar in
                let letters = Array(String(Unicode.Scalar(scalar)!).utf16)
                var glyphs = [CGGlyph](repeating: 0, count: letters.count)
                return !CTFontGetGlyphsForCharacters(font, letters, &glyphs, letters.count)
            }
        }
        check("the font has each of \(PageIcons.glyphs.count) icons", missing.isEmpty, missing.keys.sorted().prefix(8).joined(separator: ", "))

        let unknown = symbols.filter { UIImage(systemName: $0) == nil }
        check("the system has each of \(symbols.count) symbols", unknown.isEmpty && !symbols.isEmpty, unknown.joined(separator: ", "))
        let launch = Bundle.main.object(forInfoDictionaryKey: "UILaunchScreen") as? [String: String] ?? [:]
        check("the launch screen's image", launch["UIImageName"].flatMap { UIImage(named: $0) } != nil, "\(launch)")
        check("the launch screen's colour", launch["UIColorName"].flatMap { UIColor(named: $0) } != nil, "\(launch)")
        HostTests.finish(checks)
    }

    private static func pixels(_ view: some View) -> [UInt8] {
        let renderer = ImageRenderer(content: view)
        renderer.scale = 3
        guard let image = renderer.cgImage,
            let context = CGContext(
                data: nil, width: image.width, height: image.height, bitsPerComponent: 8, bytesPerRow: image.width * 4,
                space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
        else { return [] }
        context.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
        return Array(UnsafeRawBufferPointer(start: context.data!, count: image.width * image.height * 4))
    }
}
#endif
