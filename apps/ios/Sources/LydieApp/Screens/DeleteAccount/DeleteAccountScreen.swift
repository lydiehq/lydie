import LydieContracts
import SwiftUI

enum DeleteAccount: Contract {
    typealias State = DeleteAccountState
    typealias Action = DeleteAccountAction
    typealias Effect = DeleteAccountEffect
    static let name = "deleteAccount"
}

struct DeleteAccountScreen: View {
    @Environment(Shell.self) private var shell

    var body: some View {
        ScreenView(DeleteAccount.self) { state, dispatch in
            // Nobody is signed in any more, whatever else State still has.
            if state.notes.isEmpty { Ink.surface.ignoresSafeArea() } else { DeleteAccountForm(state: state, dispatch: dispatch) }
        } perform: { effect, dispatch in
            switch effect {
            case .goHome: shell.goHome()
            case .deleted(let deleted): Notice.show(deleted.message, detail: deleted.detail)
            case .openStore: shell.openStore()
            case .confirm(let ask):
                shell.ask(ask.message, detail: ask.detail, confirm: ask.confirm, isDestructive: ask.destructive) {
                    dispatch(.answer(.init(ask: ask.ask, yes: $0)))
                }
            case .unknown: break
            }
        }
        .navigationTitle("Delete account").navigationBarTitleDisplayMode(.inline)
    }
}

private struct DeleteAccountForm: View {
    let state: DeleteAccountState
    let dispatch: Dispatch<DeleteAccountAction>
    // They leave these fields in the one action that deletes.
    @State private var password = ""
    @State private var code = ""

    private var isReady: Bool {
        !state.pending && (!state.password || !password.isEmpty) && (state.code == nil || !code.trimmingCharacters(in: .whitespaces).isEmpty)
    }

    var body: some View {
        Form {
            Group {
                Section {
                    ForEach(Array(state.notes.enumerated()), id: \.offset) { at, note in
                        Text(note).font(.subheadline).foregroundStyle(Ink.text).accessibilityIdentifier("note:\(at)")
                    }
                }
                if let update = state.update { UpdateNeeded(update: update) { dispatch(.update) } }
                if state.phase == .loading { ProgressView().frame(maxWidth: .infinity).accessibilityLabel("Loading").accessibilityIdentifier("loading") }
                if state.password {
                    Section {
                        SecureField("Password", text: $password).textContentType(.password).submitLabel(.done).accessibilityIdentifier("password")
                    }
                }
                if let called = state.code {
                    Section {
                        // A backup code has letters, so not the number pad.
                        TextField("Code", text: $code).textContentType(.oneTimeCode).keyboardType(.asciiCapable)
                            .textInputAutocapitalization(.never).autocorrectionDisabled().monospaced().submitLabel(.done)
                            .accessibilityLabel(called).accessibilityIdentifier("code")
                    } header: { Text(called).textCase(nil).accessibilityIdentifier("called") }
                }
                if state.message != nil || state.retry != nil {
                    Section {
                        if let message = state.message { Text(message).font(.subheadline).foregroundStyle(Ink.secondary).accessibilityIdentifier("message") }
                        if let retry = state.retry { Button(retry) { dispatch(.retry) }.accessibilityIdentifier("retry") }
                    }
                }
                if state.phase == .ready {
                    Section {
                        Group {
                            if state.provider == .apple { AppleButton(isPending: state.pending, isOff: !isReady, action: delete) } else {
                                WideButton(state.button, isPending: state.pending, isDestructive: state.provider == nil, action: delete)
                                    .disabled(!isReady).accessibilityIdentifier("delete")
                            }
                        }
                        .bare()
                    } footer: {
                        if let error = state.error { Text(error).font(.subheadline).foregroundStyle(Ink.danger).accessibilityIdentifier("error") }
                    }
                }
            }
            .listRowBackground(Ink.pressed)
        }
        .scrollContentBackground(.hidden).background(Ink.surface).scrollDismissesKeyboard(.interactively)
        .animation(.snappy(duration: 0.25), value: state)
        .onChange(of: state.error) { if let error = state.error { AccessibilityNotification.Announcement(error).post() } }
    }

    private func delete() {
        dispatch(.deleteAccount(.init(password: state.password ? password : nil, code: state.code == nil ? nil : code)))
    }
}

// Said to be read and closed, over whatever the app shows by then: the screen that says it goes first.
@MainActor
private enum Notice {
    static func show(_ message: String, detail: String) {
        Task {
            // After the sheets that go, and after what the system may ask then, as whether to save a password.
            for _ in 0..<600 {
                try? await Task.sleep(for: .milliseconds(100))
                guard let root = root, root.presentedViewController == nil, root.transitionCoordinator == nil else { continue }
                let alert = UIAlertController(title: message, message: detail, preferredStyle: .alert)
                alert.addAction(UIAlertAction(title: "OK", style: .default))
                return root.present(alert, animated: true)
            }
        }
    }
    private static var root: UIViewController? {
        UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.keyWindow?.rootViewController }.first
    }
}
