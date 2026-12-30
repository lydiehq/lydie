import Foundation

// The files the app reads: capture-item.ts and capture-files.ts in packages/host/src have the other side.

struct Destination: Codable, Hashable {
    var kind: String
    var workspaceId: String?
    var userId: String?
    var name: String?

    static let phone = Destination(kind: "local")

    var isPhone: Bool { kind == "local" }
    var label: String { isPhone ? "Notes on this phone" : name ?? "Lydie Cloud" }

    // A renamed workspace is the same place.
    func isSamePlace(as other: Destination) -> Bool {
        kind == other.kind && workspaceId == other.workspaceId && userId == other.userId
    }
}

struct CaptureFile: Codable {
    var id: String
    var name: String
    var type: String
}

struct CaptureItem: Codable {
    var version = 1
    var id: String
    var createdAt: Date
    var title: String
    var note: String
    var url: String?
    var text: String?
    var files: [CaptureFile]
    var destination: Destination
}

private struct Destinations: Codable {
    var current: Destination?
    var destinations: [Destination]
}

enum CaptureError: LocalizedError {
    case noContainer
    case tooLarge(String)
    case unsupported

    var errorDescription: String? {
        switch self {
        case .noContainer: "Lydie's shared storage could not be opened."
        case .tooLarge(let name): "“\(name)” is over \(CaptureQueue.fileLimit / 1_000_000) MB."
        case .unsupported: "Lydie cannot take this."
        }
    }
}

// One item on its way into the queue: a folder the app does not look at until `commit` renames it.
final class CaptureQueue: Sendable {
    // The app reads a file into memory to store it.
    static let fileLimit = 50_000_000

    let id = UUID().uuidString.lowercased()
    private let root: URL
    private let staging: URL

    init() throws {
        // co.lydie.app.share is in group.co.lydie.app, the development build in its own.
        let app = (Bundle.main.bundleIdentifier ?? "").split(separator: ".").dropLast().joined(separator: ".")
        guard let container = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: "group.\(app)")
        else { throw CaptureError.noContainer }
        root = container.appendingPathComponent("capture", isDirectory: true)
        staging = root.appendingPathComponent(
            "queue/.new-\(Int(Date().timeIntervalSince1970))-\(id)", isDirectory: true)
        try FileManager.default.createDirectory(at: staging, withIntermediateDirectories: true)
    }

    func add(copying source: URL, name: String, type: String) throws -> CaptureFile {
        let size = try source.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0
        guard size <= Self.fileLimit else { throw CaptureError.tooLarge(name) }
        let file = CaptureFile(id: UUID().uuidString.lowercased(), name: name, type: type)
        try FileManager.default.copyItem(at: source, to: url(of: file))
        return file
    }

    func add(_ data: Data, name: String, type: String) throws -> CaptureFile {
        guard data.count <= Self.fileLimit else { throw CaptureError.tooLarge(name) }
        let file = CaptureFile(id: UUID().uuidString.lowercased(), name: name, type: type)
        try data.write(to: url(of: file))
        return file
    }

    func url(of file: CaptureFile) -> URL { staging.appendingPathComponent(file.id) }

    func commit(_ item: CaptureItem) throws {
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .iso8601
        try encoder.encode(item).write(to: staging.appendingPathComponent("item.json"), options: .atomic)
        try FileManager.default.moveItem(at: staging, to: root.appendingPathComponent("queue/\(id)", isDirectory: true))
        // Only which place is offered first next time.
        try? JSONEncoder().encode(item.destination).write(to: lastUsed, options: .atomic)
    }

    func discard() {
        try? FileManager.default.removeItem(at: staging)
    }

    // The places the app wrote down, the one to offer first in front. Before its first start, this phone.
    func destinations() -> [Destination] {
        let known = read(Destinations.self, from: root.appendingPathComponent("destinations.json"))
        let all = known?.destinations ?? []
        guard !all.isEmpty else { return [.phone] }
        let wanted = [read(Destination.self, from: lastUsed), known?.current].compactMap { $0 }
        let first = wanted.lazy.compactMap { place in all.first { $0.isSamePlace(as: place) } }.first ?? all[0]
        return [first] + all.filter { $0 != first }
    }

    private var lastUsed: URL { root.appendingPathComponent("last-used.json") }

    private func read<Value: Decodable>(_ type: Value.Type, from url: URL) -> Value? {
        (try? Data(contentsOf: url)).flatMap { try? JSONDecoder().decode(type, from: $0) }
    }
}
