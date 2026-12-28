import LydieCore
import UIKit
import UserNotifications

// The phone's part of notifications: the permission, the address Apple gives the app here, and the taps.
@MainActor
func providePush(to core: Core) {
    core.provide("push.permission") { _ in
        switch await UNUserNotificationCenter.current().notificationSettings().authorizationStatus {
        case .notDetermined: #""undetermined""#
        case .denied: #""denied""#
        default: #""granted""#
        }
    }
    core.provide("push.request") { _ in
        try await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .badge, .sound]) ? "true" : "false"
    }
    core.provide("push.address") { _ in
        struct Address: Encodable { let platform = "ios", token: String, app: String, environment: String }
        let token = try await Notifications.shared.address()
        #if DEBUG
        let environment = "sandbox"
        #else
        let environment = "production"
        #endif
        let address = Address(token: token.map { String(format: "%02x", $0) }.joined(), app: Bundle.main.bundleIdentifier ?? "", environment: environment)
        return String(decoding: try JSONEncoder().encode(address), as: UTF8.self)
    }
}

@MainActor
final class Notifications: NSObject, UNUserNotificationCenterDelegate {
    static let shared = Notifications()
    private var waiting: [UUID: CheckedContinuation<Data, Error>] = [:]
    private var early: Data?
    // One that started the app waits for this.
    var onTap: ((Data) -> Void)? {
        didSet {
            guard let onTap, let early else { return }
            self.early = nil
            onTap(early)
        }
    }

    func address() async throws -> Data {
        let id = UUID()
        return try await withCheckedThrowingContinuation { continuation in
            waiting[id] = continuation
            UIApplication.shared.registerForRemoteNotifications()
            // Without a network the system may never answer.
            Task {
                try? await Task.sleep(for: .seconds(20))
                waiting.removeValue(forKey: id)?.resume(throwing: CoreError(message: "Apple did not answer. Try again when you are online."))
            }
        }
    }
    func registered(_ result: Result<Data, Error>) {
        let told = waiting
        waiting = [:]
        for each in told.values { each.resume(with: result) }
    }

    // Also while the app is open: the inbox is not always in sight.
    nonisolated func userNotificationCenter(_: UNUserNotificationCenter, willPresent _: UNNotification) async -> UNNotificationPresentationOptions { [.banner, .list] }
    nonisolated func userNotificationCenter(_: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
        let sent = response.notification.request.content.userInfo
        guard response.actionIdentifier == UNNotificationDefaultActionIdentifier, JSONSerialization.isValidJSONObject(sent),
            let data = try? JSONSerialization.data(withJSONObject: sent)
        else { return }
        await MainActor.run { if let onTap { onTap(data) } else { early = data } }
    }
}

final class AppDelegate: NSObject, UIApplicationDelegate {
    func application(_: UIApplication, didFinishLaunchingWithOptions _: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        UNUserNotificationCenter.current().delegate = Notifications.shared
        return true
    }
    func application(_: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken token: Data) { Notifications.shared.registered(.success(token)) }
    func application(_: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) { Notifications.shared.registered(.failure(error)) }
}
