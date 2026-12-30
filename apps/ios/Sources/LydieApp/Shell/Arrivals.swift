import Foundation
import UIKit

// What the app is opened for from outside: a widget, a link, the app icon's menu.
enum Arrival: Equatable {
    // Home does these, as if it was asked there.
    case newPage, search
    case page(id: String, isHosted: Bool)

    // lydie://capture-new, capture-search, d/<id> and cloud/<id>, as the widgets write them.
    init?(_ url: URL) {
        let id = url.pathComponents.last { $0 != "/" }
        switch (url.host(), id) {
        case ("capture-new", _): self = .newPage
        case ("capture-search", _): self = .search
        case ("d", let id?): self = .page(id: id, isHosted: false)
        case ("cloud", let id?): self = .page(id: id, isHosted: true)
        default: return nil
        }
    }
    // project.yml, UIApplicationShortcutItems.
    init?(_ item: UIApplicationShortcutItem) {
        switch item.type {
        case "new": self = .newPage
        case "search": self = .search
        default: return nil
        }
    }
}

// The app icon's menu is told to the scene: at its start by the options, later by its delegate.
@MainActor
final class Shortcuts: NSObject, UIWindowSceneDelegate {
    private static var early: Arrival?
    static var onChoose: ((Arrival) -> Void)? {
        didSet {
            guard let onChoose, let early else { return }
            self.early = nil
            onChoose(early)
        }
    }
    static func choose(_ item: UIApplicationShortcutItem) {
        guard let arrival = Arrival(item) else { return }
        if let onChoose { onChoose(arrival) } else { early = arrival }
    }
    func windowScene(_: UIWindowScene, performActionFor item: UIApplicationShortcutItem) async -> Bool {
        Self.choose(item)
        return Arrival(item) != nil
    }
}

extension AppDelegate {
    func application(_: UIApplication, configurationForConnecting session: UISceneSession, options: UIScene.ConnectionOptions) -> UISceneConfiguration {
        if let item = options.shortcutItem { Shortcuts.choose(item) }
        let configuration = UISceneConfiguration(name: nil, sessionRole: session.role)
        configuration.delegateClass = Shortcuts.self
        return configuration
    }
}
