import LydieContracts
import LydieLogic
import SwiftUI

enum Home: Contract {
    typealias State = HomeState
    typealias Action = HomeAction
    typealias Effect = HomeEffect
    static let name = "home"
}

struct HomeScreen: View {
    @Environment(Shell.self) private var shell
    @State private var search = ""
    @State private var isSearching = false

    var body: some View {
        ScreenView(Home.self) { state, dispatch in
            Group { if isSearching || !search.isEmpty { SearchResults(text: search) } else { HomeList(state: state, dispatch: dispatch) } }
                .navigationTitle(state.title)
                .searchable(text: $search, isPresented: $isSearching)
                .toolbar { bar(state, dispatch) }
                .onChange(of: shell.errand, initial: true) {
                    if shell.errand == .search { isSearching = true }
                    if shell.errand == .newPage { dispatch(.newPage(.init())) }
                    shell.errand = nil
                }
        } perform: { effect, dispatch in
            switch effect {
            case .openPage(let open): shell.open(page: open.page, isNew: open.isNew)
            // The core reads it ahead by itself (`hosted.prepare`, still to be called: AGENTS.md).
            case .preparePage: break
            case .openInbox: shell.go(.inbox)
            case .openTrash: shell.go(.trash)
            case .openWorkspaces: shell.present(.workspaces)
            case .confirm(let ask):
                shell.ask(ask.message, detail: ask.detail, confirm: ask.confirm, isDestructive: ask.destructive) {
                    dispatch(.answer(.init(ask: ask.ask, yes: $0)))
                }
            case .toast(let toast): shell.say(toast.style, toast.message, detail: toast.detail, button: toast.undo?.label, lasts: toast.durationMs, key: toast.key) { if let undo = toast.undo { dispatch(.undoStep(.init(step: undo.step))) } }
            case .haptic(let haptic): shell.feel(haptic.style)
            case .unknown: break
            }
        }
    }

    @ToolbarContentBuilder private func bar(_ state: HomeState, _ dispatch: Dispatch<HomeAction>) -> some ToolbarContent {
        if state.canSwitch {
            ToolbarItem(placement: .topBarLeading) { Button("Workspaces", systemImage: "person.crop.circle") { dispatch(.openWorkspaces) } }
        }
        if let inbox = state.inbox {
            ToolbarItem(placement: .topBarTrailing) {
                Button { dispatch(.openInbox) } label: {
                    Image(systemName: "tray").overlay(alignment: .topTrailing) {
                        if let badge = inbox.badge {
                            Text(badge).font(.caption2.weight(.semibold)).monospacedDigit().foregroundStyle(.white).padding(.horizontal, 4)
                                .background(Ink.swipeTrash, in: .capsule).offset(x: 10, y: -8)
                        }
                    }
                }
                .accessibilityLabel(inbox.badge == nil ? "Inbox" : "Inbox, \(inbox.unread) unread")
            }
        }
        ToolbarItem(placement: .bottomBar) { Spacer() }
        ToolbarItem(placement: .bottomBar) { Button("New page", systemImage: "square.and.pencil") { dispatch(.newPage(.init())) } }
    }
}

private struct HomeList: View {
    let state: HomeState
    let dispatch: Dispatch<HomeAction>
    @State private var drag = TreeDrag()

