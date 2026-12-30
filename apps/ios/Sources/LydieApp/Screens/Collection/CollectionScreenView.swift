import LydieContracts
import SwiftUI

enum Collection: Contract {
    typealias State = CollectionState
    typealias Action = CollectionAction
    typealias Effect = CollectionEffect
    static let name = "collection"
}

// The pages of a collection, under the head of the page it is.
struct CollectionScreen: View {
    let id: String
    // Of the page it is.
    var head: AnyView?
    @Environment(Shell.self) private var shell
    @State private var search = ""
    // Where the core asked the calendar to scroll.
    @State private var goal: Int?

    var body: some View {
        ScreenView(Collection.self, open: .string(id)) { state, dispatch in
            content(state, dispatch)
                .background(Ink.surface)
                // Said by the field: an `onChange` misses the last letter when a State comes in with it.
                .searchable(
                    text: Binding(
                        get: { search },
                        set: { text in
                            guard text != search else { return }
                            search = text
                            dispatch(.search(.init(text: text)))
                        }))
                .toolbar { if state.canAdd { ToolbarItem(placement: .primaryAction) { newButton(state, dispatch) } } }
        } perform: { effect, _ in
            switch effect {
            case .openPage(let open): shell.open(page: open.page, isNew: open.isNew)
            case .preparePage: break
            case .editValue(let edit): shell.present(.editProperty(page: edit.page, property: edit.property))
            case .showViews: shell.present(.collectionViews(id: id))
            case .showOptions(let options): shell.present(.viewOptions(collection: id, view: options.view, property: options.property))
            case .chooseColumn(let choose): shell.present(.moveCard(collection: id, view: choose.view, card: choose.card, from: choose.from))
            case .scrollToPeriod(let scroll): goal = scroll.period
            case .haptic(let haptic): shell.feel(haptic.style)
            case .toast(let toast): shell.say(toast.style, toast.message, detail: toast.detail, lasts: toast.durationMs, key: toast.key)
            case .unknown: break
            }
        }
    }

    @ViewBuilder private func content(_ state: CollectionState, _ dispatch: Dispatch<CollectionAction>) -> some View {
        switch state.phase {
        case .loading: VStack(spacing: 0) { head; Waiting { WaitingRow(hasValues: false).frame(height: 60) } }.frame(maxHeight: .infinity, alignment: .top)
        case .ready: view(state, dispatch).id(state.view).environment(\.rowMenus, state.menus)
        case .gone, .failed, .unknown: ScrollView { Message(text: state.message ?? "This collection is no longer here") }
        }
    }

    @ViewBuilder private func view(_ state: CollectionState, _ dispatch: Dispatch<CollectionAction>) -> some View {
        let head = VStack(spacing: 0) {
            self.head
            ViewBar(state: state, dispatch: dispatch)
        }
        switch state.body {
        case .list(let list): CollectionList(list: list, canEdit: state.canAdd, dispatch: dispatch) { head }
        case .table(let table): CollectionTable(table: table, dispatch: dispatch) { head }
        case .board(let board): CollectionBoard(board: board, dispatch: dispatch) { head }
        case .calendar(let calendar): CollectionCalendar(calendar: calendar, canEdit: state.canAdd, goal: $goal, dispatch: dispatch) { head }
        case .chart(let chart): CollectionChartView(held: chart) { head }
        case .none: ScrollView { head }
        case .unknown: ScrollView { Message(text: "This view needs a newer version of Lydie") }
        }
    }

    // A tap makes a page as the collection does; held, it offers the templates.
    @ViewBuilder private func newButton(_ state: CollectionState, _ dispatch: Dispatch<CollectionAction>) -> some View {
        if !state.templates.isEmpty {
            Menu {
                ForEach(state.templates) { template in
                    Button { dispatch(.newPage(.init(template: template.id))) } label: {
                        if template.isDefault { Label(template.name, systemImage: "checkmark") } else { Text(template.name) }
                    }
                }
            } label: { Image(systemName: "plus") } primaryAction: { dispatch(.newPage(.init())) }
            .accessibilityLabel("New page in this collection")
        } else {
            Button("New page in this collection", systemImage: "plus") { dispatch(.newPage(.init())) }
        }
    }
}

// Which view is open, and what narrows and orders it.
private struct ViewBar: View {
    let state: CollectionState
    let dispatch: Dispatch<CollectionAction>

    var body: some View {
        if let view = state.views.first(where: { $0.id == state.view }) {
            VStack(alignment: .leading, spacing: 0) {
                HStack {
                    Button { dispatch(.showViews) } label: {
                        HStack(spacing: 7) {
                            Image(systemName: view.type.symbol).foregroundStyle(Ink.secondary)
                            Text(view.name).font(.subheadline.weight(.semibold)).foregroundStyle(Ink.text).lineLimit(1)
                            if state.views.count > 1 { Image(systemName: "chevron.down").font(.caption2.weight(.semibold)).foregroundStyle(Ink.secondary) }
                        }
                        .padding(.horizontal, 13).frame(minHeight: 36).background(Ink.pressed, in: .capsule)
                    }
                    .disabled(state.views.count < 2)
                    .accessibilityLabel("View: \(view.name)").accessibilityIdentifier("view")
                    Spacer()
                    Button { dispatch(.showOptions(.init())) } label: {
                        HStack(spacing: 4) {
                            Image(systemName: "slider.horizontal.3").font(.title3)
                            if !state.narrowing.isEmpty { Text("\(state.narrowing.count)").font(.subheadline.weight(.semibold)).monospacedDigit() }
                        }
                        .foregroundStyle(state.narrowing.isEmpty ? Ink.secondary : LydieColor.blue.mark).frame(minWidth: 44, minHeight: 44)
                    }
                    .accessibilityLabel("View options").accessibilityValue(state.narrowing.joined(separator: ", ")).accessibilityIdentifier("options")
                }
                if state.edited {
                    HStack(spacing: 20) {
                        Text("Only you see it this way").foregroundStyle(Ink.secondary)
                        Spacer()
                        if state.canSave { Button("Save for everyone") { dispatch(.saveView) } }
                        Button("Reset") { dispatch(.resetView) }.accessibilityLabel("Reset the view")
                    }
                    .font(.footnote.weight(.semibold)).foregroundStyle(Ink.text).frame(minHeight: 44)
                }
            }
            .padding(.leading, 16).padding(.trailing, 12).padding(.bottom, 8)
        }
    }
}
