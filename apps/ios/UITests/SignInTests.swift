import XCTest

@MainActor
final class SignInTests: XCTestCase {
    func testPassword() throws { try play("signIn-password", SignInReading()) }
    func testProviders() throws { try play("signIn-providers", SignInReading()) }
    func testStartOver() throws { try play("signIn-start-over", SignInReading()) }

    // Nowhere in the tree, and never copied. The replayer holds State and the recordings to the same.
    func testPasswordIsNotShown() throws {
        let secret = "correct horse 7391"
        UIPasteboard.general.string = "before"
        let copies = UIPasteboard.general.changeCount
        let app = try openRecording("signIn-password")
        let field = app.secureTextFields["password"]
        XCTAssert(field.waitForExistence(timeout: 20))
        field.tap()
        field.typeText(secret)
        XCTAssertEqual((field.value as? String)?.count, secret.count)
        let shown = app.debugDescription
        XCTAssert(shown.contains("password"), "the tree is not the screen's")
        for part in [secret, "correct", "horse", "7391"] { XCTAssertFalse(shown.contains(part), "the tree has the password") }
        // Copying is not offered on what was typed.
        field.press(forDuration: 1.2)
        for name in ["Copy", "Cut"] { XCTAssertFalse(app.menuItems[name].exists, "\(name) is offered") }
        XCTAssertEqual(UIPasteboard.general.changeCount, copies)
        XCTAssertEqual(UIPasteboard.general.string, "before")
        app.terminate()
    }
}

// The screen of a recording at its start, for a test that is not of its steps.
@MainActor
func openRecording(_ name: String) throws -> XCUIApplication {
    let folder = URL(fileURLWithPath: NSTemporaryDirectory()).appendingPathComponent("open-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    let app = XCUIApplication(bundleIdentifier: "co.lydie.app")
    app.launchArguments = ["-replay", name, ProcessInfo.processInfo.environment["RECORDINGS"]!, folder.path]
    app.launchEnvironment = ["JSC_useJIT": "false"]
    app.launch()
    return app
}

@MainActor
private struct SignInReading: Reading {
    func perform(_ action: SignInAction, _: SignInState, _ hand: Hand) -> [String]? {
        switch action {
        case .useProvider(let use): return press(use.provider == .apple ? "apple" : "google", hand)
        case .signIn(let signIn):
            guard hand.type(signIn.email, into: "email"), hand.type(signIn.password, into: "password") else { return nil }
            return press("signIn", hand)
        case .verify(let verify): return hand.type(verify.code, into: "code") ? press("verify", hand) : nil
        case .useOther: return press("other", hand)
        case .update: return press("openStore", hand)
        case .unknown: return nil
        }
    }
    private func press(_ id: String, _ hand: Hand) -> [String]? {
        let button = hand.find(id)
        return hand.reach(button) && button.isEnabled && hand.tap(button) ? [] : nil
    }

    func performed(_ effect: SignInEffect, _: SignInState, _ hand: Hand) {
        switch effect {
        case .clearCode:
            let field = hand.find("code")
            if field.exists, let value = field.value as? String, value != field.placeholderValue, !value.isEmpty { hand.note("the code is still there") }
        // The sheet closes, which a recording does not have, and it opens no other app.
        case .signedIn, .openStore, .unknown: break
        }
    }

    func differences(_ state: SignInState, _ seen: Tree) {
        let isPassword = state.step == .password
        for id in ["email", "password", "signIn"] { seen.want((seen.byId[id] != nil) == isPassword, "\(id) at \(state.step)") }
        for id in ["code", "verify"] { seen.want((seen.byId[id] != nil) != isPassword, "\(id) at \(state.step)") }
        for provider in [LydieAccountProvider.apple, .google] {
            let button = seen.byId[provider.rawValue]
            let wanted = state.providers.contains(provider)
            seen.want((button != nil) == wanted, "the button of \(provider): want \(wanted)")
            if let button { seen.want(button.label == "Continue with \(provider == .apple ? "Apple" : "Google")", "the button says \(button.label)") }
            if let button { seen.want(button.isEnabled == (state.pending == nil), "whether \(provider) can be pressed") }
        }
        for id in ["signIn", "verify"] {
            if let button = seen.byId[id], state.pending != nil { seen.want(!button.isEnabled, "\(id) can be pressed twice") }
        }
        let texts = [("note", state.note), ("other", state.other), ("error", state.error), ("update", state.update?.text), ("openStore", state.update?.button)]
        for (id, text) in texts { seen.says(id, text) }
    }
}