    var body: some View {
        List {
            if let notice = state.notice {
                Button { dispatch(.openNotice) } label: { Text(notice.text).font(.subheadline).foregroundStyle(Ink.secondary) }
                    .buttonStyle(RowStyle()).disabled(!notice.pressable).listed().accessibilityIdentifier("notice")
            }
            ForEach(state.sections) { section in
                if let title = section.title {
                    SectionHeading(
                        id: section.id, title: title, isCollapsed: section.collapsed, onToggle: { dispatch(.toggleSection(.init(section: section.id))) },
                        onAdd: section.canAdd ? { dispatch(.newPage(.init(section: section.id))) } : nil
                    )
                    .treeSpot("section:\(section.id)", drag).listed()
                }
                if let message = section.message {
                    Text(message).font(.subheadline).foregroundStyle(Ink.secondary).padding(.horizontal, Row.pad).padding(.vertical, 8)
                        .accessibilityIdentifier("empty:\(section.id)").treeSpot("empty:\(section.id)", drag).listed()
                }
                if section.kind == .jump { JumpBackIn(pages: section.pages, dispatch: dispatch).listed() } else {
                    ForEach(section.entries) { entry in
                        switch entry {
                        case .page(let page): TreeRow(page: page, section: section, dispatch: dispatch, drag: drag).listed()
                        case .more(let more):
                            Button { dispatch(.showMore(.init(entry: more.id))) } label: {
                                Text("Show more").font(.body).foregroundStyle(Ink.secondary).padding(.leading, 24 + Row.gap)
                            }
                            .buttonStyle(RowStyle(depth: more.depth)).accessibilityIdentifier("more:\(more.id)").treeSpot(more.id, drag).listed()
                        case .unknown: EmptyView()
                        }
                    }
                }
            }
            if let message = state.message {
                Text(message).font(.subheadline).foregroundStyle(Ink.secondary).multilineTextAlignment(.center).frame(maxWidth: .infinity).padding(.top, 48)
                    .padding(.horizontal, 20).listed().accessibilityIdentifier("message")
            }
            if state.phase != .loading {
                Button { dispatch(.openTrash) } label: {
                    HStack(spacing: Row.gap) {
                        Image(systemName: "trash").frame(width: 24)
                        Text("Trash").font(.body)
                    }
                    .foregroundStyle(Ink.secondary)
                }
                .buttonStyle(RowStyle()).padding(.top, 16).listed().accessibilityIdentifier("trash")
            }
        }
        .plainList()
        .environment(\.rowMenus, state.menus)
        .onChange(of: state.sections, initial: true) { drag.items = treeItems(state.sections.map(\.listed)) }
        .overlay { TreeDropLayer(drag: drag, dispatch: dispatch) }
        .animation(.snappy(duration: 0.25), value: state.sections)
        .onAppear { if state.phase != .loading { Measure.homeDrawn() } }
        .onChange(of: state.phase) { if state.phase != .loading { Measure.homeDrawn() } }
    }
}

extension HomeSection {
    fileprivate var listed: ListedSection {
        ListedSection(
            id: id, kind: kind == .jump ? .jump : kind == .favorites ? .favorites : .pages, hasTitle: title != nil, hasMessage: message != nil, canArrange: canArrange,
            entries: entries.compactMap { entry in
                switch entry {
                case .page(let page): .page(id: page.id, depth: page.depth)
                case .more(let more): .more(id: more.id, depth: more.depth)
                case .unknown: nil
                }
            })
    }
    var pages: [HomeEntry.Page] { entries.compactMap { if case .page(let page) = $0 { page } else { nil } } }
}

// What was opened here last, beside each other.
private struct JumpBackIn: View {
    let pages: [HomeEntry.Page]
    let dispatch: Dispatch<HomeAction>
    @ScaledMetric(relativeTo: .subheadline) private var width = 132

    var body: some View {
        ScrollView(.horizontal) {
            HStack(spacing: 10) {
                ForEach(pages, id: \.id) { page in
                    Button { dispatch(.openPage(.init(page: page.id))) } label: { JumpCard(icon: page.icon, isCollection: page.page == .collection, title: page.title, width: min(width, 238)) }
                        .buttonStyle(PressStyle(radius: Row.radius, onPress: { dispatch(.pressPage(.init(page: page.id))) }))
                        .accessibilityLabel(page.title).accessibilityIdentifier("jump:\(page.id)").pageMenu(page.id, page.menu)
                }
            }
            .padding(.horizontal, Row.pad).padding(.bottom, 4)
        }
        .scrollIndicators(.hidden)
    }
}

struct JumpCard: View {
    let icon: String?
    let isCollection: Bool
    let title: String
    let width: CGFloat

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            PageMark(icon: icon, isCollection: isCollection, size: 22)
            Spacer(minLength: 0)
            Text(title).font(.subheadline.weight(.medium)).foregroundStyle(Ink.text).lineLimit(2).multilineTextAlignment(.leading)
        }
        .padding(12).frame(width: width, alignment: .leading).frame(minHeight: 92)
        .background(Ink.surface, in: .rect(cornerRadius: Row.radius, style: .continuous))
        .overlay { RoundedRectangle(cornerRadius: Row.radius, style: .continuous).strokeBorder(Ink.outline, lineWidth: 0.5) }
    }
}
