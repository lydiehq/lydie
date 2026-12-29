import Foundation
import CoreGraphics

// The view protocol of src/types.ts, as far as this adapter draws it. Read from what
// JSONSerialization parses rather than through Codable, which costs several times as much on a
// long document. Keys the adapter does not know are ignored.

typealias Object = [String: Any]

public enum JSON: Equatable {
    case null
    case bool(Bool)
    case number(Double)
    case string(String)
    case array([JSON])
    case object([String: JSON])

    init(_ value: Any?) {
        switch value {
        case let number as NSNumber:
            self = CFGetTypeID(number) == CFBooleanGetTypeID() ? .bool(number.boolValue) : .number(number.doubleValue)
        case let string as String: self = .string(string)
        case let array as [Any]: self = .array(array.map(JSON.init))
        case let object as Object: self = .object(object.mapValues(JSON.init))
        default: self = .null
        }
    }

    public var any: Any {
        switch self {
        case .null: return NSNull()
        case .bool(let bool): return bool
        case .number(let number): return number
        case .string(let string): return string
        case .array(let array): return array.map(\.any)
        case .object(let object): return object.mapValues(\.any)
        }
    }

    public var int: Int? {
        if case .number(let number) = self { return Int(number) }
        return nil
    }

    public var double: Double? {
        if case .number(let number) = self { return number }
        return nil
    }

    public var bool: Bool? {
        if case .bool(let bool) = self { return bool }
        return nil
    }

    public var string: String? {
        if case .string(let string) = self { return string }
        return nil
    }

    public var array: [JSON]? {
        if case .array(let array) = self { return array }
        return nil
    }

    public subscript(key: String) -> JSON? {
        if case .object(let object) = self { return object[key] }
        return nil
    }
}

private func readAttrs(_ value: Any?) -> [String: JSON] {
    (value as? Object)?.mapValues(JSON.init) ?? [:]
}

public struct Marker: Equatable {
    public let kind: String
    public var value: Int?
    public var checked: Bool?

    init(_ object: Object) {
        kind = object["kind"] as? String ?? "bullet"
        value = object["value"] as? Int
        checked = object["checked"] as? Bool
    }
}

// A table drawn as a grid: its columns, and each one's width in points where the document has it.
public struct Grid: Equatable {
    public let columns: Int
    public let widths: [CGFloat?]
}

// Where a cell sits in its grid, from 0, and how far it spans.
public struct Cell: Equatable {
    public let row: Int
    public let column: Int
    public let rowspan: Int
    public let colspan: Int
    public let header: Bool
    public let align: String?
    public let width: CGFloat?
}

public struct ContainerStyle: Equatable {
    public var indent: Int?
    public var marker: Marker?
    public var bar: Bool?
    public var fill: String?
    public var title: String?
    // "open" or "closed": a marker is drawn, whose tap is the event "toggle".
    public var fold: String?
    public var grid: Grid?
    public var row: Int?
    public var cell: Cell?

    init(_ object: Object) {
        indent = object["indent"] as? Int
        marker = (object["marker"] as? Object).map(Marker.init)
        bar = object["bar"] as? Bool
        fill = object["fill"] as? String
        title = object["title"] as? String
        fold = object["fold"] as? String
        if let grid = object["grid"] as? Object {
            self.grid = Grid(
                columns: grid["columns"] as? Int ?? 1,
                widths: (grid["widths"] as? [Any] ?? []).map { ($0 as? NSNumber).map { CGFloat($0.doubleValue) } })
        }
        row = object["row"] as? Int
        if let cell = object["cell"] as? Object {
            self.cell = Cell(
                row: cell["row"] as? Int ?? 0, column: cell["column"] as? Int ?? 0, rowspan: cell["rowspan"] as? Int ?? 1,
                colspan: cell["colspan"] as? Int ?? 1, header: cell["header"] as? Bool ?? false,
                align: cell["align"] as? String, width: (cell["width"] as? NSNumber).map { CGFloat($0.doubleValue) })
        }
    }
}

public struct Container: Equatable {
    public let key: String
    public let type: String
    public let attrs: [String: JSON]
    public let style: ContainerStyle

    init(_ object: Object) {
        key = object["key"] as? String ?? ""
        type = object["type"] as? String ?? ""
        attrs = readAttrs(object["attrs"])
        style = ContainerStyle(object["style"] as? Object ?? [:])
    }
}

public struct MarkValue: Equatable {
    public let type: String
    public let attrs: [String: JSON]

    init(_ object: Object) {
        type = object["type"] as? String ?? ""
        attrs = readAttrs(object["attrs"])
    }
}

public struct MarkRun: Equatable {
    public let from: Int
    public let to: Int
    public let marks: [MarkValue]

