// What the generated types need besides themselves. Copied into a shell as it is.
import Foundation

/// JSON as it came: what a contract leaves open, and the State that patches are applied to.
public indirect enum JSONValue: Codable, Equatable, Sendable {
    case null
    case bool(Bool)
    case number(Double)
    case string(String)
    case array([JSONValue])
    case object([String: JSONValue])

    public init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        if container.decodeNil() {
            self = .null
        } else if let value = try? container.decode(Bool.self) {
            self = .bool(value)
        } else if let value = try? container.decode(Double.self) {
            self = .number(value)
        } else if let value = try? container.decode(String.self) {
            self = .string(value)
        } else if let value = try? container.decode([JSONValue].self) {
            self = .array(value)
        } else {
            self = .object(try container.decode([String: JSONValue].self))
        }
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        switch self {
        case .null: try container.encodeNil()
        case .bool(let value): try container.encode(value)
        case .number(let value): try container.encode(value)
        case .string(let value): try container.encode(value)
        case .array(let value): try container.encode(value)
        case .object(let value): try container.encode(value)
        }
    }

    public init<T: Encodable>(encoding value: T) throws {
        self = try JSONDecoder().decode(JSONValue.self, from: JSONEncoder().encode(value))
    }

    public func decoded<T: Decodable>(as type: T.Type) throws -> T {
        try JSONDecoder().decode(type, from: JSONEncoder().encode(self))
    }

    var id: String? {
        guard case .object(let fields) = self, case .string(let id)? = fields["id"] else { return nil }
        return id
    }
}

public enum ScreenPatchError: Error, Equatable {
    /// The State is not the one the patch was made for: ask for a whole one (`resync`).
    case doesNotFit(path: [String])
}

extension JSONValue {
    public mutating func apply(_ patches: [ScreenPatch]) throws {
        for patch in patches {
            switch patch {
            case .set(let set): try change(at: set.path[...]) { _ in set.value }
            case .list(let list):
                try change(at: list.path[...]) { old in
                    guard case .array(let entries) = old else { throw ScreenPatchError.doesNotFit(path: list.path) }
                    var known: [String: JSONValue] = [:]
                    for entry in entries + list.added {
                        if let id = entry.id { known[id] = entry }
                    }
                    return .array(try list.ids.map { id in
                        guard let entry = known[id] else { throw ScreenPatchError.doesNotFit(path: list.path + [id]) }
                        return entry
                    })
                }
            case .unknown: throw ScreenPatchError.doesNotFit(path: [])
            }
        }
    }

    private mutating func change(at path: ArraySlice<String>, _ body: (JSONValue) throws -> JSONValue) throws {
        guard let step = path.first else {
            self = try body(self)
            return
        }
        switch self {
        case .object(var fields):
            guard var field = fields[step] else { throw ScreenPatchError.doesNotFit(path: Array(path)) }
            try field.change(at: path.dropFirst(), body)
            fields[step] = field
            self = .object(fields)
        case .array(var entries):
            guard let index = entries.firstIndex(where: { $0.id == step }) else {
                throw ScreenPatchError.doesNotFit(path: Array(path))
            }
            try entries[index].change(at: path.dropFirst(), body)
            self = .array(entries)
        default: throw ScreenPatchError.doesNotFit(path: Array(path))
        }
    }
}
