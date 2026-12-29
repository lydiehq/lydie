#if DEBUG || HARNESS
import LydieContracts
import LydieCore
import SwiftUI

// That nothing of an account stays on the phone, that nothing typed is lost, and that photos fit in memory. What
// each expects is in AGENTS.md, "Checks".
@MainActor
enum SafetyTests {
    private typealias Checks = [(name: String, detail: String?)]
    private static func wait(_ seconds: Double = 10, _ until: () -> Bool) async -> Bool {
        let end = CACurrentMediaTimeMs() + seconds * 1000
        while CACurrentMediaTimeMs() < end {
            if until() { return true }
            try? await Task.sleep(for: .milliseconds(20))
        }
        return until()
    }

    // MARK: -leaving <address of packages/host/test/account-server.ts>

    static func leaving(_ server: String, show: (AppModel) -> Void) async {
        var checks: Checks = []
        func check(_ name: String, _ ok: Bool, _ detail: @autoclosure () -> String) { checks.append((name, ok ? nil : detail())) }
        let root = URL.temporaryDirectory.appending(path: "leaving-\(UUID().uuidString)")
        do {
            let folders = try Folders.inside(root)
            let secrets = MemorySecrets()
            let app = AppModel(core: Core(script: Scripts.bench, folders: folders, secrets: secrets), setup: .init(apiUrl: server, isDevelopment: true))
            show(app)
            _ = await wait { app.workspace?.kind == .open }
            for (how, next) in [("signing out", nil), ("signing in as someone else", "ben@example.com")] {
                let ann = try await enter(app, folders, as: "ann@example.com", title: "Ann's secret")
                let image = URL(string: "\(server)/images/\(ann.user).png")!
                let isKept = await wait { cached(image) }
                check("\(how): the image was kept until then", isKept, "it never was; the page says: \(text()?.text ?? "no text")")
                let isListed = await wait { read(folders, "widget.json").contains("Ann's secret") && read(folders, "destinations.json").contains(ann.workspace) }
                check("\(how): the widgets and the share sheet had the account", isListed, read(folders, "widget.json") + read(folders, "destinations.json"))
                // Photos are off in this build: a file as they would leave it.
                let photos = folders.documents.appending(path: "account-attachments/\(ann.user)")
                try FileManager.default.createDirectory(at: photos, withIntermediateDirectories: true)
                try Data("photo".utf8).write(to: photos.appending(path: "photo"))
                check("\(how): its database was there", databases(folders).contains { $0.contains(ann.user) }, "\(databases(folders))")

                if let next { try await signIn(app, as: next) } else {
                    let workspaces = Opened<Workspaces>(app)
                    workspaces.perform = { [weak workspaces] in if case .confirm(let ask) = $0 { workspaces?.dispatch(.answer(.init(ask: ask.ask, yes: true))) } }
                    _ = await wait { workspaces.state != nil }
                    workspaces.dispatch(.signOut)
                    _ = await wait(20) { app.workspace?.kind == .open && app.workspace?.hosted == false }
                }
                check("\(how): the notes on this phone open", app.workspace?.hosted == false, "\(String(describing: app.workspace))")
                let isGone = await wait { !databases(folders).contains { $0.contains(ann.user) } }
                check("\(how): no database", isGone, "\(databases(folders))")
                check("\(how): no photos", !FileManager.default.fileExists(atPath: photos.path()), "they are still there")
                let isForgotten = await wait { !cached(image) }
                check("\(how): no image", isForgotten, "it is still kept")
                let isBlank = await wait { !read(folders, "widget.json").contains("Ann's secret") && !read(folders, "widget.json").contains("Shared by Ann") }
                check("\(how): no title in the widgets", isBlank, read(folders, "widget.json"))
                let isOff = await wait { !read(folders, "destinations.json").contains(ann.workspace) }
                check("\(how): no place in the share sheet", isOff, read(folders, "destinations.json"))
                let session = secrets.get("lydie.session_3a_" + server.replacing(":", with: "_3a_").replacing("/", with: "_2f_"))
                if let next { check("\(how): the session is the new one's", session?.contains(next) == true && session?.contains("ann@") == false, session ?? "none") }
                else { check("\(how): no session", session == nil, session ?? "") }
            }
            await app.core.stop()
        } catch { check("the test ran to its end", false, "\(error)") }
        try? FileManager.default.removeItem(at: root)
        HostTests.finish(checks)
    }