    init(_ object: Object) {
        from = object["from"] as? Int ?? 0
        to = object["to"] as? Int ?? 0
        marks = (object["marks"] as? [Object] ?? []).map(MarkValue.init)
    }

    init(from: Int, to: Int, marks: [MarkValue]) {
        self.from = from
        self.to = to
        self.marks = marks
    }
}

public struct InlineAtom: Equatable {
    public internal(set) var at: Int
    public let type: String
    public let attrs: [String: JSON]
    public let view: JSON
    public let label: String

    init(_ object: Object) {
        at = object["at"] as? Int ?? 0
        type = object["type"] as? String ?? ""
        attrs = readAttrs(object["attrs"])
        view = JSON(object["view"])
        label = object["label"] as? String ?? ""
    }
}

// A range that is not part of the document (a find match, a comment, someone's caret), in
// the block's offsets. `from == to` is a caret.
public struct Decoration: Equatable {
    public let id: String
    public let group: String
    public let type: String
    public let attrs: [String: JSON]
    public internal(set) var from: Int
    public internal(set) var to: Int

    init(_ object: Object) {
        id = object["id"] as? String ?? ""
        group = object["group"] as? String ?? ""
        type = object["type"] as? String ?? ""
        attrs = readAttrs(object["attrs"])
        from = object["from"] as? Int ?? 0
        to = object["to"] as? Int ?? 0
    }
}

public struct Block: Equatable {
    public let key: String
    public let kind: String
    public let type: String
    public let attrs: [String: JSON]
    public let containers: [Container]
    public let lead: Int
    public var text: String
    public var runs: [MarkRun]
    public var atoms: [InlineAtom]
    public let code: Bool
    public var view: JSON?
    public var label: String?
    public var decorations: [Decoration]

    // Has an object that can be higher than a line of text.
    var isTall: Bool { kind == "atom" || atoms.contains { $0.view["kind"]?.string == "image" } }

    init(_ object: Object) {
        key = object["key"] as? String ?? ""
        kind = object["kind"] as? String ?? "text"
        type = object["type"] as? String ?? ""
        attrs = readAttrs(object["attrs"])
        containers = (object["containers"] as? [Object] ?? []).map(Container.init)
        lead = object["lead"] as? Int ?? 0
        text = object["text"] as? String ?? ""
        runs = (object["runs"] as? [Object] ?? []).map(MarkRun.init)
        atoms = (object["atoms"] as? [Object] ?? []).map(InlineAtom.init)
        code = object["code"] as? Bool ?? false
        view = object["view"].map(JSON.init)
        label = object["label"] as? String
        decorations = (object["decorations"] as? [Object] ?? []).map(Decoration.init)
    }

    public var length: Int { (text as NSString).length }

    // The grid table, row and cell this block is in, when it is in a cell of a grid.
    public var gridCell: (table: Container, cell: Cell, depth: Int)? {
        guard let depth = containers.lastIndex(where: { $0.style.cell != nil }), let cell = containers[depth].style.cell,
            let table = containers[..<depth].last(where: { $0.style.grid != nil })
        else { return nil }
        return (table, cell, depth)
    }
}

public struct Point: Equatable {
    public let block: String
    public let offset: Int

    public init(block: String, offset: Int) {
        self.block = block
        self.offset = offset
    }

    init?(_ value: Any?) {
        guard let object = value as? Object, let block = object["block"] as? String else { return nil }
        self.init(block: block, offset: object["offset"] as? Int ?? 0)
    }

    public var json: [String: Any] { ["block": block, "offset": offset] }
}

public struct SelectionRange: Equatable {
    public let anchor: Point
    public let head: Point
    // Whole blocks, from the anchor's to the head's: drawn tinted, with no caret.
    public var blocks = false
    // Cells of a grid, in the rectangle from the anchor's cell to the head's: tinted, no caret.
    public var cells = false

    public init(anchor: Point, head: Point, blocks: Bool = false, cells: Bool = false) {
        self.anchor = anchor
        self.head = head
        self.blocks = blocks
        self.cells = cells
    }

    init?(_ value: Any?) {
        guard let object = value as? Object, let anchor = Point(object["anchor"]), let head = Point(object["head"])
        else { return nil }
        self.init(
            anchor: anchor, head: head, blocks: object["blocks"] as? Bool ?? false, cells: object["cells"] as? Bool ?? false)
    }
}

public struct TextChange {
    public let from: Int
    public let to: Int
    public let insert: String

    init?(_ value: Any?) {
        guard let object = value as? Object else { return nil }
        from = object["from"] as? Int ?? 0
        to = object["to"] as? Int ?? 0
        insert = object["insert"] as? String ?? ""
    }
}

