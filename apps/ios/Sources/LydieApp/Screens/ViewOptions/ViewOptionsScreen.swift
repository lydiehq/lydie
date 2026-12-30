import LydieContracts
import SwiftUI

enum ViewOptions: Contract {
    typealias State = ViewOptionsState
    typealias Action = ViewOptionsAction
    typealias Effect = ViewOptionsEffect
    static let name = "viewOptions"
}

// What a view shows and in which order, for the person looking at it.
struct ViewOptionsScreen: View {
    let open: JSONValue
    @Environment(Shell.self) private var shell

    init(open: JSONValue) { self.open = open }
    init(collection: String, view: String, property: String?) {
        var fields: [String: JSONValue] = ["collection": .string(collection), "view": .string(view)]
        fields["property"] = property.map(JSONValue.string)
        self.init(open: .object(fields))
    }

    var body: some View {
        ScreenView(ViewOptions.self, open: open) { state, dispatch in
            Levels(state: state, dispatch: dispatch)
        } perform: { effect, _ in
            switch effect {
            case .toast(let toast): shell.say(toast.style, toast.message, detail: toast.detail, lasts: toast.durationMs, key: toast.key)
            case .unknown: break
            }
        }
    }
}

// State has one page. The first stays below while another is over it, so that the system slides it in and
// back; each level keeps what it last showed while it leaves.
private struct Levels: View {
    let state: ViewOptionsState
    let dispatch: Dispatch<ViewOptionsAction>
    @State private var first: ViewOptionsState?
    @State private var second: ViewOptionsState?
    @State private var isPushed = false

    var body: some View {
        OptionsPage(state: state.canGoBack ? first ?? state : state, dispatch: dispatch)
            // The system pops it, by its button or a swipe: said there and then.
            .navigationDestination(
                isPresented: Binding(
                    get: { isPushed },
                    set: { next in
                        guard next != isPushed else { return }
                        isPushed = next
                        if !next { dispatch(.goBack) }
                    })
            ) { OptionsPage(state: state.canGoBack ? state : second ?? state, dispatch: dispatch) }
            .onChange(of: state, initial: true) {
                if state.canGoBack { second = state } else { first = state }
                if isPushed != state.canGoBack { isPushed = state.canGoBack }
            }
    }
}

private struct OptionsPage: View {
    let state: ViewOptionsState
    let dispatch: Dispatch<ViewOptionsAction>

    var body: some View {
        List {
            switch state.page {
            case .all(let all): AllOptions(page: all, edited: state.edited, dispatch: dispatch)
            case .properties(let page):
                ForEach(page.properties) { property in
                    PickRow(id: "property:\(property.id)", label: property.name, symbol: property.type.symbol) { dispatch(.pickProperty(.init(property: property.id))) }
                }
            case .columns(let page):
                ArrangedRows(entries: page.columns) { dispatch(.showColumn(.init(property: $0, shown: $1))) } onStep: { dispatch(.stepColumn(.init(property: $0, by: $1))) } onPlace: {
                    dispatch(.placeColumn(.init(property: $0, before: $1)))
                }
            case .grouping(let page): GroupingOptions(page: page, dispatch: dispatch)
            case .property(let page): PropertyOptions(page: page, dispatch: dispatch)
            case .condition(let page): ConditionOptions(name: state.title, page: page, dispatch: dispatch)
            case .unknown: Message(text: "This needs a newer version of Lydie").listed()
            case nil: Message(text: state.message).listed()
            }
        }
        .plainList()
        // The handles to drag by; nothing else of the list changes with it.
        .environment(\.editMode, .constant(isArranged ? .active : .inactive))
        .animation(.snappy(duration: 0.25), value: state.page)
        .navigationTitle(state.title).navigationBarTitleDisplayMode(.inline)
    }

    private var isArranged: Bool {
        switch state.page {
        case .columns, .grouping: true
        default: false
        }
    }
}

private struct AllOptions: View {
    let page: ViewOptionsPage.All
    let edited: ViewOptionsEdited?
    let dispatch: Dispatch<ViewOptionsAction>

