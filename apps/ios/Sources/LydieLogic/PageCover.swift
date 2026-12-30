// How a phone draws a page's cover.
import Foundation

public let coverHeight = 160.0

// How far a page is scrolled when its title has gone under the bar, which then shows it.
public func titleGoneAt(hasCover: Bool) -> Double { 48 + (hasCover ? coverHeight : 0) }

public enum CoverFill: Equatable, Sendable {
    // 0xrrggbbaa.
    case color(UInt32)
    // By its name in the table of gradients.
    case gradient(String)
}

// A fill as State says it: a colour by name, `gradient:name`, or `#rgb` or `#rrggbb`. Nil: this version has none
// of that name.
public func coverFill(_ fill: String, colors: [String: UInt32], gradients: Set<String>) -> CoverFill? {
    if fill.hasPrefix("gradient:") {
        let name = String(fill.dropFirst("gradient:".count))
        return gradients.contains(name) ? .gradient(name) : nil
    }
    if let named = colors[fill] { return .color(named) }
    return hexColor(fill).map { .color($0) }
}

func hexColor(_ text: String) -> UInt32? {
    guard text.hasPrefix("#") else { return nil }
    var digits = String(text.dropFirst())
    if digits.count == 3 { digits = digits.map { "\($0)\($0)" }.joined() }
    guard digits.count == 6, let value = UInt32(digits, radix: 16) else { return nil }
    return value << 8 | 0xff
}

public struct CoverPlace: Equatable, Sendable {
    public var width: Double
    public var height: Double
    public var left: Double
    public var top: Double
    public init(width: Double, height: Double, left: Double, top: Double) {
        self.width = width
        self.height = height
        self.left = left
        self.top = top
    }
}

// Where an image goes to fill its box, cut off at the edges, as CSS's `object-fit: cover`. `position`: which part of
// a tall image shows, from 0 (its top) to 100.
public func placeCover(imageWidth: Double, imageHeight: Double, boxWidth: Double, boxHeight: Double, position: Double) -> CoverPlace {
    let scale = max(boxWidth / imageWidth, boxHeight / imageHeight)
    let width = imageWidth * scale
    let height = imageHeight * scale
    return CoverPlace(width: width, height: height, left: (boxWidth - width) / 2, top: (boxHeight - height) * position / 100)
}
