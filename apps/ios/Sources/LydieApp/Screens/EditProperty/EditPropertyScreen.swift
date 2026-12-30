import LydieContracts
import SwiftUI

enum EditProperty: Contract {
    typealias State = EditPropertyState
    typealias Action = EditPropertyAction
    typealias Effect = EditPropertyEffect
    static let name = "editProperty"
}

// One property of a page, in a sheet.
struct EditPropertyScreen: View {
    let open: JSONValue
    // Done here; the sheet it is in goes.
    let close: () -> Void
    @Environment(Shell.self) private var shell
    // Goes up with each value that was refused: a field shows again what is stored.
    @State private var refused = 0

    init(open: JSONValue, close: @escaping () -> Void) { (self.open, self.close) = (open, close) }
    init(page: String, property: String, close: @escaping () -> Void) {
        self.init(open: .object(["page": .string(page), "property": .string(property)]), close: close)
    }

    var body: some View {
        ScreenView(EditProperty.self, open: open) { state, dispatch in
            Group {
                if let editor = state.editor { switch editor {
                case .choices(let choices): ChoicesEditor(editor: choices, dispatch: dispatch)
                case .date(let date): DateEditor(editor: date, dispatch: dispatch)
                case .text(let text): TextValueEditor(name: state.title, editor: text, refused: refused, dispatch: dispatch)
                case .none(let none): ScrollView { Message(text: none.note) }
                case .unknown: ScrollView { Message(text: "Editing this needs a newer version of Lydie") }
                } } else if state.phase == .loading { Waiting { WaitingBar().padding(20) } } else { ScrollView { Message(text: state.message) } }
            }
            .background(Ink.surface)
            .navigationTitle(state.title).navigationBarTitleDisplayMode(.inline)
        } perform: { effect, _ in
            switch effect {
            case .close: close()
            case .toast(let toast):
                if toast.style == .error { refused += 1 }
                shell.say(toast.style, toast.message, detail: toast.detail, lasts: toast.durationMs, key: toast.key)
            case .unknown: break
            }
        }
    }
}

private struct ChoicesEditor: View {
    let editor: EditPropertyEditor.Choices
    let dispatch: Dispatch<EditPropertyAction>
    @State private var search = ""

    var body: some View {
        List {
            ForEach(editor.choices) { choice in
                if let heading = choice.heading { PickHeading(text: heading) }
                PickRow(id: "choice:\(choice.id)", label: choice.label, color: choice.color, isSelected: choice.selected) { dispatch(.pickChoice(.init(choice: choice.id))) }
            }
            if let create = editor.create { PickRow(id: "create", label: create, symbol: "plus") { dispatch(.createChoice) } }
            if let note = editor.note { Message(text: note).listed() }
            if let other = editor.other { PickRow(id: "other", label: other, symbol: "ellipsis") { dispatch(.toggleOther) } }
        }
        .plainList()
        // Said by the field: an `onChange` misses the last letter when a State comes in with it.
        .searchable(
            text: Binding(
                get: { search },
                set: { text in
                    guard text != search else { return }
                    search = text
                    dispatch(.search(.init(text: text)))
                }), placement: .navigationBarDrawer(displayMode: .always), prompt: Text(editor.placeholder)
        )
        .autocorrectionDisabled()
    }
}

private struct DateEditor: View {
    let editor: EditPropertyEditor.Date
    let dispatch: Dispatch<EditPropertyAction>

    var body: some View {
        List {
            if let end = editor.end {
                Picker("Which day", selection: Binding(get: { end }, set: { dispatch(.pickEnd(.init(end: $0))) })) {
                    Text("Start").tag(EditPropertyEnd.start)
                    Text("End").tag(EditPropertyEnd.end)
                }
                .pickerStyle(.segmented).accessibilityIdentifier("end").controlRow()
            }
            DaysPicker(from: editor.from, to: editor.to, today: editor.today) { dispatch(.pickDay(.init(day: $0))) }.listed()
            ForEach(editor.times, id: \.end) { TimeRow(time: $0, dispatch: dispatch) }
            if let note = editor.note {
                Text(note).font(.subheadline).foregroundStyle(Ink.danger).padding(.horizontal, Row.pad).listed().accessibilityIdentifier("note")
            }
            if let ranged = editor.ranged {
                Toggle("End date", isOn: Binding(get: { ranged }, set: { dispatch(.setRanged(.init(on: $0))) })).tint(LydieColor.green.mark).accessibilityIdentifier("ranged").controlRow()
            }
            PickRow(id: "today", label: "Today", symbol: "calendar") { dispatch(.pickToday) }
            if editor.canClear { PickRow(id: "clear", label: "Clear", symbol: "xmark.circle") { dispatch(.clear) } }
        }
        .plainList()
    }
}

