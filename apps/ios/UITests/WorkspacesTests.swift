import XCTest

@MainActor
final class WorkspacesTests: XCTestCase {
    func testOffline() throws { try play("workspaces-offline", WorkspacesReading()) }
    func testSignOut() throws { try play("workspaces-sign-out", WorkspacesReading()) }
    func testSignedOut() throws { try play("workspaces-signed-out", WorkspacesReading()) }
    func testSwitch() throws { try play("workspaces-switch", WorkspacesReading()) }
    func testTrouble() throws { try play("workspaces-trouble", WorkspacesReading()) }
}

@MainActor
private struct WorkspacesReading: Reading {
    func perform(_ action: WorkspacesAction, _: WorkspacesState, _ hand: Hand) -> [String]? {
        switch action {
        case .pickWorkspace(let pick): return press("workspace:\(pick.workspace ?? "phone")", hand)
        case .retry: return press("retry", hand)
        case .update: return press("openStore", hand)
        case .dismissRefused: return press("dismiss", hand)
        case .shareText(let share): return press("share:\(share.text)", hand)
        case .deleteText(let delete): return press("delete:\(delete.text)", hand)
        case .signIn: return press("signIn", hand)
        case .signOut: return press("signOut", hand)
        case .deleteAccount: return press("deleteAccount", hand)
        case .openCaptures: return press("captures", hand)
        case .answer(let answer): return hand.answer(answer.yes)
        case .unknown: return nil
        }
    }
    private func press(_ id: String, _ hand: Hand) -> [String]? {
        let button = hand.find(id)
        return hand.reach(button) && button.isEnabled && hand.tap(button) ? [] : nil
    }

    func performed(_ effect: WorkspacesEffect, _: WorkspacesState, _ hand: Hand) {
        switch effect {
        case .signIn: hand.shows("signIn", sheet: true)
        case .deleteAccount: hand.shows("deleteAccount", sheet: true)
        case .openCaptures: hand.shows("Shared to Lydie", sheet: true)
        case .share(let share):
            let sheet = hand.app.otherElements["ActivityListView"]
            hand.wants(sheet, "the share sheet for \(share.text.count) characters")
            let close = hand.app.buttons["header.closeButton"]
            // The system's sheet takes no tap while it still comes.
            for _ in 0..<3 where close.waitForExistence(timeout: 5) {
                Thread.sleep(forTimeInterval: 1)
                if close.exists { close.tap() }
                if close.waitForNonExistence(timeout: 4) { break }
            }
            if close.exists { hand.note("the share sheet stayed") }
        case .confirm(let ask): hand.showsQuestion(ask.message, ask.detail, ask.confirm)
        case .toast(let toast): hand.showsToast(toast.message, toast.detail)
        // Home is under a sheet, which a recording does not have, and it opens no other app.
        case .goHome, .openStore, .unknown: break
        }
    }

    func differences(_ state: WorkspacesState, _ seen: Tree) {
        // An alert has the tree to itself.
        if seen.has("Cancel") { return }
        seen.piece(state.workspaces.map { "workspace:\($0.id ?? "phone")" }, ["workspace:"])
        for entry in state.workspaces {
            guard let row = seen.byId["workspace:\(entry.id ?? "phone")"] else { continue }
            let label = [entry.name, entry.detail].compactMap { $0 }.joined(separator: ", ")
            seen.want(row.label == label && row.isSelected == entry.selected, "workspace: want \(label) \(entry.selected) have \(row.label) \(row.isSelected)")
        }
        let texts: [(String, String?)] = [
            ("heading", state.heading), ("message", state.message), ("retry", state.retry), ("update", state.update?.text),
            ("openStore", state.update?.button), ("sync", state.sync), ("dismiss", state.refused?.button), ("account", state.account),
            ("signIn", state.signIn), ("signOut", state.canSignOut ? "Sign out" : nil),
            ("deleteAccount", state.canDelete ? "Delete account…" : nil),
            ("loading", state.loading ? "Loading" : nil),
        ]
        // Last, so below the screen when there is much above it.
        if seen.byId["captures"] != nil { seen.says("captures", "Sharing and widgets, What other apps send to Lydie, and what its widgets show") }
        for (id, text) in texts { seen.says(id, text) }
        seen.piece((state.refused?.reasons ?? []).indices.map { "refused:\($0)" }, ["refused:"])
        for (at, reason) in (state.refused?.reasons ?? []).enumerated() { seen.says("refused:\(at)", reason) }
        seen.piece(state.kept.map { "kept:\($0.id)" }, ["kept:"])
        for kept in state.kept { seen.says("kept:\(kept.id)", kept.text) }
        if let button = seen.byId["signOut"] { seen.want(button.isEnabled != state.signingOut, "whether sign out can be pressed") }
        if let button = seen.byId["deleteAccount"] { seen.want(button.isEnabled == (state.canDelete && !state.signingOut), "whether the account can be deleted") }
    }
}

// What the account's three screens have in common for their tests.
extension Hand {
    func answer(_ yes: Bool) -> [String]? {
        guard app.alerts.buttons["Cancel"].waitForExistence(timeout: 3) else { return nil }
        let button = app.alerts.buttons.matching(NSPredicate(format: yes ? "label != %@" : "label == %@", "Cancel")).firstMatch
        button.tap()
        _ = app.alerts.firstMatch.waitForNonExistence(timeout: 3)
        return []
    }
    func showsQuestion(_ message: String, _ detail: String?, _ confirm: String) {
        wants(app.alerts.staticTexts[message], "the question")
        if let detail { wants(app.alerts.staticTexts[detail], detail) }
        wants(app.alerts.buttons[confirm], confirm)
    }
    // By a drag, as a keyboard of digits has no key for it. `reach` would begin its own on the keys.
    private func putAwayKeyboard() {
        let keyboard = app.keyboards.firstMatch
        guard keyboard.exists else { return }
        let origin = app.coordinate(withNormalizedOffset: .zero)
        let from = CGVector(dx: 12, dy: keyboard.frame.minY - 90)
        origin.withOffset(from).press(forDuration: 0.05, thenDragTo: origin.withOffset(CGVector(dx: 12, dy: app.frame.maxY - 10)), withVelocity: .default, thenHoldForDuration: 0)
        _ = keyboard.waitForNonExistence(timeout: 2)
    }
    // In place of what is there.
    func type(_ text: String, into id: String) -> Bool {
        let field = find(id)
        guard reach(field), field.isEnabled else { return false }
        field.tap()
        for _ in 0..<4 {
            guard let old = field.value as? String, old != field.placeholderValue, !old.isEmpty else { break }
            field.coordinate(withNormalizedOffset: CGVector(dx: 0.98, dy: 0.5)).tap()
            field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: old.count))
        }
        field.typeText(text)
        putAwayKeyboard()
        return true
    }
}
extension Tree {
    func says(_ id: String, _ text: String?) {
        want(byId[id]?.label == text, "\(id): want \(text ?? "none") have \(byId[id]?.label ?? "none")")
    }
}
