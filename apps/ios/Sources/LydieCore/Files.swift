import Foundation
import os

// The core's files (js/phone/native.ts), on a queue of their own. Paths are whole, and only inside the app's
// folders: a name from a server must not lead out of them.
final class Files: @unchecked Sendable {
    let queue = DispatchQueue(label: "Lydie files", qos: .userInitiated)
    private let roots: [String]

    private static let log = Logger(subsystem: "co.lydie.app", category: "files")

    init(_ folders: Folders) { roots = folders.paths.values.map { Self.real($0) + "/" } }

    // Without links, and the same whether the file is there yet or not. (`standardizedFileURL` is not: it leaves out
    // the "/private" that a phone has before the App Group only once there is a file.)
    static func real(_ path: String) -> String {
        var there = URL(fileURLWithPath: path).standardizedFileURL
        var rest: [String] = []
        while there.path != "/" {
            if let found = realpath(there.path, nil) {
                defer { free(found) }
                return ([String(cString: found)] + rest).joined(separator: "/")
            }
            rest.insert(there.lastPathComponent, at: 0)
            there.deleteLastPathComponent()
        }
        return "/" + rest.joined(separator: "/")
    }

    private func url(_ path: String) throws -> URL {
        let whole = Self.real(path)
        guard roots.contains(where: { (whole + "/").hasPrefix($0) }) else { throw CoreError(message: "Not one of the app's files: \(path)") }
        return URL(fileURLWithPath: whole)
    }

    // What a person reads has no path in it: that is in the log.
    private func plainly<T>(_ what: String, _ path: String, _ run: () throws -> T) throws -> T {
        do { return try run() } catch {
            Self.log.error("\(what, privacy: .public) \(path, privacy: .public): \(String(describing: error), privacy: .public)")
            let isFull = (error as? CocoaError)?.code == .fileWriteOutOfSpace
            throw CoreError(message: isFull ? "This phone is out of space. Free some, and try again." : "Lydie could not use its storage on this phone. Close Lydie and open it again.")
        }
    }

    func read(_ path: String) throws -> Data? { try plainly("read", path) { try reading(path) } }
    func write(_ path: String, _ data: Data) throws { try plainly("write", path) { try writing(path, data) } }
    func answer(_ name: String, _ json: String) throws -> String? { try plainly(name, json) { try answering(name, json) } }

    private func reading(_ path: String) throws -> Data? {
        let url = try url(path)
        guard FileManager.default.fileExists(atPath: url.path(percentEncoded: false)) else { return nil }
        return try Data(contentsOf: url)
    }

    private func writing(_ path: String, _ data: Data) throws {
        let url = try url(path)
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try data.write(to: url, options: .atomic)
    }

    // By name, with JSON both ways. Nil: not one of these.
    private func answering(_ name: String, _ json: String) throws -> String? {
        struct Asked: Decodable { let path: String?, paths: [String]?, to: String? }
        struct Info: Encodable { let name: String, isFolder: Bool, modifiedAt: Double }
        guard name.hasPrefix("file.") else { return nil }
        let asked = try JSONDecoder().decode(Asked.self, from: Data(json.utf8))
        let files = FileManager.default
        switch name {
        case "file.exists": return files.fileExists(atPath: try url(asked.path ?? "").path(percentEncoded: false)) ? "true" : "false"
        case "file.remove":
            let url = try url(asked.path ?? "")
            if files.fileExists(atPath: url.path(percentEncoded: false)) { try files.removeItem(at: url) }
            return "null"
        case "file.move":
            try files.moveItem(at: try url(asked.path ?? ""), to: try url(asked.to ?? ""))
            return "null"
        case "file.list":
            let folder = try url(asked.path ?? "")
            guard files.fileExists(atPath: folder.path(percentEncoded: false)) else { return "[]" }
            let keys: Set<URLResourceKey> = [.isDirectoryKey, .contentModificationDateKey]
            let found = try files.contentsOfDirectory(at: folder, includingPropertiesForKeys: Array(keys)).map { url in
                let values = try url.resourceValues(forKeys: keys)
                return Info(
                    name: url.lastPathComponent, isFolder: values.isDirectory ?? false,
                    modifiedAt: (values.contentModificationDate?.timeIntervalSince1970 ?? 0) * 1000)
            }
            return String(decoding: try JSONEncoder().encode(found), as: UTF8.self)
        case "file.excludeFromBackup":
            for path in asked.paths ?? [] {
                var url = try url(path)
                guard files.fileExists(atPath: url.path(percentEncoded: false)) else { continue }
                var values = URLResourceValues()
                values.isExcludedFromBackup = true
                try url.setResourceValues(values)
            }
            return "null"
        default: return nil
        }
    }
}