    private struct Account: Decodable { let user: String, workspace: String, name: String, page: String }
    private static func enter(_ app: AppModel, _ folders: Folders, as email: String, title: String) async throws -> Account {
        try await signIn(app, as: email)
        let account = try await app.core.call("firstHosted", ["title": title], as: Account.self)
        _ = await wait { app.workspace?.kind == .open && app.workspace?.hosted == true }
        app.shell.path = [.page(id: account.page, isNew: false)]
        let id = UUID().uuidString.lowercased()
        let folder = folders.shared!.appending(path: "capture/queue/\(id)")
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let to = #"{"kind":"hosted","workspaceId":"\#(account.workspace)","userId":"\#(account.user)","name":"\#(account.name)"}"#
        let item = #"{"version":1,"id":"\#(id)","createdAt":"2026-12-28T10:00:00Z","title":"Shared by Ann","note":"","text":"Some words","files":[],"destination":\#(to)}"#
        try Data(item.utf8).write(to: folder.appending(path: "item.json"))
        app.enterForeground()
        return account
    }
    private static func signIn(_ app: AppModel, as email: String) async throws {
        let screen = Opened<SignIn>(app)
        var isDone = false
        screen.perform = { _ in isDone = true }
        // Someone else than before: the workspace closes, and this screen with it.
        let opened = app.workspace?.opened
        _ = await wait { screen.state != nil }
        screen.dispatch(.signIn(.init(email: email, password: "password")))
        if await !wait(20, { isDone || app.workspace?.opened != opened || screen.state?.error != nil }) || screen.state?.error != nil { throw SignInFailed(message: screen.state?.error ?? "no answer") }
    }
    private struct SignInFailed: Error { let message: String }

    private static func databases(_ folders: Folders) -> [String] {
        ((try? FileManager.default.contentsOfDirectory(atPath: folders.library.path())) ?? []).filter { $0.hasPrefix("lydie-hosted-") }
    }
    private static func read(_ folders: Folders, _ name: String) -> String {
        (try? String(contentsOf: folders.shared!.appending(path: "capture/\(name)"), encoding: .utf8)) ?? ""
    }
    // As a new start would find it: PlumeKit's own cache is on the disk (Objects.swift).
    private static func cached(_ address: URL) -> Bool {
        URLCache(memoryCapacity: 0, diskCapacity: 100 << 20, directory: .cachesDirectory.appending(path: "plume-images")).cachedResponse(for: URLRequest(url: address)) != nil
    }

    // MARK: -comments <address of packages/host/test/account-server.ts>

