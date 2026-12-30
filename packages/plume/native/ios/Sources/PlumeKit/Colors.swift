import UIKit

// The greys the text is drawn in. An embedder with a theme of its own sets them before its first editor.
public struct PlumeColors {
    nonisolated(unsafe) public static var current = PlumeColors()

    public var text = UIColor.label
    public var secondary = UIColor.secondaryLabel
    public var tertiary = UIColor.tertiaryLabel
    // A table's lines, a card's edge, a rule.
    public var line = UIColor.separator
    // The bar beside a quote.
    public var bar = UIColor.separator
    // Behind code, a pill and an image that is not there yet.
    public var fill = UIColor.secondarySystemBackground
    // A table's first row.
    public var header = UIColor.tertiarySystemFill
    public var card = UIColor.secondarySystemBackground
    public var sheet = UIColor.systemBackground
    // A ticked box.
    public var checked = UIColor.systemBlue
    // A box that is not ticked, which is also the colour of the tick; and the box's edge.
    public var box = UIColor.systemBackground
    public var boxEdge = UIColor.tertiaryLabel

    public init() {}
}