    var body: some View {
        PickHeading(text: "Filter")
        ForEach(page.filters, id: \.index) { filter in
            Entry(id: "filter:\(filter.index)", label: filter.label, isEnabled: filter.editable) { dispatch(.openFilter(.init(index: filter.index))) } onRemove: {
                dispatch(.removeFilter(.init(index: filter.index)))
            }
        }
        if page.canAddFilter { PickRow(id: "addFilter", label: "Add a filter", symbol: "plus") { dispatch(.addFilter) } }
        if let note = page.filterNote { Text(note).font(.subheadline).foregroundStyle(Ink.secondary).padding(.horizontal, Row.pad).listed().accessibilityIdentifier("filterNote") }
        PickHeading(text: "Sort")
        ForEach(page.sorts, id: \.property) { sort in
            Entry(id: "sort:\(sort.property)", label: sort.label, symbol: sort.direction == .asc ? "arrow.up" : "arrow.down") { dispatch(.turnSort(.init(property: sort.property))) } onRemove: {
                dispatch(.removeSort(.init(property: sort.property)))
            }
        }
        PickRow(id: "addSort", label: "Add a sort", symbol: "plus") { dispatch(.addSort) }
        if page.properties != nil || page.grouping != nil { PickHeading(text: "Show") }
        if let properties = page.properties { PickRow(id: "columns", label: properties, symbol: "eye") { dispatch(.openColumns) } }
        if let grouping = page.grouping { PickRow(id: "grouping", label: grouping, symbol: "square.stack.3d.up") { dispatch(.openGrouping) } }
        if let edited {
            PickHeading(text: "Only you see these changes")
            if edited.canSave {
                PickRow(id: "save", label: "Save for everyone", symbol: "person.2") { dispatch(.saveView) }.disabled(edited.saving)
                    .overlay(alignment: .trailing) { if edited.saving { ProgressView().padding(.trailing, Row.pad).accessibilityLabel("Saving") } }
            }
            PickRow(id: "reset", label: "Reset", symbol: "arrow.uturn.backward") { dispatch(.resetView) }
        }
    }
}

// A filter or a sort: pressed to change it, and taken out with its button or a swipe.
private struct Entry: View {
    let id: String
    let label: String
    var symbol: String?
    var isEnabled = true
    let onPress: () -> Void
    let onRemove: () -> Void

    var body: some View {
        HStack(spacing: 0) {
            Button(action: onPress) {
                HStack(spacing: Row.gap) {
                    if let symbol { RowSymbol(name: symbol) }
                    Text(label).font(.body).foregroundStyle(Ink.text).multilineTextAlignment(.leading).padding(.vertical, 8)
                }
            }
            .buttonStyle(RowStyle()).disabled(!isEnabled).accessibilityLabel(label).accessibilityIdentifier(id)
            Button(action: onRemove) {
                Image(systemName: "xmark").font(.footnote.weight(.semibold)).foregroundStyle(Ink.secondary).frame(width: 48).frame(minHeight: Row.height).contentShape(.rect)
            }
            .buttonStyle(.plain).accessibilityLabel("Remove \(label)").accessibilityIdentifier("remove:\(id)")
        }
        .listed()
        .swipeActions { Button("Remove", systemImage: "trash", action: onRemove).tint(Ink.swipeTrash) }
    }
}

private struct PropertyOptions: View {
    let page: ViewOptionsPage.Property
    let dispatch: Dispatch<ViewOptionsAction>

    var body: some View {
        if page.canSort {
            PickRow(id: "sort:asc", label: "Sort ascending", symbol: "arrow.up", isSelected: page.sorted == .asc) { dispatch(.sortProperty(.init(direction: .asc))) }
            PickRow(id: "sort:desc", label: "Sort descending", symbol: "arrow.down", isSelected: page.sorted == .desc) { dispatch(.sortProperty(.init(direction: .desc))) }
        }
        if let filter = page.filter { PickRow(id: "filter", label: filter, symbol: "line.3.horizontal.decrease") { dispatch(.filterProperty) } }
    }
}

private struct GroupingOptions: View {
    let page: ViewOptionsPage.Grouping
    let dispatch: Dispatch<ViewOptionsAction>

    var body: some View {
        PickHeading(text: page.heading)
        if let nothing = page.nothing { PickRow(id: "by:", label: nothing.label, isSelected: nothing.selected) { dispatch(.groupBy(.init())) } }
        ForEach(page.properties) { property in
            PickRow(id: "by:\(property.id)", label: property.name, symbol: property.type.symbol, isSelected: property.selected) { dispatch(.groupBy(.init(property: property.id))) }
        }
        if !page.buckets.isEmpty {
            PickHeading(text: "A group for each")
            Picker("A group for each", selection: Binding(get: { page.buckets.first(where: \.selected)?.id }, set: { if let bucket = $0 { dispatch(.pickBucket(.init(bucket: bucket))) } })) {
                ForEach(page.buckets, id: \.id) { Text($0.label).tag(Optional($0.id)) }
            }
            .pickerStyle(.segmented).controlRow()
        }
        if !page.directions.isEmpty {
            PickHeading(text: "Order")
            // None of them once the groups were put in an order by hand.
            Picker("Order", selection: Binding(get: { page.directions.first(where: \.selected)?.id }, set: { if let direction = $0 { dispatch(.pickDirection(.init(direction: direction))) } })) {
                ForEach(page.directions, id: \.id) { Text($0.label).tag(Optional($0.id)) }
            }
            .pickerStyle(.segmented).controlRow()
        }
        if let hides = page.hidesEmpty {
            Toggle("Hide empty groups", isOn: Binding(get: { hides }, set: { _ in dispatch(.toggleEmpty) })).tint(LydieColor.green.mark).accessibilityIdentifier("hidesEmpty").controlRow()
        }
        if !page.groups.isEmpty {
            PickHeading(text: page.groupsHeading)
            ArrangedRows(entries: page.groups) { dispatch(.showGroup(.init(group: $0, shown: $1))) } onStep: { dispatch(.stepGroup(.init(group: $0, by: $1))) } onPlace: {
                dispatch(.placeGroup(.init(group: $0, before: $1)))
            }
        }
    }
}