    // The page's text and its sheet of comments, which are two screens.
    static func comments(_ server: String, show: (AppModel) -> Void) async {
        var checks: Checks = []
        func check(_ name: String, _ ok: Bool, _ detail: @autoclosure () -> String) { checks.append((name, ok ? nil : detail())) }
        let root = URL.temporaryDirectory.appending(path: "comments-\(UUID().uuidString)")
        do {
            let app = AppModel(core: Core(script: Scripts.bench, folders: try Folders.inside(root), secrets: MemorySecrets()), setup: .init(apiUrl: server, isDevelopment: true))
            show(app)
            _ = await wait { app.workspace?.kind == .open }
            try await signIn(app, as: "ann@example.com")
            let page = try await app.core.call("firstHosted", ["title": "Discussed"], as: Account.self).page
            _ = await wait { app.workspace?.kind == .open && app.workspace?.hosted == true }
            app.shell.path = [.page(id: page, isNew: false)]
            _ = await wait { text()?.text.contains("Under the image") == true }
            guard let shown = PageText.shown(page) else { throw CoreError(message: "the page has no text") }
            func marks() -> [String] { shown.editor.blocks.flatMap(\.decorations).filter { $0.group == "comments" }.map(\.id) }

            await carets(app, shown, check)

            struct Made: Decodable { let here: String, gone: String }
            let made = try await app.core.call("commentOn", ["page": page, "here": "Under the", "gone": "no such passage"], as: Made.self)
            let isMarked = await wait { marks() == [made.here] }
            check("a comment is marked in the text", isMarked, "\(marks())")
            check("how many there are is said over it", shown.state.comments == 2, "\(shown.state.comments)")
            check("this person may comment", shown.editor.onComment != nil, "there is no such item in the menu")

            shown.editor.onOpenComment?(made.here)
            check("a tap opens its thread", app.shell.sheets == [.comments(page: page, thread: made.here)], "\(app.shell.sheets)")
            var sheet: Opened<Comments>? = Opened<Comments>(app, open: .object(["page": .string(page), "thread": .string(made.here)]))
            let isTold = await wait { sheet?.state?.threads.first { $0.id == made.gone }?.passageGone == true }
            check("the sheet says that a passage is gone", isTold, "\(String(describing: sheet?.state?.threads))")
            check("and not of the other", sheet?.state?.threads.first { $0.id == made.here }?.passageGone == false, "it does")

            var undo: (() -> Void)?
            sheet?.perform = { [weak sheet] effect in
                if case .deleted(let deleted) = effect, let sheet { let held = sheet.holding; undo = { held(.undoDelete(.init(comment: deleted.comment))) } }
            }
            sheet?.dispatch(.typeComment(.init(text: "Half a comment")))
            _ = await wait { sheet?.state?.compose?.text == "Half a comment" }
            _ = await wait { sheet?.state?.threads.first { $0.id == made.here }?.canDelete == true }
            sheet?.dispatch(.deleteComment(.init(comment: made.here)))
            let isDeleted = await wait { marks().isEmpty && undo != nil }
            check("a deleted one is no longer marked", isDeleted, "\(marks())")
            app.shell.sheets = []
            sheet = nil
            try await Task.sleep(for: .milliseconds(500))
            undo?()
            undo = nil
            let isBack = await wait { marks() == [made.here] }
            check("its Undo works after the sheet has closed", isBack, "\(marks())")

            try await Task.sleep(for: .milliseconds(500))
            shown.editor.textView.selectedRange = NSRange(location: (shown.editor.textView.text as NSString).range(of: "image").location, length: 5)
            try await Task.sleep(for: .milliseconds(200))
            if let quote = shown.editor.engine.quote() { shown.editor.onComment?(quote) }
            check("a new one opens the sheet", app.shell.sheets == [.comments(page: page, thread: nil)], "\(app.shell.sheets)")
            let new = Opened<Comments>(app, open: .object(["page": .string(page)]))
            let isDraft = await wait { new.state?.passage == "image" }
            check("about what was selected", isDraft, new.state?.passage ?? "no passage")
            check("with what was typed there before the sheet closed", new.state?.compose?.text == "Half a comment", new.state?.compose?.text ?? "no field")
            await app.core.stop()
        } catch { check("the test ran to its end", false, "\(error)") }
        try? FileManager.default.removeItem(at: root)
        HostTests.finish(checks)
    }

