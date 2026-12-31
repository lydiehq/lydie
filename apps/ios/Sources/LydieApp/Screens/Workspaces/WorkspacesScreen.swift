import LydieContracts
import SwiftUI

enum Workspaces: Contract {
    typealias State = WorkspacesState
    typealias Action = WorkspacesAction
    typealias Effect = WorkspacesEffect
    static let name = "workspaces"
}

// Which notes the app shows, the ones on this phone or a workspace of the account, and the account itself.
struct WorkspacesScreen: View {
    @Environment(Shell.self) private var shell
    @State private var shared: SharedText?

    var body: some View {
        ScreenView(Workspaces.self) { state, dispatch in
            WorkspacesList(state: state, dispatch: dispatch)
        } perform: { effect, dispatch in
            switch effect {
            case .goHome: shell.goHome()
            case .signIn: shell.present(.signIn)
            case .openCaptures: shell.present(.captures)
            case .openStore: shell.openStore()
            case .openLink(let link): shell.open(address: link.url, failed: link.failed)
            case .share(let share): shared = SharedText(text: share.text)
            case .confirm(let ask):
                shell.ask(ask.message, detail: ask.detail, confirm: ask.confirm, isDestructive: ask.destructive) {
                    dispatch(.answer(.init(ask: ask.ask, yes: $0)))
                }
            case .toast(let toast): shell.say(toast.style, toast.message, detail: toast.detail, lasts: toast.durationMs, key: toast.key)
            case .unknown: break
            }
        }
        .navigationTitle("Workspaces").navigationBarTitleDisplayMode(.inline)
        .sheet(item: $shared) { ShareSheet(text: $0.text).presentationDetents([.medium, .large]).ignoresSafeArea() }
    }
}

extension Shell {
    func goHome() {
        sheets = []
        path = []
    }
}

private struct WorkspacesList: View {
    let state: WorkspacesState
    let dispatch: Dispatch<WorkspacesAction>

    var body: some View {
        List {
            Group {
                Section { ForEach(state.workspaces.filter { $0.id == nil }, id: \.id) { row($0) } }
                if let heading = state.heading {
                    Section {
                        ForEach(state.workspaces.filter { $0.id != nil }, id: \.id) { row($0) }
                        if state.loading { ProgressView().frame(maxWidth: .infinity).accessibilityLabel("Loading").accessibilityIdentifier("loading") }
                        if let message = state.message { note(message, "message") }
                        if let retry = state.retry { Button(retry) { dispatch(.retry) }.accessibilityIdentifier("retry") }
                    } header: { Text(heading).textCase(nil).accessibilityIdentifier("heading") }
                }
                if let update = state.update { UpdateNeeded(update: update) { dispatch(.update) } }
                if state.sync != nil || state.refused != nil {
                    Section {
                        if let sync = state.sync { note(sync, "sync") }
                        if let refused = state.refused {
                            ForEach(Array(refused.reasons.enumerated()), id: \.offset) { note($1, "refused:\($0)") }
                            Button(refused.button) { dispatch(.dismissRefused) }.accessibilityIdentifier("dismiss")
                        }
                    }
                }
                ForEach(state.kept) { kept in
                    Section {
                        note(kept.text, "kept:\(kept.id)")
                        Button("Copy or share the text") { dispatch(.shareText(.init(text: kept.id))) }.accessibilityIdentifier("share:\(kept.id)")
                        Button("Delete the text", role: .destructive) { dispatch(.deleteText(.init(text: kept.id))) }.accessibilityIdentifier("delete:\(kept.id)")
                    }
                }
                account
                if !state.diagnostics.isEmpty {
                    Section {
                        NavigationLink("Diagnostics") { Diagnostics(lines: state.diagnostics) }.accessibilityIdentifier("diagnostics")
                    }
                }
                Section {
                    if let waiting = state.waiting { Button(waiting) { dispatch(.openCaptures) }.accessibilityIdentifier("captures") }
                } footer: { Text(state.sharing).foregroundStyle(Ink.secondary).accessibilityIdentifier("sharing") }
                if let delete = state.deleteAccount {
                    Section { Button(delete, role: .destructive) { dispatch(.deleteAccount) }.accessibilityHint("Opens your browser").accessibilityIdentifier("deleteAccount") }
                }
            }
            .listRowBackground(Ink.pressed)
        }
        .listStyle(.insetGrouped).scrollContentBackground(.hidden).background(Ink.surface)
        .animation(.snappy(duration: 0.25), value: state)
    }

