import LydieContracts
import SwiftUI

enum MovePage: Contract {
    typealias State = MovePageState
    typealias Action = MovePageAction
    typealias Effect = MovePageEffect
    static let name = "movePage"
}

// Picking where a page goes: the tree, or the pages found by name.
struct MovePageScreen: View {
    let id: String
    // Done here; the sheet it is in goes.
    let close: () -> Void
    @Environment(Shell.self) private var shell
    @State private var search = ""

    var body: some View {
        ScreenView(MovePage.self, open: .string(id)) { state, dispatch in
            list(state, dispatch)
                .navigationTitle("Move to").navigationBarTitleDisplayMode(.inline)
                // Said by the field: an `onChange` misses the last letter when a State comes in with it.
                .searchable(
                    text: Binding(
                        get: { search },
                        set: { text in
                            guard text != search else { return }
                            search = text
                            dispatch(.search(.init(text: text)))
                        }), placement: .navigationBarDrawer(displayMode: .always), prompt: "Search pages"
                )
                .autocorrectionDisabled()
                .toolbar { if state.moving { ToolbarItem(placement: .topBarTrailing) { ProgressView().accessibilityLabel("Moving") } } }
        } perform: { effect, dispatch in
            switch effect {
            case .close: close()
            case .confirm(let ask):
                shell.ask(ask.message, detail: ask.detail, confirm: ask.confirm, isDestructive: ask.destructive) {
                    dispatch(.answer(.init(ask: ask.ask, yes: $0)))
                }
            case .toast(let toast): shell.say(toast.style, toast.message, detail: toast.detail, button: toast.undo?.label, lasts: toast.durationMs, key: toast.key) { if let undo = toast.undo { dispatch(.undoStep(.init(step: undo.step))) } }
            case .unknown: break
            }
        }
    }

    private func list(_ state: MovePageState, _ dispatch: Dispatch<MovePageAction>) -> some View {
        List {
            ForEach(state.sections) { section in
                if let title = section.title {
                    SectionHeading(id: section.id, title: title, isCollapsed: section.collapsed) { dispatch(.toggleSection(.init(section: section.id))) }.listed()
                }
                if let top = section.top {
                    Button { dispatch(.pickTop(.init(section: section.id))) } label: {
                        HStack {
                            Text(top.label).font(.body).foregroundStyle(Ink.text)
                            Spacer()
                            if top.selected { Image(systemName: "checkmark").font(.callout.weight(.semibold)).foregroundStyle(Ink.text) }
                        }
                    }
                    .buttonStyle(RowStyle(isSelected: top.selected)).listed()
                    .accessibilityLabel(top.label).accessibilityAddTraits(top.selected ? .isSelected : []).accessibilityIdentifier("top:\(section.id)")
                }
                ForEach(section.entries) { entry in
                    switch entry {
                    case .page(let page): PlaceRow(page: page, dispatch: dispatch).listed()
                    case .more(let more):
                        Button { dispatch(.showMore(.init(entry: more.id))) } label: {
                            Text("Show more").font(.body).foregroundStyle(Ink.secondary).padding(.leading, 24 + Row.gap)
                        }
                        .buttonStyle(RowStyle(depth: more.depth)).listed().accessibilityIdentifier("more:\(more.id)")
                    case .unknown: EmptyView()
                    }
                }
            }
            ForEach(state.found) { hit in
                Button { dispatch(.pickPage(.init(page: hit.id))) } label: { FoundPlace(hit: hit) }
                    .buttonStyle(RowStyle()).listed()
                    .accessibilityLabel([hit.title, hit.where].compactMap { $0 }.joined(separator: ", ")).accessibilityIdentifier("page:\(hit.id)")
            }
            if let message = state.message { Message(text: message).listed() }
            if let retry = state.retry { Button(retry) { dispatch(.retry) }.frame(maxWidth: .infinity, minHeight: 44).listed() }
        }
        .plainList()
        .disabled(state.moving)
        .overlay(alignment: .top) { if state.phase == .loading, state.search.isEmpty, state.sections.isEmpty { Waiting { WaitingBar().padding(20) } } }
        .animation(.snappy(duration: 0.25), value: state.sections)
    }
}

private struct PlaceRow: View {
    let page: MovePageEntry.Page
    let dispatch: Dispatch<MovePageAction>

    var body: some View {
        Button { dispatch(.pickPage(.init(page: page.id))) } label: {
            HStack(spacing: Row.gap) {
                PageMark(icon: page.icon, isCollection: page.collection)
                Text(page.title).font(.body).foregroundStyle(Ink.text).lineLimit(1)
                Spacer(minLength: page.expanded == nil ? 0 : 40)
            }
            .opacity(page.disabled ? 0.4 : 1)
        }
        .buttonStyle(RowStyle(depth: page.depth)).disabled(page.disabled)
        .accessibilityLabel(page.title).accessibilityIdentifier("page:\(page.id)")
        .overlay(alignment: .trailing) { if let expanded = page.expanded { toggle(expanded) } }
    }

    private func toggle(_ expanded: Bool) -> some View {
        Button { dispatch(.togglePage(.init(page: page.id))) } label: {
            Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(Ink.tertiary).rotationEffect(.degrees(expanded ? 90 : 0))
                .frame(width: 48, height: Row.height).contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(expanded ? "Close \(page.title)" : "Show pages in \(page.title)").accessibilityValue(expanded ? "expanded" : "collapsed")
        .accessibilityIdentifier("toggle:\(page.id)")
    }
}

private struct FoundPlace: View {
    let hit: LydiePageHit

    var body: some View {
        HStack(spacing: Row.gap) {
            PageMark(icon: hit.icon, isCollection: hit.collection)
            VStack(alignment: .leading, spacing: 2) {
                Text(hit.title).font(.body).foregroundStyle(Ink.text).lineLimit(1)
                if let place = hit.where { Text(place).font(.footnote).foregroundStyle(Ink.tertiary).lineLimit(1) }
            }
            .padding(.vertical, 8)
        }
    }
}

struct MovePageSheet: View {
    let id: String
    @Environment(Shell.self) private var shell

    var body: some View { MovePageScreen(id: id) { shell.dismissSheet() } }
}
