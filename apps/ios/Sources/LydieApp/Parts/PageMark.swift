import CoreText
import SwiftUI

// A page's icon, else a symbol for what the page is. What an icon says is the web's: short text, usually an
// emoji, or a drawing by name, `doodle:star:blue` or `mingcute:pizza`.
struct PageMark: View {
    let icon: String?
    var isCollection = false
    var size: CGFloat = 20
    @ScaledMetric(relativeTo: .body) private var scale = 1
    private var side: CGFloat { (size * min(scale, 2)).rounded() }

    private static let font: Bool = {
        guard let url = Bundle.main.url(forResource: "page-icons", withExtension: "otf") else { return false }
        return CTFontManagerRegisterFontsForURL(url as CFURL, .process, nil)
    }()

    private enum Drawn { case text(String), glyph(String, Color), none }
    private var drawn: Drawn {
        let text = icon?.trimmingCharacters(in: .whitespaces) ?? ""
        guard !text.isEmpty else { return .none }
        let parts = text.lowercased().split(separator: ":", omittingEmptySubsequences: false).map(String.init)
        guard parts.count >= 2, parts[0] == "doodle" || (parts[0] == "mingcute" && parts.count <= 3) else { return .text(text) }
        guard let glyph = PageIcons.glyphs["\(parts[0]):\(parts[1])"], Self.font, let scalar = Unicode.Scalar(glyph + (parts[0] == "doodle" && size > 30 ? 1 : 0))
        else { return .none }
        return .glyph(String(scalar), PageIcons.colors[parts.count > 2 ? parts[2] : "gray"] ?? PageIcons.colors["gray"]!)
    }

    var body: some View {
        Group {
            switch drawn {
            case .text(let text): Text(text).font(.system(size: side - 2)).lineLimit(1)
            case .glyph(let glyph, let color): Text(glyph).font(.custom("Lydie page icons", fixedSize: side)).foregroundStyle(color)
            case .none: Image(systemName: isCollection ? "square.grid.2x2" : "doc.text").font(.system(size: side - 2)).foregroundStyle(Ink.secondary)
            }
        }
        .frame(width: side + 4, height: side + 4)
        .accessibilityHidden(true)
    }
}