    @ViewBuilder private var account: some View {
        Section {
            if let account = state.account { note(account, "account") }
            if let signIn = state.signIn { Button(signIn) { dispatch(.signIn) }.font(.body.weight(.semibold)).accessibilityIdentifier("signIn") }
            if state.canSignOut {
                Button { dispatch(.signOut) } label: {
                    HStack {
                        Text("Sign out")
                        Spacer()
                        if state.signingOut { ProgressView() }
                    }
                }
                .disabled(state.signingOut).accessibilityLabel("Sign out").accessibilityIdentifier("signOut")
            }
        }
    }

    private func note(_ text: String, _ id: String) -> some View {
        Text(text).font(.subheadline).foregroundStyle(Ink.secondary).accessibilityIdentifier(id)
    }

    private func row(_ entry: WorkspacesEntry) -> some View {
        Button { dispatch(.pickWorkspace(.init(workspace: entry.id))) } label: {
            HStack(spacing: 12) {
                WorkspaceTile(name: entry.id == nil ? nil : entry.name)
                VStack(alignment: .leading, spacing: 2) {
                    Text(entry.name).foregroundStyle(Ink.text)
                    if let detail = entry.detail { Text(detail).font(.subheadline).foregroundStyle(Ink.secondary) }
                }
                Spacer(minLength: 0)
                if entry.selected { Image(systemName: "checkmark").font(.body.weight(.semibold)).foregroundStyle(Ink.text) }
            }
            .contentShape(.rect)
        }
        .accessibilityLabel([entry.name, entry.detail].compactMap { $0 }.joined(separator: ", "))
        .accessibilityAddTraits(entry.selected ? .isSelected : []).accessibilityIdentifier("workspace:\(entry.id ?? "phone")")
    }
}

// Nil: this phone.
private struct WorkspaceTile: View {
    let name: String?
    @ScaledMetric(relativeTo: .body) private var scaled = 32
    private var side: CGFloat { min(scaled, 48) }

    var body: some View {
        RoundedRectangle(cornerRadius: WebTheme.Radius.lg, style: .continuous).fill(Ink.pressed).frame(width: side, height: side)
            .overlay {
                Group {
                    if let name { Text(name.trimmingCharacters(in: .whitespaces).prefix(1).uppercased()) } else { Image(systemName: "iphone") }
                }
                .font(.system(size: side * 0.47, weight: .semibold)).foregroundStyle(Ink.secondary)
            }
            .accessibilityHidden(true)
    }
}

private struct SharedText: Identifiable {
    let id = UUID()
    let text: String
}

private struct ShareSheet: UIViewControllerRepresentable {
    let text: String
    func makeUIViewController(context _: Context) -> UIActivityViewController { UIActivityViewController(activityItems: [text], applicationActivities: nil) }
    func updateUIViewController(_: UIActivityViewController, context _: Context) {}
}

// What a person can send to someone who helps when sync does not work.
private struct Diagnostics: View {
    let lines: [String]
    @Environment(Shell.self) private var shell

    private var all: String {
        let info = Bundle.main.infoDictionary ?? [:]
        let app = "Lydie \(info["CFBundleShortVersionString"] ?? "") (\(info["CFBundleVersion"] ?? "")), iOS \(UIDevice.current.systemVersion)"
        return ([app] + lines).joined(separator: "\n")
    }

    var body: some View {
        List {
            Section {
                ForEach(Array(lines.enumerated()), id: \.offset) { at, line in
                    Text(line).font(.footnote.monospaced()).foregroundStyle(Ink.text).accessibilityIdentifier("diagnostic:\(at)")
                }
            } footer: { Text("What went wrong with sync, the newest first. It says nothing of what your pages contain.").foregroundStyle(Ink.secondary) }
                .listRowBackground(Ink.pressed)
        }
        .listStyle(.insetGrouped).scrollContentBackground(.hidden).background(Ink.surface)
        .navigationTitle("Diagnostics").navigationBarTitleDisplayMode(.inline)
        .toolbar { ToolbarItem(placement: .primaryAction) { Button("Copy") { shell.copy(all, copied: "Copied") }.accessibilityIdentifier("copy diagnostics") } }
    }
}
