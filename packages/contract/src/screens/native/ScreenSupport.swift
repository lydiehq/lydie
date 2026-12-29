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
        do { return try TreeDecoder(value: self).read(type) } catch {
            // Fails again, and says where: the way there is not kept above, which would take as long as the reading.
            return try JSONDecoder().decode(type, from: JSONEncoder().encode(self))
        }
    }

    /// From text. `JSONDecoder` tries each case in turn for every value, and each miss is an error it makes.
    public init(json text: String) throws {
        var text = text
        self = try text.withUTF8 { bytes in
            var reader = JSONReader(bytes: bytes)
            return try reader.document()
        }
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

extension CoreMessage {
    public init(json: String) throws { self = try JSONValue(json: json).decoded(as: CoreMessage.self) }
}

private struct JSONReader {
    let bytes: UnsafeBufferPointer<UInt8>
    var at = 0
    var depth = 0

    init(bytes: UnsafeBufferPointer<UInt8>) { self.bytes = bytes }

    func fail(_ what: String) -> DecodingError {
        .dataCorrupted(.init(codingPath: [], debugDescription: "No JSON at byte \(at): \(what)"))
    }
    // Zero at the end, which JSON has nowhere outside a string.
    var next: UInt8 { at < bytes.count ? bytes[at] : 0 }

    mutating func space() {
        while at < bytes.count, bytes[at] == 0x20 || bytes[at] == 0x0A || bytes[at] == 0x0D || bytes[at] == 0x09 { at += 1 }
    }
    mutating func document() throws -> JSONValue {
        let value = try value()
        space()
        guard at == bytes.count else { throw fail("more after the value") }
        return value
    }
    mutating func word(_ word: StaticString, _ value: JSONValue) throws -> JSONValue {
        let length = word.utf8CodeUnitCount
        guard at + length <= bytes.count, memcmp(bytes.baseAddress! + at, word.utf8Start, length) == 0 else { throw fail("an unknown word") }
        at += length
        return value
    }
    // Past a comma, or past the end of the list or object.
    mutating func isLast(_ end: UInt8) throws -> Bool {
        space()
        defer { at += 1 }
        if next == end { return true }
        guard next == UInt8(ascii: ",") else { throw fail("no comma") }
        return false
    }
    mutating func value() throws -> JSONValue {
        space()
        switch next {
        case UInt8(ascii: "{"):
            return try inside { reader in
                var fields: [String: JSONValue] = [:]
                if reader.next == UInt8(ascii: "}") {
                    reader.at += 1
                    return .object(fields)
                }
                repeat {
                    reader.space()
                    let name = try reader.string()
                    reader.space()
                    guard reader.next == UInt8(ascii: ":") else { throw reader.fail("no colon") }
                    reader.at += 1
                    fields[name] = try reader.value()
                } while try !reader.isLast(UInt8(ascii: "}"))
                return .object(fields)
            }
        case UInt8(ascii: "["):
            return try inside { reader in
                var entries: [JSONValue] = []
                if reader.next == UInt8(ascii: "]") {
                    reader.at += 1
                    return .array(entries)
                }
                repeat { entries.append(try reader.value()) } while try !reader.isLast(UInt8(ascii: "]"))
                return .array(entries)
            }
        case UInt8(ascii: "\""): return .string(try string())
        case UInt8(ascii: "t"): return try word("true", .bool(true))
        case UInt8(ascii: "f"): return try word("false", .bool(false))
        case UInt8(ascii: "n"): return try word("null", .null)
        default: return .number(try number())
        }
    }
    mutating func inside(_ read: (inout JSONReader) throws -> JSONValue) throws -> JSONValue {
        guard depth < 512 else { throw fail("too deep") }
        depth += 1
        at += 1
        space()
        defer { depth -= 1 }
        return try read(&self)
    }
    mutating func number() throws -> Double {
        let start = at
        var whole = 0
        var isWhole = true
        let isNegative = next == UInt8(ascii: "-")
        if isNegative { at += 1 }
        let digits = at
        loop: while at < bytes.count {
            switch bytes[at] {
            case UInt8(ascii: "0")...UInt8(ascii: "9"): if at - digits < 15 { whole = whole * 10 + Int(bytes[at] - 48) }
            case UInt8(ascii: "."), UInt8(ascii: "e"), UInt8(ascii: "E"), UInt8(ascii: "+"), UInt8(ascii: "-"): isWhole = false
            default: break loop
            }
            at += 1
        }
        guard at > digits else { throw fail("no value") }
        if isWhole, at - digits <= 15 { return isNegative ? -Double(whole) : Double(whole) }
        guard let number = Double(String(decoding: bytes[start..<at], as: UTF8.self)), number.isFinite else { throw fail("no number") }
        return number
    }
    mutating func string() throws -> String {
        guard next == UInt8(ascii: "\"") else { throw fail("no string") }
        at += 1
        let start = at
        while at < bytes.count, bytes[at] != UInt8(ascii: "\""), bytes[at] != UInt8(ascii: "\\") { at += 1 }
        if next == UInt8(ascii: "\"") {
            defer { at += 1 }
            return String(decoding: bytes[start..<at], as: UTF8.self)
        }
        var text = Array(bytes[start..<at])
        while at < bytes.count {
            let byte = bytes[at]
            at += 1
            if byte == UInt8(ascii: "\"") { return String(decoding: text, as: UTF8.self) }
            guard byte == UInt8(ascii: "\\") else {
                text.append(byte)
                continue
            }
            let escaped = next
            at += 1
            switch escaped {
            case UInt8(ascii: "n"): text.append(0x0A)
            case UInt8(ascii: "t"): text.append(0x09)
            case UInt8(ascii: "r"): text.append(0x0D)
            case UInt8(ascii: "b"): text.append(0x08)
            case UInt8(ascii: "f"): text.append(0x0C)
            case UInt8(ascii: "\""), UInt8(ascii: "\\"), UInt8(ascii: "/"): text.append(escaped)
            case UInt8(ascii: "u"): text.append(contentsOf: Array(String(try character()).utf8))
            default: throw fail("an unknown escape")
            }
        }
        throw fail("a string without an end")
    }
    mutating func unit() throws -> UInt32 {
        guard at + 4 <= bytes.count, let unit = UInt32(String(decoding: bytes[at..<at + 4], as: UTF8.self), radix: 16) else { throw fail("no character") }
        at += 4
        return unit
    }
    // JavaScript can cut a pair in two; half of one is no character.
    mutating func character() throws -> Unicode.Scalar {
        let first = try unit()
        if (0xD800..<0xDC00).contains(first), at + 6 <= bytes.count, bytes[at] == UInt8(ascii: "\\"), bytes[at + 1] == UInt8(ascii: "u") {
            let before = at
            at += 2
            let second = try unit()
            if (0xDC00..<0xE000).contains(second) { return Unicode.Scalar(0x10000 + (first - 0xD800) << 10 + (second - 0xDC00))! }
            at = before
        }
        return Unicode.Scalar(first) ?? "\u{FFFD}"
    }
}

// Reads types out of a tree as `JSONDecoder` would out of its text, without writing that text first.
private struct TreeDecoder: Decoder, SingleValueDecodingContainer {
    let value: JSONValue
    var codingPath: [CodingKey] { [] }
    var userInfo: [CodingUserInfoKey: Any] { [:] }

    func wrong<T>(_ type: T.Type) -> DecodingError {
        let context = DecodingError.Context(codingPath: codingPath, debugDescription: "Not a \(type)")
        return value == .null ? .valueNotFound(type, context) : .typeMismatch(type, context)
    }
    func read<T: Decodable>(_ type: T.Type) throws -> T {
        if type == JSONValue.self { return value as! T }
        return try T(from: self)
    }

    func container<Key: CodingKey>(keyedBy _: Key.Type) throws -> KeyedDecodingContainer<Key> {
        guard case .object(let fields) = value else { throw wrong([String: JSONValue].self) }
        return KeyedDecodingContainer(TreeFields<Key>(fields: fields))
    }
    func unkeyedContainer() throws -> UnkeyedDecodingContainer {
        guard case .array(let entries) = value else { throw wrong([JSONValue].self) }
        return TreeEntries(entries: entries)
    }
    func singleValueContainer() throws -> SingleValueDecodingContainer { self }

    func decodeNil() -> Bool { if case .null = value { true } else { false } }
    func decode(_ type: Bool.Type) throws -> Bool { if case .bool(let it) = value { it } else { throw wrong(type) } }
    func decode(_ type: String.Type) throws -> String { if case .string(let it) = value { it } else { throw wrong(type) } }
    func decode(_ type: Double.Type) throws -> Double { if case .number(let it) = value { it } else { throw wrong(type) } }
    func decode(_ type: Float.Type) throws -> Float { Float(try decode(Double.self)) }
    private func whole<T: FixedWidthInteger>(_ type: T.Type) throws -> T {
        guard case .number(let number) = value, let it = T(exactly: number) else { throw wrong(type) }
        return it
    }
    func decode(_ type: Int.Type) throws -> Int { try whole(type) }
    func decode(_ type: Int8.Type) throws -> Int8 { try whole(type) }
    func decode(_ type: Int16.Type) throws -> Int16 { try whole(type) }
    func decode(_ type: Int32.Type) throws -> Int32 { try whole(type) }
    func decode(_ type: Int64.Type) throws -> Int64 { try whole(type) }
    func decode(_ type: UInt.Type) throws -> UInt { try whole(type) }
    func decode(_ type: UInt8.Type) throws -> UInt8 { try whole(type) }
    func decode(_ type: UInt16.Type) throws -> UInt16 { try whole(type) }
    func decode(_ type: UInt32.Type) throws -> UInt32 { try whole(type) }
    func decode(_ type: UInt64.Type) throws -> UInt64 { try whole(type) }
    func decode<T: Decodable>(_ type: T.Type) throws -> T { try read(type) }
}

private struct TreeFields<Key: CodingKey>: KeyedDecodingContainerProtocol {
    let fields: [String: JSONValue]
    var codingPath: [CodingKey] { [] }
    var allKeys: [Key] { fields.keys.compactMap(Key.init(stringValue:)) }

    private func at(_ key: CodingKey) throws -> TreeDecoder {
        guard let value = fields[key.stringValue] else {
            throw DecodingError.keyNotFound(key, .init(codingPath: codingPath, debugDescription: "No \(key.stringValue)"))
        }
        return TreeDecoder(value: value)
    }
    func contains(_ key: Key) -> Bool { fields[key.stringValue] != nil }
    func decodeNil(forKey key: Key) throws -> Bool { try at(key).decodeNil() }
    func decode(_ type: Bool.Type, forKey key: Key) throws -> Bool { try at(key).decode(type) }
    func decode(_ type: String.Type, forKey key: Key) throws -> String { try at(key).decode(type) }
    func decode(_ type: Double.Type, forKey key: Key) throws -> Double { try at(key).decode(type) }
    func decode(_ type: Int.Type, forKey key: Key) throws -> Int { try at(key).decode(type) }
    func decode<T: Decodable>(_ type: T.Type, forKey key: Key) throws -> T { try at(key).read(type) }
    func nestedContainer<Nested: CodingKey>(keyedBy type: Nested.Type, forKey key: Key) throws -> KeyedDecodingContainer<Nested> {
        try at(key).container(keyedBy: type)
    }
    func nestedUnkeyedContainer(forKey key: Key) throws -> UnkeyedDecodingContainer { try at(key).unkeyedContainer() }
    func superDecoder() throws -> Decoder { TreeDecoder(value: .object(fields)) }
    func superDecoder(forKey key: Key) throws -> Decoder { try at(key) }
}

private struct TreeEntries: UnkeyedDecodingContainer {
    let entries: [JSONValue]
    var codingPath: [CodingKey] { [] }
    var currentIndex = 0
    var count: Int? { entries.count }
    var isAtEnd: Bool { currentIndex >= entries.count }

    init(entries: [JSONValue]) { self.entries = entries }
    private func here() throws -> TreeDecoder {
        guard !isAtEnd else { throw DecodingError.valueNotFound(JSONValue.self, .init(codingPath: [], debugDescription: "The list has ended")) }
        return TreeDecoder(value: entries[currentIndex])
    }
    private mutating func passing<T>(_ read: (TreeDecoder) throws -> T) throws -> T {
        let value = try read(here())
        currentIndex += 1
        return value
    }
    mutating func decodeNil() throws -> Bool {
        guard try here().decodeNil() else { return false }
        currentIndex += 1
        return true
    }
    mutating func decode<T: Decodable>(_ type: T.Type) throws -> T { try passing { try $0.read(type) } }
    mutating func nestedContainer<Nested: CodingKey>(keyedBy type: Nested.Type) throws -> KeyedDecodingContainer<Nested> {
        try passing { try $0.container(keyedBy: type) }
    }
    mutating func nestedUnkeyedContainer() throws -> UnkeyedDecodingContainer { try passing { try $0.unkeyedContainer() } }
    mutating func superDecoder() throws -> Decoder { try passing { $0 } }
}