    // What the others are told of this person's caret. Nothing is typed: a letter would tell of it by itself.
    private static func carets(_ app: AppModel, _ shown: PageText, _ check: (String, Bool, @autoclosure () -> String) -> Void) async {
        let (engine, view) = (shown.editor.engine, shown.editor.textView)
        let pass = engine.onShared
        // The last thing said of it, as the web's editors read it: a place, or null.
        var told: Bool?
        engine.onShared = { output in
            for update in output.awareness {
                let said = String(decoding: Data(base64Encoded: update) ?? Data(), as: UTF8.self)
                if said.contains(#""cursor":{"#) { told = true } else if said.contains(#""cursor":null"#) { told = false }
            }
            pass?(output)
        }
        defer { engine.onShared = pass }
        // As a finger does it: the text takes the keyboard, and the caret goes to the letter in the same turn.
        func tap() {
            view.becomeFirstResponder()
            view.selectedRange = NSRange(location: (view.text as NSString).range(of: "the image").location + 4, length: 0)
        }
        tap()
        check("a tap into a line tells the others of the caret", await wait(5) { told == true }, "\(String(describing: told))")
        view.resignFirstResponder()
        check("it goes with the keyboard", await wait(5) { told == false }, "\(String(describing: told))")
        tap()
        _ = await wait(5) { told == true }
        app.enterBackground()
        check("and as the app is left", await wait(5) { told == false }, "\(String(describing: told))")
        app.enterForeground()
        check("and is back with the app", await wait(5) { told == true }, "\(String(describing: told))")
        app.shell.present(.comments(page: shown.page, thread: nil))
        check("a sheet over the text takes it away", await wait(5) { told == false }, "\(String(describing: told)), editing \(shown.editor.isEditing)")
        app.shell.sheets = []
        check("and it is back when the sheet closes, if the text still has it", await wait(5) { told == shown.editor.isEditing }, "\(String(describing: told)), editing \(shown.editor.isEditing)")
        view.resignFirstResponder()
        _ = await wait(5) { told == false }
    }

    // MARK: -saving <address of packages/host/test/account-server.ts>

    // A keychain that takes nothing more.
    private final class FullSecrets: SecretStore, @unchecked Sendable {
        private let held = MemorySecrets()
        private let lock = NSLock()
        private var isFull = false
        func fill() { lock.withLock { isFull = true } }
        func get(_ key: String) throws -> String? { held.get(key) }
        func set(_ key: String, _ value: String) throws {
            if lock.withLock({ isFull }) { throw CoreError(message: "The keychain takes nothing") }
            held.set(key, value)
        }
        func delete(_ key: String) throws { held.delete(key) }
    }

    // That no page takes typing it cannot save, and nothing half done goes with what closes over it.
    static func saving(_ server: String, show: (AppModel) -> Void) async {
        var checks: Checks = []
        func check(_ name: String, _ ok: Bool, _ detail: @autoclosure () -> String) { checks.append((name, ok ? nil : detail())) }
        let root = URL.temporaryDirectory.appending(path: "saving-\(UUID().uuidString)")
        defer { PageText.breaks = nil }
        do {
            let secrets = FullSecrets()
            let app = AppModel(core: Core(script: Scripts.bench, folders: try Folders.inside(root), secrets: secrets), setup: .init(apiUrl: server, isDevelopment: true))
            show(app)
            _ = await wait { app.workspace?.kind == .open }
            struct Made: Decodable { let page: String, property: String }
            struct Stored: Decodable { let title: String, property: String?, markdown: String }
            let made = try await app.core.call("pageToType", JSONValue.null, as: Made.self)
            func stored() async throws -> Stored { try await app.core.call("readTyped", ["page": made.page, "property": made.property], as: Stored.self) }
            func type(_ words: String) {
                guard let view = text() else { return }
                view.selectedRange = NSRange(location: view.textStorage.length, length: 0)
                view.insertText(words)
            }
            app.shell.path = [.page(id: made.page, isNew: false)]
            _ = await wait { text()?.text.contains("First line") == true }
            guard let shown = PageText.shown(made.page) else { throw CoreError(message: "the page has no text") }

            _ = await wait { shown.editor.isEditable }
            PageText.breaks = .changes
            type(" one")
            try await Task.sleep(for: .seconds(1.5))
            var now = try await stored().markdown
            check("an editor that cannot say what changed is saved whole", now.contains("First line one"), now)
            PageText.breaks = .everything
            type(" two")
            _ = try await app.core.call("writeElsewhere", ["page": made.page, "markdown": "From elsewhere\n"], as: JSONValue.self)
            try await Task.sleep(for: .seconds(1.5))
            check("one that can say nothing keeps what was typed on screen", text()?.text.contains("one two") == true, text()?.text ?? "no text")
            check("takes no more, and says why", !shown.editor.isEditable && shown.trouble != nil, "\(shown.editor.isEditable) \(shown.trouble ?? "nothing said")")
            PageText.breaks = nil

            // What is typed in a sheet, and then a widget opens the app for a new page.
            app.shell.path = []
            app.shell.present(.editProperty(page: made.page, property: made.property))
            let field = await waitFor { firstResponder() as? (UIView & UITextInput) }
            field?.insertText("half done")
            try await Task.sleep(for: .milliseconds(200))
            app.arrive(.newPage)
            try await Task.sleep(for: .seconds(1.5))
            let property = try await stored().property
            check("a property that is being typed is written when a link closes its sheet", field != nil && property == "half done", property ?? "nothing, field \(field != nil)")

            app.shell.path = [.page(id: made.page, isNew: false)]
            _ = await wait { text() != nil && PageText.shown(made.page)?.state.shown == true }
            guard let left = PageText.shown(made.page) else { throw CoreError(message: "the page did not open again") }
            try await signIn(app, as: "ann@example.com")
            secrets.fill()
            let before = app.workspace?.opened
            _ = try? await app.core.call("firstHosted", ["title": "There"], as: Account.self)
            let isThere = await wait { app.workspace?.hosted == true && app.workspace?.opened != before }
            check("another workspace opens though the choice could not be kept", isThere, "\(String(describing: app.workspace))")
            check("and the page of the one before takes no more typing", !left.editor.isEditable, "it does")

            let start = CACurrentMediaTimeMs()
            let refused = await WebSignIn(start: { _ in false }).run(URL(string: server)!, scheme: "lydie")
            check("a sign-in whose sheet cannot open ends at once", refused == nil && CACurrentMediaTimeMs() - start < 1_000, "after \(CACurrentMediaTimeMs() - start) ms")
            let silent = await WebSignIn(lasts: .milliseconds(300), start: { _ in true }).run(URL(string: server)!, scheme: "lydie")
            check("and one that never answers, when the server takes it no more", silent == nil && CACurrentMediaTimeMs() - start < 10_000, "after \(CACurrentMediaTimeMs() - start) ms")
            await app.core.stop()
        } catch { check("the test ran to its end", false, "\(error)") }
        try? FileManager.default.removeItem(at: root)
        HostTests.finish(checks)
    }

    private static func waitFor<T>(_ find: () -> T?) async -> T? {
        _ = await wait { find() != nil }
        return find()
    }
    private static func firstResponder() -> UIView? {
        func find(_ view: UIView) -> UIView? { view.isFirstResponder ? view : view.subviews.lazy.compactMap(find).first }
        return UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.flatMap(\.windows).lazy.compactMap(find).first
    }

    // MARK: -kill write <folder>, then -kill read <folder> <ms it had after the app was left>

    private struct Typed: Codable { let kind: String, value: String, at: Double }
    private struct Typing: Codable { var page: String, property: String, typed: [Typed] }

    static func type(in folder: URL, _ app: AppModel) async {
        struct Made: Decodable { let page: String, property: String }
        do {
            _ = await wait { app.workspace?.kind == .open }
            let made = try await app.core.call("pageToType", JSONValue.null, as: Made.self)
            app.shell.path = [.page(id: made.page, isNew: false)]
            let head = Opened<PageHead>(app, open: .string(made.page))
            _ = await wait { head.state?.phase == .ready && text()?.text.contains("First line") == true }
            guard let view = text() else { return }
            view.becomeFirstResponder()
            var typing = Typing(page: made.page, property: made.property, typed: [])
            for number in 1... {
                for kind in ["title", "property", "text"] {
                    // Nobody types into an app that is not in front.
                    guard UIApplication.shared.applicationState == .active else { return }
                    let value = "\(kind)-\(number)-end"
                    switch kind {
                    case "title": head.dispatch(.typeTitle(.init(text: value)))
                    case "property": head.dispatch(.writeProperty(.init(property: made.property, text: value)))
                    default:
                        view.selectedRange = NSRange(location: view.textStorage.length, length: 0)
                        view.insertText(" \(value)")
                    }
                    typing.typed.append(Typed(kind: kind, value: value, at: CACurrentMediaTimeMs()))
                    try JSONEncoder().encode(typing).write(to: folder.appending(path: "typed.json"), options: .atomic)
                    try await Task.sleep(for: .milliseconds(120))
                }
            }
        } catch { NSLog("kill: %@", "\(error)") }
    }

    static func readTyped(in folder: URL, after ms: Int, _ app: AppModel) async {
        var checks: Checks = []
        func check(_ name: String, _ ok: Bool, _ detail: @autoclosure () -> String) { checks.append(("after \(ms) ms: \(name)", ok ? nil : detail())) }
        struct Stored: Decodable { let title: String, property: String?, markdown: String }
        do {
            let isOpen = await wait(20) { app.workspace?.kind == .open }
            check("the database opens", isOpen, "\(String(describing: app.workspace))")
            let typing = try JSONDecoder().decode(Typing.self, from: Data(contentsOf: folder.appending(path: "typed.json")))
            let stored = try await app.core.call("readTyped", ["page": typing.page, "property": typing.property], as: Stored.self)
            check("something was typed", typing.typed.count >= 3, "\(typing.typed.count)")
            let last = typing.typed.last?.value
            func isThere(_ kind: String, _ has: (String) -> Bool) -> Bool {
                // Ended this soon the app may not have heard that it was left: then it is held to the rule for that.
                let values = typing.typed.filter { $0.kind == kind && (ms >= 250 || $0.at < typing.typed.last!.at - mostLostMs) }.map(\.value)
                if kind == "text" { return values.allSatisfy(has) }
                // The last of them, or a later one.
                let later = typing.typed.filter { $0.kind == kind }.map(\.value)
                return values.last.map { least in later.suffix(from: later.lastIndex(of: least)!).contains(where: has) } ?? true
            }
            check("the title", isThere("title") { stored.title == $0 }, "typed to \(last ?? ""), stored \(stored.title)")
            check("the property", isThere("property") { stored.property == $0 }, "typed to \(last ?? ""), stored \(stored.property ?? "none")")
            check("the text", isThere("text") { stored.markdown.contains($0) }, "typed to \(last ?? ""), stored …\(stored.markdown.suffix(80))")
        } catch { check("the test ran to its end", false, "\(error)") }
        HostTests.finish(checks)
    }

    // MARK: -kill now <folder> <ms of typing>, then -kill lost <folder>

    // The worst moment: somebody types without a pause, and the app is gone right after a letter in a word.
    // `scrolls`: and a finger scrolls for so long before.
    static func typeUntilKilled(in folder: URL, after ms: Double, scrolls: Double, _ app: AppModel) async {
        struct Made: Decodable { let page: String, property: String }
        do {
            _ = await wait { app.workspace?.kind == .open }
            let made = try await app.core.call("pageToType", JSONValue.null, as: Made.self)
            app.shell.path = [.page(id: made.page, isNew: false)]
            _ = await wait { text()?.text.contains("First line") == true }
            guard let view = text() else { return }
            view.becomeFirstResponder()
            try Data(made.page.utf8).write(to: folder.appending(path: "page.txt"))
            // Each letter with its time. What `write` has taken outlives the process.
            let file = folder.appending(path: "letters.txt")
            try Data().write(to: file)
            let log = try FileHandle(forWritingTo: file)
            let start = CACurrentMediaTimeMs()
            for number in 0... {
                let letter = number % 7 == 0 ? " " : String(UnicodeScalar(UInt8(97 + (number * 11 + number / 7) % 26)))
                view.selectedRange = NSRange(location: view.textStorage.length, length: 0)
                view.insertText(letter)
                let now = CACurrentMediaTimeMs()
                try log.write(contentsOf: Data("\(now)\t\(letter)\n".utf8))
                if now - start >= ms, number % 7 == 4 {
                    // As a finger that scrolls does it: the main thread goes on in the mode for that.
                    let until = Date(timeIntervalSinceNow: scrolls / 1000)
                    while scrolls > 0, until > .now { RunLoop.main.run(mode: .tracking, before: until) }
                    if scrolls > 0 { try log.write(contentsOf: Data("\(CACurrentMediaTimeMs())\t\n".utf8)) }
                    kill(getpid(), SIGKILL)
                }
                try await Task.sleep(for: .milliseconds(45))
            }
        } catch { NSLog("kill: %@", "\(error)") }
    }

    // The longest that typed text may go unsaved (`PageText.changed`), and the time to write it.
    private static let mostLostMs = 1250.0

    static func readLost(in folder: URL, _ app: AppModel) async {
        var checks: Checks = []
        struct Stored: Decodable { let markdown: String }
        do {
            let isOpen = await wait(20) { app.workspace?.kind == .open }
            checks.append(("the database opens", isOpen ? nil : "\(String(describing: app.workspace))"))
            let page = try String(contentsOf: folder.appending(path: "page.txt"), encoding: .utf8)
            let lines = try String(contentsOf: folder.appending(path: "letters.txt"), encoding: .utf8).split(separator: "\n").map { $0.split(separator: "\t") }
            let letters = lines.filter { $0.count == 2 }
            let typed = letters.map { String($0[1]) }.joined()
            let stored = try await app.core.call("readBody", ["page": page], as: Stored.self).markdown.replacing("First line", with: "").trimmingCharacters(in: .newlines)
            let isPiece = typed.hasPrefix(stored)
            checks.append(("what is stored is what was typed, up to a letter", isPiece ? nil : "typed \(typed), stored \(stored)"))
            // From the first letter that is missing to the end of the app.
            let lost = stored.count < letters.count ? Double(lines.last![0])! - Double(letters[stored.count][0])! : 0
            checks.append(("ms of typing lost: \(Int(lost))", lost <= mostLostMs && isPiece ? nil : "\(letters.count - stored.count) of \(letters.count) letters"))
        } catch { checks.append(("the test ran to its end", "\(error)")) }
        HostTests.finish(checks)
    }

    private static func text() -> UITextView? {
        func find(_ view: UIView) -> UITextView? {
            if let text = view as? UITextView, text.accessibilityIdentifier == "text" { return text }
            for inside in view.subviews { if let found = find(inside) { return found } }
            return nil
        }
        return UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.windows.first }.first.flatMap(find)
    }

