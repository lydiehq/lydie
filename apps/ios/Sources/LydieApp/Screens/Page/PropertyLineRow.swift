import LydieContracts
import SwiftUI

// What a line of properties can say, on a page's head and in the sheet of all of them.
@MainActor
struct PropertyActions {
    let press: (String) -> Void
    let write: (String, String) -> Void
    let open: (String) -> Void

    init(head dispatch: Dispatch<PageHeadAction>) {
        press = { dispatch(.pressProperty(.init(property: $0))) }
        write = { dispatch(.writeProperty(.init(property: $0, text: $1))) }
        open = { dispatch(.openAddress(.init(property: $0))) }
    }
    init(sheet dispatch: Dispatch<PagePropertiesAction>) {
        press = { dispatch(.pressProperty(.init(property: $0))) }
        write = { dispatch(.writeProperty(.init(property: $0, text: $1))) }
        open = { dispatch(.openAddress(.init(property: $0))) }
    }
}

struct PropertyLineRow: View {
    let line: LydiePropertyLine
    let actions: PropertyActions
    @ScaledMetric(relativeTo: .subheadline) private var nameWidth = 128

    private var words: String { line.values.map(\.text).joined(separator: ", ") }

    var body: some View {
        HStack(spacing: 12) {
            HStack(spacing: 7) {
                Image(systemName: line.type.symbol).font(.subheadline).foregroundStyle(Ink.tertiary).frame(width: 20)
                Text(line.name).font(.subheadline).foregroundStyle(Ink.secondary).lineLimit(1)
            }
            .frame(width: min(nameWidth, 180), alignment: .leading)
            value.frame(maxWidth: .infinity, alignment: .leading)
            if line.link {
                Button { actions.open(line.id) } label: { Image(systemName: "arrow.up.right").font(.subheadline).foregroundStyle(Ink.secondary).frame(width: 44, height: 44) }
                    .accessibilityLabel("Open \(line.name)").accessibilityIdentifier("open:\(line.id)")
            }
        }
        .frame(minHeight: 44)
    }

    @ViewBuilder private var value: some View {
        switch line.edit {
        case .toggle:
            Button { actions.press(line.id) } label: { CheckMark(isOn: line.checked).frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).contentShape(.rect) }
                .buttonStyle(.plain).disabled(!line.enabled)
                .accessibilityLabel(line.name).accessibilityValue(line.checked ? "checked" : "not checked").accessibilityIdentifier("property:\(line.id)")
        case .run:
            Button { actions.press(line.id) } label: {
                HStack(spacing: 6) {
                    if line.busy { ProgressView().controlSize(.small) }
                    Text(line.button ?? line.name).font(.subheadline.weight(.medium))
                }
                .padding(.horizontal, 12).frame(minHeight: 32).background(Ink.pressed, in: .rect(cornerRadius: WebTheme.Radius.lg))
            }
            .buttonStyle(.plain).foregroundStyle(line.enabled ? Ink.text : Ink.tertiary).disabled(!line.enabled || line.busy)
            .accessibilityLabel(line.button ?? line.name).accessibilityValue(line.busy ? "running" : "").accessibilityIdentifier("property:\(line.id)")
        case .type: PropertyField(line: line, shown: words) { actions.write(line.id, $0) }
        case .open:
            Button { actions.press(line.id) } label: { shown.frame(maxWidth: .infinity, minHeight: 44, alignment: .leading) }
                .buttonStyle(PressStyle(radius: WebTheme.Radius.lg)).accessibilityElement(children: .ignore)
                .accessibilityLabel("\(line.name): \(words.isEmpty ? "Empty" : words)").accessibilityAddTraits(.isButton).accessibilityIdentifier("property:\(line.id)")
        case .none, .unknown:
            shown.accessibilityElement(children: .ignore).accessibilityLabel("\(line.name): \(words.isEmpty ? "Empty" : words)").accessibilityIdentifier("property:\(line.id)")
        }
    }

    @ViewBuilder private var shown: some View {
        if line.values.isEmpty { Text("Empty").font(.subheadline).foregroundStyle(Ink.tertiary) } else {
            Values(values: line.values, font: .subheadline, wraps: true, isStrong: true).padding(.vertical, 6)
        }
    }
}

// Text, numbers and addresses, edited where they stand. One line until then.
private struct PropertyField: View {
    let line: LydiePropertyLine
    let shown: String
    let onWrite: (String) -> Void
    @State private var draft: String?
    @FocusState private var isFocused: Bool
    @Environment(\.scenePhase) private var phase

    var body: some View {
        TextField("Empty", text: Binding(get: { draft ?? shown }, set: { if isFocused { draft = $0 } }), axis: line.type == .text && isFocused ? .vertical : .horizontal)
            .font(.subheadline).foregroundStyle(Ink.text).lineLimit(line.type == .text && isFocused ? 1...8 : 1...1).focused($isFocused)
            .keyboardType(keyboard).textInputAutocapitalization(line.type == .text ? .sentences : .never).autocorrectionDisabled(line.type != .text)
            .submitLabel(.done).onSubmit { isFocused = false }
            .frame(maxWidth: .infinity, minHeight: 44)
            .accessibilityLabel(line.name).accessibilityIdentifier("property:\(line.id)")
            // A number starts as it is stored, not as it is written.
            .onChange(of: isFocused) { if isFocused { draft = line.text } else { commit() } }
            .onChange(of: phase) { if phase != .active { commit() } }
            .onDisappear(perform: commit)
    }

    private func commit() {
        if let draft, draft != line.text { onWrite(draft) }
        draft = nil
    }
    // Not a number pad: "-", "%" and "1e3" are numbers too.
    private var keyboard: UIKeyboardType {
        switch line.type {
        case .number: .numbersAndPunctuation
        case .url: .URL
        case .email: .emailAddress
        case .phone: .phonePad
        default: .default
        }
    }
}

enum PageProperties: Contract {
    typealias State = PagePropertiesState
    typealias Action = PagePropertiesAction
    typealias Effect = PagePropertiesEffect
    static let name = "pageProperties"
}

// Every property of a page: those above its text are only the first of them.
struct PagePropertiesSheet: View {
    let id: String
    @Environment(Shell.self) private var shell

    var body: some View {
        ScreenView(PageProperties.self, open: .string(id)) { state, dispatch in
            ScrollView {
                VStack(spacing: 0) {
                    Message(text: state.message)
                    ForEach(state.properties) { PropertyLineRow(line: $0, actions: .init(sheet: dispatch)) }
                }
                .padding(.horizontal, 20).padding(.vertical, 12)
            }
        } perform: { effect, _ in
            switch effect {
            case .editProperty(let edit): shell.present(.editProperty(page: edit.page, property: edit.property))
            case .openAddress(let open): shell.open(address: open.address, failed: open.failed)
            case .toast(let toast): shell.say(toast.style, toast.message, detail: toast.detail, lasts: toast.durationMs, key: toast.key)
            case .unknown: break
            }
        }
        .navigationTitle("Properties").navigationBarTitleDisplayMode(.inline)
    }
}