public struct Patch {
    public let type: String
    public var after: String?
    public var remove: [String]?
    public var insert: [Block]?
    public var block: Block?
    public var text: TextChange?
    public var whole: Bool?

    init(_ object: Object) {
        type = object["type"] as? String ?? ""
        after = object["after"] as? String
        remove = object["remove"] as? [String]
        insert = (object["insert"] as? [Object])?.map(Block.init)
        block = (object["block"] as? Object).map(Block.init)
        text = TextChange(object["text"])
        whole = object["whole"] as? Bool
    }
}

public struct FormatBlock {
    public let type: String
    public let attrs: [String: JSON]
}

public struct FormatState {
    public let marks: [String]
    public let block: FormatBlock?
    public let containers: [String]
    public let can: [String: Bool]
    public let canUndo: Bool
    public let canRedo: Bool

    init(_ object: Object) {
        marks = object["marks"] as? [String] ?? []
        block = (object["block"] as? Object).map {
            FormatBlock(type: $0["type"] as? String ?? "", attrs: readAttrs($0["attrs"]))
        }
        containers = object["containers"] as? [String] ?? []
        can = object["can"] as? [String: Bool] ?? [:]
        canUndo = object["canUndo"] as? Bool ?? false
        canRedo = object["canRedo"] as? Bool ?? false
    }
}

// What the engine asks of the host: `openLink` (node, attrs) or a named `host` request.
public struct Request {
    public let type: String
    public let node: String?
    public let attrs: [String: JSON]
    public let name: String?
    // A request that waits for the host's answer (`respond` with it).
    public let id: String?
    public let payload: JSON

    init(_ object: Object) {
        type = object["type"] as? String ?? ""
        id = object["id"] as? String
        node = object["node"] as? String
        attrs = readAttrs(object["attrs"])
        name = object["name"] as? String
        payload = JSON(object["payload"])
    }
}

// How a find is going: `current` counts from 0, `at` is that match.
public struct FindStatus: Equatable {
    public let query: String
    public let count: Int
    public let current: Int
    public let at: SelectionRange?

    init?(_ value: Any?) {
        guard let object = value as? Object else { return nil }
        query = object["query"] as? String ?? ""
        count = object["count"] as? Int ?? 0
        current = object["current"] as? Int ?? 0
        at = SelectionRange(object["at"])
    }
}

public struct Update {
    // Blocks are still to come (`Engine.more`).
    public let more: Bool
    public let find: FindStatus?
    public let rev: Int
    public let handled: Bool
    public let reset: [Block]?
    public let patches: [Patch]
    public let selection: SelectionRange?
    public let format: FormatState
    public let requests: [Request]
    // The input rule the intent ended with: the next Backspace takes it back.
    public let ruled: String?
    // Where the marked text of a composition is now.
    public let composing: (block: String, from: Int, to: Int)?
    // Decorations by a quote whose text is not in the page, by their ids.
    public let unplaced: [String]

    init(_ object: Object) {
        requests = (object["requests"] as? [Object] ?? []).map(Request.init)
        ruled = object["ruled"] as? String
        unplaced = object["unplaced"] as? [String] ?? []
        composing = (object["composing"] as? Object).flatMap { range in
            guard let block = range["block"] as? String, let from = range["from"] as? Int, let to = range["to"] as? Int else { return nil }
            return (block, from, to)
        }
        more = object["more"] as? Bool ?? false
        find = FindStatus(object["find"])
        rev = object["rev"] as? Int ?? 0
        handled = object["handled"] as? Bool ?? false
        reset = (object["reset"] as? [Object])?.map(Block.init)
        patches = (object["patches"] as? [Object] ?? []).map(Patch.init)
        selection = SelectionRange(object["selection"])
        format = FormatState(object["format"] as? Object ?? [:])
    }
}

public struct Snapshot {
    // Only the first blocks, as asked.
    public let more: Bool
    public let rev: Int
    public let blocks: [Block]
    public let selection: SelectionRange?
    public let format: FormatState

    init(_ object: Object) {
        more = object["more"] as? Bool ?? false
        rev = object["rev"] as? Int ?? 0
        blocks = (object["blocks"] as? [Object] ?? []).map(Block.init)
        selection = SelectionRange(object["selection"])
        format = FormatState(object["format"] as? Object ?? [:])
    }
}

// An unfinished `[[query` (a page to link) or `/query` (a block kind) before the caret: from the
// trigger's first character to the caret, in the block's offsets.
public struct Typeahead: Equatable {
    public let trigger: String
    public let query: String
    public let block: String
    public let from: Int
    public let to: Int
    // The caret, in the text view.
    public let rect: CGRect
}
