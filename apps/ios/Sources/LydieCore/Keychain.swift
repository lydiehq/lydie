import Foundation
import Security

// What the core keeps secret. Its calls come on a queue of their own.
public protocol SecretStore: Sendable {
    func get(_ key: String) throws -> String?
    func set(_ key: String, _ value: String) throws
    func delete(_ key: String) throws
}

// The keychain, in items as expo-secure-store writes them: a sign-in made in the React Native app is this
// app's too. After the first unlock, since the app can start before a person looks at it, and on this device
// only: not in a backup restored to another.
public struct Keychain: SecretStore {
    private let service: String
    public init(service: String = "app:no-auth") { self.service = service }

    public struct Failure: LocalizedError {
        let status: OSStatus
        public var errorDescription: String? { SecCopyErrorMessageString(status, nil) as String? ?? "Keychain \(status)" }
    }

    private func item(_ key: String) -> [CFString: Any] {
        let name = Data(key.utf8)
        return [kSecClass: kSecClassGenericPassword, kSecAttrService: service, kSecAttrGeneric: name, kSecAttrAccount: name]
    }

    public func get(_ key: String) throws -> String? {
        var found: AnyObject?
        let status = SecItemCopyMatching(item(key).merging([kSecMatchLimit: kSecMatchLimitOne, kSecReturnData: true]) { $1 } as CFDictionary, &found)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let data = found as? Data else { throw Failure(status: status) }
        return String(data: data, encoding: .utf8)
    }

    public func set(_ key: String, _ value: String) throws {
        let new: [CFString: Any] = [kSecValueData: Data(value.utf8), kSecAttrAccessible: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly]
        var status = SecItemAdd(item(key).merging(new) { $1 } as CFDictionary, nil)
        if status == errSecDuplicateItem { status = SecItemUpdate(item(key) as CFDictionary, new as CFDictionary) }
        guard status == errSecSuccess else { throw Failure(status: status) }
    }

    public func delete(_ key: String) throws {
        let status = SecItemDelete(item(key) as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else { throw Failure(status: status) }
    }
}

// For tests and measurements, which must not see this phone's account.
public final class MemorySecrets: SecretStore, @unchecked Sendable {
    private let lock = NSLock()
    private var values: [String: String] = [:]
    public init() {}
    public func get(_ key: String) -> String? { lock.withLock { values[key] } }
    public func set(_ key: String, _ value: String) { lock.withLock { values[key] = value } }
    public func delete(_ key: String) { lock.withLock { values[key] = nil } }
}
