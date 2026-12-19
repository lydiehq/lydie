import Foundation

// The view protocol of src/types.ts, as far as this proof draws it.

public enum JSON: Codable, Equatable {
    case null
    case bool(Bool)
    case number(Double)
    case string(String)
    case array([JSON])
    case object([String: JSON])

    public init(from decoder: Decoder) throws {
        let value = try decoder.singleValueContainer()
        if value.decodeNil() { self = .null }
        else if let bool = try? value.decode(Bool.self) { self = .bool(bool) }
        else if let number = try? value.decode(Double.self) { self = .number(number) }
        else if let string = try? value.decode(String.self) { self = .string(string) }
        else if let array = try? value.decode([JSON].self) { self = .array(array) }
        else { self = .object(try value.decode([String: JSON].self)) }
    }

    public func encode(to encoder: Encoder) throws {
        var value = encoder.singleValueContainer()
        switch self {
        case .null: try value.encodeNil()
        case .bool(let bool): try value.encode(bool)
        case .number(let number): try value.encode(number)
        case .string(let string): try value.encode(string)
        case .array(let array): try value.encode(array)
        case .object(let object): try value.encode(object)
        }
    }

    public var int: Int? {
        if case .number(let number) = self { return Int(number) }
        return nil
    }

    public var string: String? {
        if case .string(let string) = self { return string }
        return nil
    }

    public subscript(key: String) -> JSON? {
        if case .object(let object) = self { return object[key] }
        return nil
    }
}

public struct Marker: Codable, Equatable {
    public let kind: String
    public var value: Int?
    public var checked: Bool?
}

public struct ContainerStyle: Codable, Equatable {
    public var indent: Int?
    public var marker: Marker?
    public var bar: Bool?
    public var fill: String?
    public var title: String?
}

public struct Container: Codable, Equatable {
    public let key: String
    public let type: String
    public let style: ContainerStyle
}

public struct MarkValue: Codable, Equatable {
    public let type: String
}

public struct MarkRun: Codable, Equatable {
    public let from: Int
    public let to: Int
    public let marks: [MarkValue]
}

public struct InlineAtom: Codable, Equatable {
    public let at: Int
    public let type: String
    public let attrs: [String: JSON]
    public let view: JSON
    public let label: String
}

public struct Block: Codable, Equatable {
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

    public var length: Int { (text as NSString).length }
}

public struct Point: Codable, Equatable {
    public let block: String
    public let offset: Int

    public init(block: String, offset: Int) {
        self.block = block
        self.offset = offset
    }

    public var json: [String: Any] { ["block": block, "offset": offset] }
}

public struct SelectionRange: Codable, Equatable {
    public let anchor: Point
    public let head: Point

    public init(anchor: Point, head: Point) {
        self.anchor = anchor
        self.head = head
    }
}

public struct TextChange: Codable {
    public let from: Int
    public let to: Int
    public let insert: String
}

public struct Patch: Codable {
    public let type: String
    public var after: String?
    public var remove: [String]?
    public var insert: [Block]?
    public var block: Block?
    public var text: TextChange?
    public var whole: Bool?
}

public struct FormatBlock: Codable {
    public let type: String
    public let attrs: [String: JSON]
}

public struct FormatState: Codable {
    public let marks: [String]
    public let block: FormatBlock?
    public let containers: [String]
    public let can: [String: Bool]
    public let canUndo: Bool
    public let canRedo: Bool
}

public struct Update: Codable {
    public let rev: Int
    public let handled: Bool
    public let reset: [Block]?
    public let patches: [Patch]
    public let selection: SelectionRange?
    public let format: FormatState
}

public struct Snapshot: Codable {
    public let rev: Int
    public let blocks: [Block]
    public let selection: SelectionRange?
    public let format: FormatState
}
