import UIKit

extension NSAttributedString.Key {
    // The attrs of a link mark on the characters it covers, for a tap to open.
    static let plumeLink = NSAttributedString.Key("PlumeLink")
}

final class LinkTarget: NSObject {
    let type: String
    let attrs: [String: JSON]

    init(type: String, attrs: [String: JSON]) {
        self.type = type
        self.attrs = attrs
    }
}

// What a block's paragraph looks like. Blocks with the same shape share attribute dictionaries.
struct Shape: Hashable {
    var font = 0
    var indent: CGFloat = 0
    var tail: CGFloat = 0
    var before: CGFloat = 0
    var after: CGFloat = 0
    // A grid cell's block: drawn by the grid's own text views, kept here invisible and flat.
    var hidden = false
    // In a grid cell.
    var cell = false
    // Something in it can be taller than a line of text, as an image: no line is held to its height.
    var tall = false
    var align = NSTextAlignment.natural
}

// Where each container of a block begins and ends, from the left of the text.
struct Geometry {
    var starts: [CGFloat] = []
    var ends: [CGFloat] = []
    var indent: CGFloat = 0
    var tail: CGFloat = 0
}

// The height of a line, of its font's size. The web has 1.8 for a paragraph and 1.6 in lists and quotes, for wide
// lines read further away; these are nearer to what note apps have on a phone (24 to 26 pt for text of 17 pt).
enum LineHeight {
    static let text: CGFloat = 1.5
    static let heading: CGFloat = 1.25
    static let code: CGFloat = 1.45
    static let cell: CGFloat = 1.35
}

// Fonts and paragraph styles at the current Dynamic Type size. Building fonts for every block is
// most of what opening a long document costs, so attributes are kept by shape and marks.
final class Styles {
    let traits: UITraitCollection
    let body: UIFont
    let scale: CGFloat
    let step: CGFloat
    // A checkbox's side, and its distance from the task's text.
    let check: CGFloat
    let checkGap: CGFloat
    let fillInset: CGFloat
    let fillPadding: CGFloat
    let titleFont: UIFont
    private var cache: [Key: [NSAttributedString.Key: Any]] = [:]
    // The height a grid table's text views take, by the table container's key: room left above
    // its first cell's block.
    var reserve: (String) -> CGFloat = { _ in 0 }

    private struct Key: Hashable {
        let shape: Shape
        let marks: [String]
    }

    init(traits: UITraitCollection) {
        self.traits = traits
        body = UIFontMetrics(forTextStyle: .body).scaledFont(for: .systemFont(ofSize: 17), compatibleWith: traits)
        scale = body.pointSize / 17
        step = (24 * scale).rounded()
        check = (20 * scale).rounded()
        checkGap = (8 * scale).rounded()
        fillInset = (12 * scale).rounded()
        fillPadding = (10 * scale).rounded()
        titleFont = UIFontMetrics(forTextStyle: .subheadline).scaledFont(
            for: .systemFont(ofSize: 15, weight: .semibold), compatibleWith: traits)
    }

    private static let headingSizes: [CGFloat] = [28, 23, 20, 18, 17, 17]
    private static let headingStyles: [UIFont.TextStyle] = [.title1, .title2, .title3, .headline, .headline, .headline]
    static let code = 7
    static let hiddenLine: CGFloat = 0.5
    static let hiddenFont = UIFont.systemFont(ofSize: 0.5)

    func font(_ kind: Int) -> UIFont {
        if kind == Self.code {
            return UIFontMetrics(forTextStyle: .body).scaledFont(
                for: .monospacedSystemFont(ofSize: 15, weight: .regular), compatibleWith: traits)
        }
        if kind >= 1 && kind <= 6 {
            return UIFontMetrics(forTextStyle: Self.headingStyles[kind - 1]).scaledFont(
                for: .systemFont(ofSize: Self.headingSizes[kind - 1], weight: .bold), compatibleWith: traits)
        }
        return body
    }

