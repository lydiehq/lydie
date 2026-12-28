import CSQLite
import Foundation

public enum SQLValue {
    case null, integer(Int64), real(Double), text(String), blob(Data)
}

struct SQLFailure: Error { let message: String }

// One connection with a queue of its own: statements run in the order they were asked for, and never
// on the thread that asked. PowerSync's Rust extension is loaded into each.
final class SQLConnection: @unchecked Sendable {
    private let queue: DispatchQueue
    private var db: OpaquePointer?
    private var statements: [String: OpaquePointer] = [:]
    private var order: [String] = []
    private static let kept = 100

    init(name: String) {
        queue = DispatchQueue(label: "Lydie database \(name)", qos: .userInitiated)
    }

    struct Answer {
        // The rows as a JSON array, still in C's memory: the thread that has the context makes one
        // JavaScript string of it, without a Swift string between.
        let rows: UnsafeMutablePointer<CChar>
        let changes: Int
        let lastId: Int64
    }

    func open(path: String, readOnly: Bool, extensionPath: String, done: @escaping (Error?) -> Void) {
        queue.async { [self] in
            let flags = (readOnly ? SQLITE_OPEN_READONLY : SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE) | SQLITE_OPEN_NOMUTEX
            guard sqlite3_open_v2(path, &db, flags, nil) == SQLITE_OK else { return done(failure("open")) }
            _ = proof_allow_extensions(db)
            var message: UnsafeMutablePointer<CChar>?
            guard sqlite3_load_extension(db, extensionPath, "sqlite3_powersync_init", &message) == SQLITE_OK else {
                return done(SQLFailure(message: "extension: \(message.map { String(cString: $0) } ?? "?")"))
            }
            done(nil)
        }
    }

    func run(_ sql: String, _ sets: [[SQLValue]], done: @escaping (Result<Answer, Error>) -> Void) {
        queue.async { [self] in done(Result { try runNow(sql, sets) }) }
    }

    func close(done: @escaping () -> Void) {
        queue.async { [self] in
            for statement in statements.values { sqlite3_finalize(statement) }
            statements = [:]
            order = []
            sqlite3_close_v2(db)
            db = nil
            done()
        }
    }

    private func runNow(_ sql: String, _ sets: [[SQLValue]]) throws -> Answer {
        let statement = try prepare(sql)
        defer {
            sqlite3_reset(statement)
            sqlite3_clear_bindings(statement)
        }
        let before = sqlite3_total_changes64(db)
        var rows = ProofRows()
        for values in sets {
            sqlite3_reset(statement)
            rows.length = 0
            rows.rows = 0
            for (index, value) in values.enumerated() { bind(statement, Int32(index + 1), value) }
            let code = proof_rows(statement, &rows)
            guard code == SQLITE_OK else {
                free(rows.text)
                throw failure(sql, code)
            }
        }
        return Answer(
            rows: rows.text ?? strdup("[]"), changes: Int(sqlite3_total_changes64(db) - before),
            lastId: sqlite3_last_insert_rowid(db))
    }

    private func prepare(_ sql: String) throws -> OpaquePointer {
        if let known = statements[sql] { return known }
        var statement: OpaquePointer?
        guard sqlite3_prepare_v3(db, sql, -1, UInt32(SQLITE_PREPARE_PERSISTENT), &statement, nil) == SQLITE_OK,
            let statement
        else { throw failure(sql) }
        if order.count >= Self.kept { sqlite3_finalize(statements.removeValue(forKey: order.removeFirst())) }
        statements[sql] = statement
        order.append(sql)
        return statement
    }

    private func bind(_ statement: OpaquePointer, _ at: Int32, _ value: SQLValue) {
        switch value {
        case .null: sqlite3_bind_null(statement, at)
        case .integer(let number): sqlite3_bind_int64(statement, at, number)
        case .real(let number): sqlite3_bind_double(statement, at, number)
        case .text(let text):
            var text = text
            _ = text.withUTF8 { bytes in
                bytes.withMemoryRebound(to: CChar.self) {
                    proof_bind_text(statement, at, $0.baseAddress ?? UnsafePointer(bitPattern: 1), Int32($0.count))
                }
            }
        case .blob(let data):
            _ = data.withUnsafeBytes { proof_bind_blob(statement, at, $0.baseAddress, Int32($0.count)) }
        }
    }

    private func failure(_ what: String, _ code: Int32? = nil) -> SQLFailure {
        if code == SQLITE_MISMATCH { return SQLFailure(message: "a blob was selected: \(what)") }
        return SQLFailure(message: "\(String(cString: sqlite3_errmsg(db))) (\(what.prefix(300)))")
    }
}
