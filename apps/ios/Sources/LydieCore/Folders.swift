import Foundation

// Where the app keeps things. These are the React Native app's places (op-sqlite's databases in Library, the
// attachments and the mark of an installation in Documents), so an install over it finds everything.
public struct Folders: Sendable {
    public var documents: URL
    public var library: URL
    public var caches: URL
    public var temporary: URL
    // Of the App Group, which the extensions have too.
    public var shared: URL?

    public init(documents: URL, library: URL, caches: URL, temporary: URL, shared: URL? = nil) {
        self.documents = documents
        self.library = library
        self.caches = caches
        self.temporary = temporary
        self.shared = shared
    }

    public static let app = Folders(
        documents: .documentsDirectory, library: .libraryDirectory, caches: .cachesDirectory, temporary: .temporaryDirectory,
        shared: FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: "group.\(Bundle.main.bundleIdentifier ?? "")"))

    // One of its own for each test.
    public static func inside(_ root: URL) throws -> Folders {
        let made = ["Documents", "Library", "Caches", "tmp", "Shared"].map { root.appending(path: $0, directoryHint: .isDirectory) }
        for folder in made { try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true) }
        return Folders(documents: made[0], library: made[1], caches: made[2], temporary: made[3], shared: made[4])
    }

    var paths: [String: String] {
        ["documents": documents, "library": library, "caches": caches, "temporary": temporary, "shared": shared].compactMapValues(\.self).mapValues { url in
            let path = url.path(percentEncoded: false)
            return path.count > 1 && path.hasSuffix("/") ? String(path.dropLast()) : path
        }
    }
}
