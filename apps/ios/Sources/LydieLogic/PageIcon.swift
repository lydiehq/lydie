// What a page's `icon` says. The forms are the web's: any short text, usually an emoji; `doodle:star`,
// `doodle:star:blue`; `mingcute:pizza`, `mingcute:pizza:blue`.
import Foundation

public enum PageIcon: Equatable, Sendable {
    case text(String)
    // A glyph of page-icons.otf, and its colour by name.
    case drawing(glyph: UInt32, color: String)
}

// Above this a doodle is drawn with its finer glyph, which is the next one: between the sizes the font has.
private let largeFrom = 30.0

// Nil without an icon, and for a drawing this version does not have. `glyphs`: by `set:name`.
public func pageIcon(_ icon: String?, size: Double, glyphs: [String: UInt32], colors: Set<String>) -> PageIcon? {
    let text = (icon ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    if text.isEmpty { return nil }
    let parts = text.lowercased().components(separatedBy: ":")
    let isDoodle = text.hasPrefix("doodle:")
    let name = parts.count > 1 ? parts[1] : ""
    if !isDoodle && (parts[0] != "mingcute" || !isName(name) || parts.count > 3) { return .text(text) }
    guard let glyph = glyphs["\(parts[0]):\(name)"] else { return nil }
    let color = parts.count > 2 && colors.contains(parts[2]) ? parts[2] : "gray"
    return .drawing(glyph: isDoodle && size > largeFrom ? glyph + 1 : glyph, color: color)
}

private func isName(_ text: String) -> Bool {
    !text.isEmpty && text.unicodeScalars.allSatisfy { ("a"..."z").contains($0) || ("0"..."9").contains($0) || $0 == "-" }
}