private struct TimeRow: View {
    let time: EditPropertyTime
    let dispatch: Dispatch<EditPropertyAction>
    // The wheel says every minute it passes: it is written once it rests.
    @State private var turned: Date?
    private static let format = Date.VerbatimFormatStyle(
        format: "\(hour: .twoDigits(clock: .twentyFourHour, hourCycle: .zeroBased)):\(minute: .twoDigits)", timeZone: .gmt, calendar: .init(identifier: .gregorian))

    // "14:30" on any day.
    private var date: Date? {
        let parts = time.text.split(separator: ":").compactMap { Double($0) }
        return parts.count == 2 ? Date(timeIntervalSince1970: parts[0] * 3_600 + parts[1] * 60) : nil
    }

    private func write() {
        guard let turned else { return }
        self.turned = nil
        if turned != date { dispatch(.typeTime(.init(end: time.end, text: turned.formatted(Self.format)))) }
    }

    var body: some View {
        if time.enabled, let date {
            DatePicker(
                time.label, selection: Binding(get: { turned ?? date }, set: { turned = $0 }),
                displayedComponents: .hourAndMinute
            )
            .task(id: turned) {
                guard turned != nil, (try? await Task.sleep(for: .milliseconds(500))) != nil else { return }
                write()
            }
            .onDisappear(perform: write)
            .environment(\.timeZone, .gmt).accessibilityIdentifier("time:\(time.end.rawValue)").controlRow()
        } else {
            LabeledContent(time.label) { Text("–") }.foregroundStyle(Ink.secondary).accessibilityElement(children: .combine).accessibilityIdentifier("time:\(time.end.rawValue)").controlRow()
        }
    }
}

// What is typed is written as the field is left, which closing the sheet and the app does too.
private struct TextValueEditor: View {
    let name: String
    let editor: EditPropertyEditor.Text
    let refused: Int
    let dispatch: Dispatch<EditPropertyAction>
    @State private var text = ""
    @State private var isTyped = false
    @FocusState private var isFocused: Bool
    @Environment(\.scenePhase) private var phase

    private var isLong: Bool { editor.type == .text }

    var body: some View {
        ScrollView {
            TextField(
                name, text: Binding(get: { text }, set: { if $0 != text { (text, isTyped) = ($0, true) } }), prompt: Text("Empty"), axis: isLong ? .vertical : .horizontal
            )
            .focused($isFocused)
            .font(.body).foregroundStyle(Ink.text).prose()
            .keyboardType(keyboard)
            .textInputAutocapitalization(isLong ? .sentences : .never).autocorrectionDisabled(!isLong)
            .submitLabel(isLong ? .return : .done)
            .padding(12).background(Ink.pressed, in: .rect(cornerRadius: Row.radius)).padding(16)
            .accessibilityLabel(name).accessibilityIdentifier("field").stillText()
        }
        .scrollDismissesKeyboard(.interactively)
        // A text of several lines has no key that ends it, nor has the phone's pad.
        .toolbar { if isFocused, isLong || editor.type == .phone { ToolbarItem(placement: .confirmationAction) { Button("Done") { isFocused = false } } } }
        .onAppear {
            text = editor.text
            isFocused = true
        }
        .onChange(of: editor.text) { _, stored in if !isTyped { text = stored } }
        .onChange(of: refused) { if !isTyped { text = editor.text } }
        .onChange(of: isFocused) { if !isFocused { write() } }
        .onChange(of: phase) { if phase != .active { write() } }
        .onDisappear(perform: write)
    }

    private func write() {
        guard isTyped else { return }
        isTyped = false
        dispatch(.writeText(.init(text: text)))
    }
    // Not a number pad: "-", "%" and "1e3" are numbers too.
    private var keyboard: UIKeyboardType {
        switch editor.type {
        case .number: .numbersAndPunctuation
        case .url: .URL
        case .email: .emailAddress
        case .phone: .phonePad
        default: .default
        }
    }
}

struct EditPropertySheet: View {
    let page: String
    let property: String
    @Environment(Shell.self) private var shell

    var body: some View { EditPropertyScreen(page: page, property: property) { shell.dismissSheet() } }
}
