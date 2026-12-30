import Foundation

enum Scripts {
    static let core = url("core")
    #if DEBUG || HARNESS
    // What the app has, and calls that seed and measure.
    static let bench = url("bench")
    // The recordings' own harness.
    static let replay = url("replay")
    static let conformance = url("conformance")
    static let hostSuite = url("host-suite")
    static let speed = url("speed")
    #endif
    private static func url(_ name: String) -> URL { Bundle.main.url(forResource: name, withExtension: "js")! }
}

#if DEBUG || HARNESS
enum TestFiles {
    static let documents = URL.documentsDirectory

    static func fresh(_ name: String) -> String {
        let path = documents.appending(path: name).path(percentEncoded: false)
        for suffix in ["", "-wal", "-shm"] { try? FileManager.default.removeItem(atPath: path + suffix) }
        return path
    }
}

struct Page: Decodable, Identifiable, Sendable, Equatable {
    let id: String
    let title: String
    let childCount: Int
}
struct Path: Encodable { let path: String }
struct Opened_: Decodable { let workspaceId: String }
#endif
