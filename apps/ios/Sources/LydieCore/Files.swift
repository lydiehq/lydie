import Foundation

// The core's files (js/phone/native.ts), on a queue of their own. Paths are whole, and only inside the app's
// folders: a name from a server must not lead out of them.
final class Files: @unchecked Sendable {
    let queue = DispatchQueue(label: "Lydie files", qos: .userInitiated)
    private let roots: [String]

    init(_ folders: Folders) { roots = folders.paths.values.map { URL(fileURLWithPath: $0).standardizedFileURL.path(percentEncoded: false) }.map { $0.hasSuffix("/") ? $0 : $0 + "/" } }

    private func url(_ path: String) throws -> URL {
        let url = URL(fileURLWithPath: path).standardizedFileURL
        let whole = url.path(percentEncoded: false)
        guard roots.contains(where: { whole.hasPrefix($0) || whole + "/" == $0 }) else { throw CoreError(message: "Not one of the app's files: \(path)") }
        return url
    }

    func read(_ path: String) throws -> Data? {
        let url = try url(path)
        guard FileManager.default.fileExists(atPath: url.path(percentEncoded: false)) else { return nil }
        return try Data(contentsOf: url)
    }

    func write(_ path: String, _ data: Data) throws {
        let url = try url(path)
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try data.write(to: url, options: .atomic)
    }

    // By name, with JSON both ways. Nil: not one of these.
    func answer(_ name: String, _ json: String) throws -> String? {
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
