import LydieContracts
import SwiftUI

enum SignIn: Contract {
    typealias State = SignInState
    typealias Action = SignInAction
    typealias Effect = SignInEffect
    static let name = "signIn"
}

// What is typed stays in the fields here: it goes to the core in the one action that signs in with it.
struct SignInScreen: View {
    @Environment(Shell.self) private var shell
    @State private var typed = Typed()

    fileprivate struct Typed {
        // Nil until it is touched: State says what it starts with.
        var email: String?
        var password = ""
        var code = ""
    }

    var body: some View {
        ScreenView(SignIn.self) { state, dispatch in
            SignInForm(state: state, dispatch: dispatch, typed: $typed)
                // The password was right, or is asked for again.
                .onChange(of: state.step) { typed.password = "" }
        } perform: { effect, _ in
            switch effect {
            case .signedIn:
                typed = Typed()
                shell.sheets.removeAll { $0 == .signIn }
            case .clearCode: typed.code = ""
            case .openStore: shell.openStore()
            case .unknown: break
            }
        }
        .navigationTitle("Sign in to Lydie Cloud").navigationBarTitleDisplayMode(.inline)
        .onDisappear { typed = Typed() }
    }
}

private struct SignInForm: View {
    let state: SignInState
    let dispatch: Dispatch<SignInAction>
    @Binding var typed: SignInScreen.Typed
    @FocusState private var field: Field?

    private enum Field { case email, password, code }
    private var email: String { typed.email ?? state.email }
    private var isBusy: Bool { state.pending != nil }
    private var canSignIn: Bool { !isBusy && !email.trimmingCharacters(in: .whitespaces).isEmpty && !typed.password.isEmpty }
    private var canVerify: Bool { !isBusy && !typed.code.trimmingCharacters(in: .whitespaces).isEmpty }

    var body: some View {
        Form {
            Group { if state.step == .password { password } else { code } }.listRowBackground(Ink.pressed)
        }
        .scrollContentBackground(.hidden).background(Ink.surface).scrollDismissesKeyboard(.interactively)
        .animation(.snappy(duration: 0.25), value: state)
        .onChange(of: state.step, initial: true) { if state.step != .password { field = .code } }
        .onChange(of: state.error) { if let error = state.error { AccessibilityNotification.Announcement(error).post() } }
    }

    @ViewBuilder private var password: some View {
        if let update = state.update { UpdateNeeded(update: update) { dispatch(.update) } }
        if !state.providers.isEmpty {
            Section {
                VStack(spacing: 12) {
                    ForEach(state.providers, id: \.self) { provider in
                        switch provider {
                        case .apple: AppleButton(isPending: state.pending == .apple, isOff: isBusy) { dispatch(.useProvider(.init(provider: provider))) }
                        case .google:
                            WideButton("Continue with Google", isPending: state.pending == .google) { dispatch(.useProvider(.init(provider: provider))) }
                                .disabled(isBusy).accessibilityIdentifier("google")
                        case .unknown: EmptyView()
                        }
                    }
                }
                .bare()
            }
        }
        Section {
            TextField("Email", text: Binding(get: { email }, set: { typed.email = $0 }))
                .textContentType(.username).keyboardType(.emailAddress).textInputAutocapitalization(.never).autocorrectionDisabled()
                .focused($field, equals: .email).submitLabel(.next).onSubmit { field = .password }.accessibilityIdentifier("email")
            SecureField("Password", text: $typed.password)
                .textContentType(.password).focused($field, equals: .password).submitLabel(.go).onSubmit { if canSignIn { signIn() } }
                .accessibilityIdentifier("password")
        } header: { Text("Or with your email and password").textCase(nil) } footer: { failure }
        Section {
            WideButton("Sign in", isPending: state.pending == .form, isPrimary: true, action: signIn).disabled(!canSignIn).accessibilityIdentifier("signIn").bare()
        }
    }

    @ViewBuilder private var code: some View {
        Section {
            TextField("Code", text: $typed.code)
                .textContentType(state.step == .code ? .oneTimeCode : nil).keyboardType(state.step == .code ? .numberPad : .asciiCapable)
                .textInputAutocapitalization(.never).autocorrectionDisabled().monospaced()
                .focused($field, equals: .code).submitLabel(.go).onSubmit { if canVerify { verify() } }.accessibilityIdentifier("code")
                // Another keyboard for the other kind of code.
                .id(state.step)
        } header: {
            if let note = state.note { Text(note).textCase(nil).accessibilityIdentifier("note") }
        } footer: { failure }
        Section {
            VStack(spacing: 12) {
                WideButton("Continue", isPending: state.pending == .form, isPrimary: true, action: verify).disabled(!canVerify).accessibilityIdentifier("verify")
                if let other = state.other { WideButton(other) { dispatch(.useOther) }.disabled(isBusy).accessibilityIdentifier("other") }
            }
            .bare()
        }
    }

    @ViewBuilder private var failure: some View {
        if let error = state.error { Text(error).font(.subheadline).foregroundStyle(Ink.danger).accessibilityIdentifier("error") }
    }

    private func signIn() { dispatch(.signIn(.init(email: email, password: typed.password))) }
    private func verify() { dispatch(.verify(.init(code: typed.code))) }
}
