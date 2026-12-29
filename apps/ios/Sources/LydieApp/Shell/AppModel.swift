import LydieContracts
import LydieCore
import PlumeKit
import SwiftUI
import UIKit

// The core of the app: which workspace is open, and its screens. It lives as long as the app.
@MainActor @Observable
final class AppModel: ScreenSource {
    struct Workspace: Decodable, Equatable {
        enum Kind: String, Decodable { case opening, open, failed }
        let kind: Kind
        // Goes up with each workspace that opens: the screens of the one before are over.
        let opened: Int
        let hosted: Bool
        let message: String?
    }
    private(set) var workspace: Workspace?
    private(set) var shell: Shell!
    @ObservationIgnored let core: Core
    @ObservationIgnored private var screens = 0
    @ObservationIgnored private var arrival: Arrival?

    struct Setup: Encodable {
        var apiUrl: String?
        var webUrl: String?
        var version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0.0.0"
        var system = UIDevice.current.userInterfaceIdiom == .pad ? "iPad" : "iPhone"
        var isDevelopment = false

        // Of this build: project.yml puts them in Info.plist. Without an address nothing leaves the phone.
        static var build: Setup {
            func value(_ key: String) -> String? { (Bundle.main.object(forInfoDictionaryKey: key) as? String).flatMap { $0.isEmpty ? nil : $0 } }
            #if DEBUG
            return Setup(apiUrl: value("LydieAPI"), webUrl: value("LydieWeb"), isDevelopment: true)
            #else
            return Setup(apiUrl: value("LydieAPI"), webUrl: value("LydieWeb"))
            #endif
        }
    }

    init(core: Core, setup: Setup = .build) {
        self.core = core
        shell = Shell(source: self)
        provideSystemSheets(to: core)
        core.provide("network.forget") { _ in
            Core.forgetNetwork()
            await MainActor.run { PlumeEditor.clearImages() }
            return "null"
        }
        core.listen("workspace") { json in
            guard let next = try? JSONDecoder().decode(Workspace.self, from: Data(json.utf8)) else { return }
            DispatchQueue.main.async { MainActor.assumeIsolated { [weak self] in self?.take(next) } }
        }
        providePush(to: core)
        provideCapture(to: core)
        PageText.provide(to: core)
        core.listen("news") { json in
            guard let news = try? JSONDecoder().decode(News.self, from: Data(json.utf8)) else { return }
            DispatchQueue.main.async { MainActor.assumeIsolated { [weak self] in self?.hear(news) } }
        }
        core.listen("kept") { _ in
            DispatchQueue.main.async {
                MainActor.assumeIsolated { [weak self] in
                    self?.shell.say(.error, "A page is gone", detail: "What you wrote on it was not sent. It is kept on this phone, under Workspaces.")
                }
            }
        }
        #if DEBUG
        Watchdog.shared.watchMain()
        #endif
        send("start", setup)
    }

    private func take(_ next: Workspace) {
        if next.opened != workspace?.opened {
            shell.path = []
            shell.sheets = []
            shell.clearToasts()
            shell.choices.close()
            shell.leaving = nil
        }
        workspace = next
        goThere()
        // The first page opened does not wait for the editor to start.
        if next.kind == .open { Engines.prepare(isHosted: next.hosted) }
    }

    // What happened without a press (js/phone/app.ts).
    private struct News: Decodable {
        enum Kind: String, Decodable { case toast, open }
        enum Place: String, Decodable { case captures, workspaces }
        let type: Kind
        let style: LydieToastStyle?
        let message: String?
        let detail: String?
        let show: Place?
        let page: String?
        let thread: String?
    }
    private func hear(_ news: News) {
        switch news.type {
        case .toast:
            let sheet: SheetRoute? = news.show.map { $0 == .captures ? .captures : .workspaces }
            shell.say(news.style ?? .info, news.message ?? "", detail: news.detail, button: sheet == nil ? nil : "Show") { [shell] in
                if let sheet { shell?.present(sheet) }
            }
        case .open:
            guard let page = news.page else { return }
            shell.open(page: page)
            if let thread = news.thread { shell.present(.comments(page: page, thread: thread)) }
        }
    }

    // The core counts a visit, and fetches ahead what is inside.
    func shown(page: String?) { send("shown", ["page": page]) }
    func openText(_ page: String) -> PageText.Open? { PageText.Open(page, isHosted: workspace?.hosted ?? false, core: core) }
    func image(page: String, src: String) async -> ImageAddress { await core.image(page: page, src: src) }
    func tapped(notification: Data) { core.send("notificationTapped", String(decoding: notification, as: UTF8.self)) }

    // Also before a workspace is open: a widget can start the app.
    func arrive(_ next: Arrival) {
        arrival = next
        goThere()
    }
    private func goThere() {
        guard let next = arrival, let workspace, workspace.kind == .open else { return }
        arrival = nil
        shell.sheets = []
        shell.path = []
        switch next {
        case .newPage, .search: shell.errand = next
        // Of the workspace that was open when the widget was drawn.
        case .page(let id, let isHosted): if isHosted == workspace.hosted { shell.open(page: id) }
        }
    }

    func tryAgain() { core.send("tryAgain", "null") }
    func openLocalWorkspace() { core.send("openLocalWorkspace", "null") }

    // MARK: Screens

    func connect(name: String, open: JSONValue, receive: @escaping @Sendable (String) -> Void) -> Connection {
        struct Tell: Encodable { let screen: Int, message: String }
        screens += 1
        let (number, core) = (screens, core)
        core.listen("screen \(number)", receive)
        send("openScreen", JSONValue.object(["screen": .number(Double(number)), "name": .string(name), "open": open]))
        return Connection(
            send: { message in
                guard let json = try? JSONEncoder().encode(Tell(screen: number, message: message)) else { return }
                core.send("tell", String(decoding: json, as: UTF8.self))
            },
            close: {
                core.send("closeScreen", #"{"screen":\#(number)}"#)
                core.listen("screen \(number)", nil)
            })
    }

    private func send(_ name: String, _ input: some Encodable) {
        guard let json = try? JSONEncoder().encode(input) else { return }
        core.send(name, String(decoding: json, as: UTF8.self))
    }

    // MARK: The app's coming and going

    // What was typed is stored before the system suspends the app: it gives some seconds for that.
    func enterBackground() {
        // Before the core stores what there is and goes quiet.
        PageText.isAway = true
        let application = UIApplication.shared
        var task = UIBackgroundTaskIdentifier.invalid
        let end = {
            guard task != .invalid else { return }
            application.endBackgroundTask(task)
            task = .invalid
        }
        task = application.beginBackgroundTask(withName: "Storing pages", expirationHandler: end)
        Task {
            _ = try? await core.call("background")
            end()
        }
    }
    func enterForeground() {
        core.send("foreground", "null")
        PageText.isAway = false
    }
}