// What shows of a view and in which order: its properties, or its groups.
private struct ArrangedRows: View {
    let entries: [ViewOptionsArranged]
    let onShow: (String, Bool) -> Void
    let onStep: (String, LydieStep) -> Void
    let onPlace: (_ id: String, _ before: String?) -> Void
    // As the finger left them, until State has it: they would jump back in between.
    @State private var dropped: [ViewOptionsArranged]?

    var body: some View {
        ForEach(dropped ?? entries) { entry in
            Toggle(isOn: Binding(get: { entry.shown }, set: { onShow(entry.id, $0) })) {
                HStack(spacing: Row.gap) {
                    if let type = entry.type { RowSymbol(name: type.symbol) }
                    Text(entry.label).foregroundStyle(entry.shown ? Ink.text : Ink.secondary)
                }
            }
            .tint(LydieColor.green.mark).disabled(!entry.canToggle)
            .accessibilityLabel(entry.label).accessibilityIdentifier("arranged:\(entry.id)")
            .accessibilityActions {
                if entry.canMoveUp { Button("Move up") { onStep(entry.id, .up) } }
                if entry.canMoveDown { Button("Move down") { onStep(entry.id, .down) } }
            }
            .controlRow()
            .moveDisabled(!entry.canMoveUp && !entry.canMoveDown)
        }
        .onMove { from, to in
            guard let at = from.first, to != at, to != at + 1 else { return }
            onPlace(entries[at].id, entries.indices.contains(to) ? entries[to].id : nil)
            var next = entries
            next.move(fromOffsets: from, toOffset: to)
            dropped = next
            Task {
                try? await Task.sleep(for: .milliseconds(400))
                dropped = nil
            }
        }
        .onChange(of: entries) { dropped = nil }
    }
}

private struct ConditionOptions: View {
    let name: String
    let page: ViewOptionsPage.Condition
    let dispatch: Dispatch<ViewOptionsAction>

    var body: some View {
        if page.operators.count > 1 {
            Picker(name, selection: Binding(get: { page.operators.first(where: \.selected)?.id ?? "" }, set: { dispatch(.pickOperator(.init(operator: $0))) })) {
                ForEach(page.operators) { Text($0.label).tag($0.id) }
            }
            .pickerStyle(.menu).accessibilityIdentifier("operator").controlRow()
        }
        switch page.value {
        case .none, .unknown: EmptyView()
        case .choices(let value):
            ForEach(value.choices) { choice in
                PickRow(id: "choice:\(choice.id)", label: choice.label, color: choice.color, isSelected: choice.selected) { dispatch(.pickValue(.init(value: choice.id))) }
            }
            if let day = value.day { DaysPicker(from: day.selected, to: nil, today: day.today) { dispatch(.pickDay(.init(day: $0))) }.listed() }
        case .text(let value): ConditionField(value: value, dispatch: dispatch).id(page.key)
        }
        if page.canRemove { PickRow(id: "removeCondition", label: "Remove this filter", symbol: "trash", isDestructive: true) { dispatch(.removeCondition) } }
    }
}

private struct ConditionField: View {
    let value: ViewOptionsValue.Text
    let dispatch: Dispatch<ViewOptionsAction>
    @State private var text: String
    @FocusState private var isFocused: Bool

    init(value: ViewOptionsValue.Text, dispatch: Dispatch<ViewOptionsAction>) {
        (self.value, self.dispatch) = (value, dispatch)
        _text = State(initialValue: value.text)
    }

    var body: some View {
        TextField(
            value.label,
            text: Binding(
                get: { text },
                set: { next in
                    guard next != text else { return }
                    text = next
                    dispatch(.typeValue(.init(text: next)))
                }), prompt: Text(value.placeholder)
        )
        .focused($isFocused)
        .keyboardType(value.number ? .numbersAndPunctuation : .default).textInputAutocapitalization(.never).autocorrectionDisabled().submitLabel(.done)
        .padding(.horizontal, 12).frame(minHeight: Row.height).background(Ink.pressed, in: .rect(cornerRadius: Row.radius))
        .accessibilityLabel(value.label).accessibilityIdentifier("field").controlRow()
        .onAppear { if text.isEmpty { isFocused = true } }
    }
}