    // From one baseline to the next in a block, whatever marks its text has.
    func lineHeight(_ shape: Shape) -> CGFloat {
        let font = font(shape.font)
        let times = switch shape.font {
        case Self.code: LineHeight.code
        case 1...6: LineHeight.heading
        default: shape.cell ? LineHeight.cell : LineHeight.text
        }
        return max((font.pointSize * times).rounded(), font.lineHeight)
    }

    // A decoration's colour: its `color` attr ("#rrggbb"), else one for its group.
    static func color(_ decoration: Decoration, alpha: CGFloat = 0.3) -> UIColor {
        if let hex = decoration.attrs["color"]?.string, let color = UIColor(hex: hex) {
            return color.withAlphaComponent(alpha)
        }
        switch decoration.group {
        case "find" where decoration.attrs["current"] == .bool(true): return UIColor.systemOrange.withAlphaComponent(alpha + 0.35)
        case "find": return UIColor.systemYellow.withAlphaComponent(alpha + 0.1)
        case "comments" where decoration.attrs["current"] == .bool(true): return UIColor.systemOrange.withAlphaComponent(alpha + 0.2)
        case "threads", "comments": return UIColor.systemOrange.withAlphaComponent(alpha - 0.1)
        case "presence": return UIColor.systemPink.withAlphaComponent(alpha)
        default: return UIColor.systemBlue.withAlphaComponent(alpha - 0.1)
        }
    }

    // A token's colour in code.
    static func syntax(_ type: String) -> UIColor {
        switch type.split(separator: ".").first.map(String.init) ?? type {
        case "keyword", "tag", "operator": return .systemPink
        case "string", "regexp", "char": return .systemRed
        case "number", "constant", "literal", "boolean": return .systemBlue
        case "comment", "meta", "punctuation": return PlumeColors.current.secondary
        case "function", "title", "method": return .systemPurple
        case "type", "class", "built_in", "builtin", "namespace": return .systemTeal
        case "attr", "attribute", "property", "variable": return .systemIndigo
        default: return PlumeColors.current.text
        }
    }

    // A decoration's look over its text; nil for one that is drawn beside it.
    static func attribute(_ decoration: Decoration) -> (NSAttributedString.Key, UIColor)? {
        if decoration.group == "placeholder" { return nil }
        return decoration.group == "syntax" ? (.foregroundColor, syntax(decoration.type)) : (.backgroundColor, color(decoration))
    }

    func geometry(_ block: Block) -> Geometry {
        var geometry = Geometry()
        var x: CGFloat = 0
        for container in block.containers {
            geometry.starts.append(x)
            if container.style.fill != nil {
                x += fillInset
                geometry.tail += fillInset
                // The marker stands beside the first line when there is no title to be in.
                if container.style.fold != nil && container.style.title == nil { geometry.tail += step }
            }
            if container.style.bar == true { x += step }
            x += CGFloat(container.style.indent ?? 0) * step
            if container.style.marker?.kind == "checkbox" { x += max(0, check + checkGap - step) }
            geometry.ends.append(x)
        }
        geometry.indent = x
        return geometry
    }

    func titleHeight(_ container: Container) -> CGFloat {
        container.style.title == nil ? 0 : ceil(titleFont.lineHeight) + (4 * scale).rounded()
    }

    // `next` decides whether the block closes a callout, which then needs room below.
    func shape(_ block: Block, next: Block?) -> Shape {
        var shape = Shape()
        if let grid = block.gridCell {
            shape.hidden = true
            let depth = block.containers.firstIndex { $0.key == grid.table.key } ?? 0
            if depth >= block.lead { shape.before = reserve(grid.table.key) + (8 * scale).rounded() }
            if !(next?.containers.contains { $0.key == grid.table.key } ?? false) { shape.after = (8 * scale).rounded() }
            return shape
        }
        if block.code {
            shape.font = Self.code
        } else if block.type == "heading" {
            shape.font = min(max(block.attrs["level"]?.int ?? 1, 1), 6)
            shape.before = (10 * scale).rounded()
        }
        shape.tall = block.isTall
        let geometry = geometry(block)
        shape.indent = geometry.indent
        shape.tail = geometry.tail
        shape.after = ((block.containers.isEmpty ? 8 : 3) * scale).rounded()
        for (depth, container) in block.containers.enumerated() where container.style.fill != nil {
            if depth >= block.lead { shape.before += fillPadding + titleHeight(container) + (4 * scale).rounded() }
            if !(next?.containers.contains { $0.key == container.key } ?? false) {
                shape.after += fillPadding + (6 * scale).rounded()
            }
        }
        return shape
    }