    // MARK: -photos

    // The first run had 122 and 80.
    private static let mostMb = 200.0, afterwardsMb = 120.0

    static func photos(show: (AppModel) -> Void) async {
        var checks: Checks = []
        let root = URL.temporaryDirectory.appending(path: "photos-\(UUID().uuidString)")
        do {
            let folders = try Folders.inside(root)
            let app = AppModel(core: Core(script: Scripts.bench, folders: folders, secrets: MemorySecrets()), setup: .init())
            show(app)
            _ = await wait { app.workspace?.kind == .open }
            let photo = folders.temporary.appending(path: "photo.jpg")
            try autoreleasepool { try jpeg().write(to: photo) }
            let page = try await app.core.call("photoPage", ["photo": .string(photo.path()), "count": .number(40)] as [String: JSONValue], as: String.self)
            let before = Measure.footprint()
            app.shell.path = [.page(id: page, isNew: false)]
            _ = await wait { (text()?.contentSize.height ?? 0) > 2_000 }
            try await Task.sleep(for: .seconds(1))
            guard let view = text() else { throw CancellationError() }
            var most = 0.0
            var end = 0.0
            for direction in [1.0, -1.0] {
                // As far as it goes, also as the images make it longer.
                var stood = 0
                while stood < 20 {
                    let (from, to) = (view.contentOffset.y, view.contentOffset.y + direction * 60)
                    view.contentOffset.y = min(max(to, -view.adjustedContentInset.top), max(0, view.contentSize.height - view.bounds.height))
                    stood = view.contentOffset.y == from ? stood + 1 : 0
                    most = max(most, Measure.footprint())
                    end = max(end, view.contentOffset.y)
                    try await Task.sleep(for: .milliseconds(16))
                }
            }
            app.shell.path = []
            try await Task.sleep(for: .seconds(5))
            let after = Measure.footprint()
            let said = "\(before) MB before, \(most) MB at most, \(after) MB five seconds after"
            NSLog("photos: %@", said)
            checks = [
                ("40 photos were scrolled past", end > 5_000 ? nil : "\(end) points"),
                ("never over \(mostMb) MB: \(most)", most <= mostMb ? nil : said),
                ("under \(afterwardsMb) MB five seconds after: \(after)", after < afterwardsMb ? nil : said),
            ]
            await app.core.stop()
        } catch { checks.append(("the test ran to its end", "\(error)")) }
        try? FileManager.default.removeItem(at: root)
        HostTests.finish(checks)
    }

    // As a phone's camera makes them: 12 megapixels.
    private static func jpeg() -> Data {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        return UIGraphicsImageRenderer(size: CGSize(width: 4032, height: 3024), format: format).jpegData(withCompressionQuality: 0.8) { context in
            for x in 0..<32 {
                for y in 0..<24 {
                    UIColor(hue: Double(x) / 32, saturation: 0.7, brightness: 0.4 + Double(y) / 48, alpha: 1).setFill()
                    context.fill(CGRect(x: x * 126, y: y * 126, width: 126, height: 126))
                }
            }
        }
    }
}

// The app over what a test makes, coming and going as the app does.
struct TestedApp: View {
    let run: (_ show: @escaping (AppModel) -> Void) async -> Void
    @Environment(\.scenePhase) private var phase
    @State private var app: AppModel?

    var body: some View {
        ZStack { if let app { WorkspaceView(app: app).comesAndGoes(app, phase) } }.task { await run { app = $0 } }
    }
}
#endif
