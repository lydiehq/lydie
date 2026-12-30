import XCTest

@MainActor
final class DeleteAccountTests: XCTestCase {
    func testOffline() throws { try play("deleteAccount-offline", DeleteAccountReading()) }
    func testPassword() throws { try play("deleteAccount-password", DeleteAccountReading()) }
    func testProvider() throws { try play("deleteAccount-provider", DeleteAccountReading()) }

    func testPasswordIsNotShown() throws {
        let secret = "correct horse 7391"
        let app = try openRecording("deleteAccount-password")
        let field = app.secureTextFields["password"]
        XCTAssert(field.waitForExistence(timeout: 20))
        while !field.isHittable { app.swipeUp() }
        field.tap()
        field.typeText(secret)
        let shown = app.debugDescription
        for part in [secret, "correct", "horse", "7391"] { XCTAssertFalse(shown.contains(part), "the tree has the password") }
        app.terminate()
    }
}

@MainActor
private struct DeleteAccountReading: Reading {
    func perform(_ action: DeleteAccountAction, _ state: DeleteAccountState, _ hand: Hand) -> [String]? {
        switch action {
        case .retry: return press("retry", hand)
        case .update: return press("openStore", hand)
        case .answer(let answer): return hand.answer(answer.yes)
        case .deleteAccount(let delete):
            // What is not asked for cannot be typed, and without all of it the button is off.
            guard (delete.password != nil) == state.password, (delete.code != nil) == (state.code != nil) else { return nil }
            if let password = delete.password, !hand.type(password, into: "password") { return nil }
            if let code = delete.code, !hand.type(code, into: "code") { return nil }
            return press(state.provider == .apple ? "apple" : "delete", hand)
        case .unknown: return nil
        }
    }
    private func press(_ id: String, _ hand: Hand) -> [String]? {
        let button = hand.find(id)
        return hand.reach(button) && button.isEnabled && hand.tap(button) ? [] : nil
    }

    func performed(_ effect: DeleteAccountEffect, _: DeleteAccountState, _ hand: Hand) {
        switch effect {
        case .confirm(let ask): hand.showsQuestion(ask.message, ask.detail, ask.confirm)
        case .deleted(let deleted):
            hand.wants(hand.app.alerts.staticTexts[deleted.message], "what was done")
            hand.wants(hand.app.alerts.staticTexts[deleted.detail], deleted.detail)
            hand.app.alerts.buttons["OK"].tap()
        case .goHome, .openStore, .unknown: break
        }
    }

    func differences(_ state: DeleteAccountState, _ seen: Tree) {
        if seen.has("Cancel") || seen.has("OK") { return }
        // Without an account there is nothing to delete, whatever else State still has.
        let isThere = !state.notes.isEmpty
        seen.want(seen.with("note:").isEmpty != isThere, "the notes")
        for note in seen.with("note:") { seen.want(state.notes.contains(note.label), "a note says \(note.label)") }
        seen.want(!isThere || state.password || seen.byId["password"] == nil, "a password is asked for")
        if !isThere { for id in ["password", "code", "delete", "apple", "error"] { seen.want(seen.byId[id] == nil, "\(id) without an account") } }
        // What is below the notes may be off screen, where a Form has made no row yet.
        let texts: [(String, String?)] = [
            ("message", state.message), ("retry", state.retry), ("update", state.update?.text), ("openStore", state.update?.button), ("error", state.error),
            ("called", state.code), ("delete", state.phase == .ready && state.provider != .apple ? state.button : nil),
        ]
        for (id, text) in texts where isThere { if text == nil || seen.byId[id] != nil { seen.says(id, text) } }
    }
}