    func paragraph(_ shape: Shape) -> NSParagraphStyle {
        let style = NSMutableParagraphStyle()
        style.firstLineHeadIndent = shape.indent
        style.headIndent = shape.indent
        style.tailIndent = -shape.tail
        style.paragraphSpacing = shape.after
        style.paragraphSpacingBefore = shape.before
        style.alignment = shape.align
        if shape.hidden {
            style.minimumLineHeight = Self.hiddenLine
            style.maximumLineHeight = Self.hiddenLine
        } else {
            // Beside the line and not in it: a caret, a marker, a bar and what is drawn behind text are as high as
            // the line is. (A `baselineOffset`, to centre text in a higher line, TextKit takes off the line again.)
            let height = font(shape.font).lineHeight
            style.lineSpacing = lineHeight(shape) - height
            // One height also where a letter comes from another font, as Japanese and emoji do.
            if !shape.tall { (style.minimumLineHeight, style.maximumLineHeight) = (height, height) }
        }
        return style
    }

    func attributes(_ shape: Shape, marks: [String] = []) -> [NSAttributedString.Key: Any] {
        let key = Key(shape: shape, marks: marks)
        if let cached = cache[key] { return cached }
        var attributes: [NSAttributedString.Key: Any] = [
            .paragraphStyle: paragraph(shape), .foregroundColor: PlumeColors.current.text,
        ]
        if shape.hidden {
            attributes[.font] = Self.hiddenFont
            attributes[.foregroundColor] = UIColor.clear
            cache[key] = attributes
            return attributes
        }
        var font = self.font(shape.font)
        if shape.font == Self.code { attributes[.backgroundColor] = PlumeColors.current.fill }
        if shape.font >= 1 && shape.font <= 6 { attributes[.accessibilityTextHeadingLevel] = shape.font }
        var traits = font.fontDescriptor.symbolicTraits
        for mark in marks {
            switch mark {
            case "bold": traits.insert(.traitBold)
            case "italic": traits.insert(.traitItalic)
            case "strike": attributes[.strikethroughStyle] = NSUnderlineStyle.single.rawValue
            case "highlight": attributes[.backgroundColor] = UIColor.systemYellow.withAlphaComponent(0.4)
            case "code":
                font = UIFontMetrics(forTextStyle: .body).scaledFont(
                    for: .monospacedSystemFont(ofSize: font.pointSize * 0.9 / scale, weight: .regular),
                    compatibleWith: self.traits)
                attributes[.backgroundColor] = PlumeColors.current.fill
            case "link":
                attributes[.foregroundColor] = UIColor.link
                attributes[.underlineStyle] = NSUnderlineStyle.single.rawValue
            default: break
            }
        }
        if traits != font.fontDescriptor.symbolicTraits,
            let descriptor = font.fontDescriptor.withSymbolicTraits(traits.union(font.fontDescriptor.symbolicTraits))
        {
            font = UIFont(descriptor: descriptor, size: font.pointSize)
        }
        attributes[.font] = font
        cache[key] = attributes
        return attributes
    }
}

extension UIColor {
    convenience init?(hex: String) {
        let digits = hex.hasPrefix("#") ? String(hex.dropFirst()) : hex
        guard digits.count == 6, let value = UInt32(digits, radix: 16) else { return nil }
        self.init(
            red: CGFloat((value >> 16) & 0xFF) / 255, green: CGFloat((value >> 8) & 0xFF) / 255,
            blue: CGFloat(value & 0xFF) / 255, alpha: 1)
    }
}
