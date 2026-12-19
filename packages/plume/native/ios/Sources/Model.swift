import Foundation

// The view protocol of src/types.ts, as far as this proof draws it.

enum JSON: Codable, Equatable {
    case null
    case bool(Bool)
    case number(Double)
    case string(String)
    case array([JSON])
    case object([String: JSON])

    init(from decoder: Decoder) throws {
        let value = try decoder.singleValueContainer()
        if value.decodeNil() { self = .null }
        else if let bool = try? value.decode(Bool.self) { self = .bool(bool) }
        else if let number = try? value.decode(Double.self) { self = .number(number) }
        else if let string = try? value.decode(String.self) { self = .string(string) }
        else if let array = try? value.decode([JSON].self) { self = .array(array) }
        else { self = .object(try value.decode([String: JSON].self)) }
    }

    func encode(to encoder: Encoder) throws {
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

    var int: Int? {
        if case .number(let number) = self { return Int(number) }
        return nil
    }
}

struct Marker: Codable, Equatable {
    let kind: String
    var value: Int?
    var checked: Bool?
}

struct ContainerStyle: Codable, Equatable {
    var indent: Int?
    var marker: Marker?
    var bar: Bool?
    var fill: String?
    var title: String?
}

struct Container: Codable, Equatable {
    let key: String
    let type: String
    let style: ContainerStyle
}

struct MarkValue: Codable, Equatable {
    let type: String
}

struct MarkRun: Codable, Equatable {
    let from: Int
    let to: Int
    let marks: [MarkValue]
}

struct Block: Codable, Equatable {
    let key: String
    let kind: String
    let type: String
    let attrs: [String: JSON]
    let containers: [Container]
    let lead: Int
    var text: String
    var runs: [MarkRun]
    let code: Bool

    var length: Int { (text as NSString).length }
}

struct Point: Codable, Equatable {
    let block: String
    let offset: Int

    var json: [String: Any] { ["block": block, "offset": offset] }
}

struct SelectionRange: Codable, Equatable {
    let anchor: Point
    let head: Point
}

struct TextChange: Codable {
    let from: Int
    let to: Int
    let insert: String
}

struct Patch: Codable {
    let type: String
    var after: String?
    var remove: [String]?
    var insert: [Block]?
    var block: Block?
    var text: TextChange?
    var whole: Bool?
}

struct FormatBlock: Codable {
    let type: String
    let attrs: [String: JSON]
}

struct FormatState: Codable {
    let marks: [String]
    let block: FormatBlock?
    let containers: [String]
    let can: [String: Bool]
    let canUndo: Bool
    let canRedo: Bool
}

struct Update: Codable {
    let rev: Int
    let handled: Bool
    let reset: [Block]?
    let patches: [Patch]
    let selection: SelectionRange?
    let format: FormatState
}

struct Snapshot: Codable {
    let rev: Int
    let blocks: [Block]
    let selection: SelectionRange?
    let format: FormatState
}
