import LydieContracts
import LydieLogic
import SwiftUI

enum PageHead: Contract {
    typealias State = PageHeadState
    typealias Action = PageHeadAction
    typealias Effect = PageHeadEffect
    static let name = "pageHead"
}

// A page: its head, and under it its text or the collection it is.
struct PageScreen: View {
    let id: String
    let isNew: Bool
    @Environment(Shell.self) private var shell

    var body: some View {
        ScreenView(PageHead.self, open: .string(id)) { state, dispatch in
            OpenPage(id: id, isNew: isNew, state: state, dispatch: dispatch)
        } perform: { effect, _ in
            switch effect {
            case .editProperty(let edit): shell.present(.editProperty(page: edit.page, property: edit.property))
            case .openAddress(let open): shell.open(address: open.address, failed: open.failed)
            case .showProperties(let show): shell.present(.pageProperties(id: show.page))
            case .openPage(let open): shell.open(page: open.page, isNew: open.isNew)
            case .toast(let toast): shell.say(toast.style, toast.message, detail: toast.detail, lasts: toast.durationMs, key: toast.key)
            case .haptic(let haptic): shell.feel(haptic.style)
            // The menu opens where it is pressed.
            case .openMenu, .unknown: break
            }
        }
        .navigationBarTitleDisplayMode(.inline)
    }
}

private struct OpenPage: View {
    let id: String
    let isNew: Bool
    let state: PageHeadState
    let dispatch: Dispatch<PageHeadAction>
    @Environment(Shell.self) private var shell
    @State private var open: PageText.Open?
    @State private var isTitleGone = false

    // How far the page is scrolled when its title is under the bar.
    private var titleGoneAt: CGFloat { LydieLogic.titleGoneAt(hasCover: state.cover != nil) }

    var body: some View {
        content
            .background(Ink.surface)
            .navigationTitle(state.title)
            .toolbar {
                if let inside = state.inside {
                    ToolbarItem(placement: .principal) {
                        PageBarTitle(title: open?.text.isTitleGone ?? isTitleGone ? state.title : nil, inside: inside) { open?.text.scrollToTop() }
                    }
                }
                ToolbarItemGroup(placement: .topBarTrailing) {
                    if state.inside != nil {
                        PageBarMenu(page: id, find: (open?.text).flatMap { text in text.state.shown ? { text.find.show() } : nil })
                    }
                    if state.canAddInside, state.content != .collection { Button("New page inside", systemImage: "plus") { dispatch(.newPageInside) } }
                }
            }
    }

    @ViewBuilder private var content: some View {
        switch state.phase {
        case .loading: Waiting { WaitingBar(width: 220, height: 28).padding(20) }.frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        case .gone, .failed, .unknown: ScrollView { Message(text: state.message) }.frame(maxWidth: .infinity)
        case .ready:
            if state.content == .collection {
                CollectionScreen(id: id, head: AnyView(PageHeadView(page: id, isNew: isNew, state: state, dispatch: dispatch)))
                    .onScrollGeometryChange(for: Bool.self) { $0.contentOffset.y + $0.contentInsets.top > titleGoneAt } action: { isTitleGone = $1 }
            } else { written }
        }
    }

    @ViewBuilder private var written: some View {
        ZStack {
            if let text = open?.text {
                PageTextView(text: text) {
                    PageHeadView(page: id, isNew: isNew, state: state, dispatch: dispatch, onReturn: { text.focus() })
                    TextNotes(text: text)
                } foot: { PagesInside(pages: text.state.pages) }
                    .ignoresSafeArea()
            } else {
                // Without a core there is no text to show: a recording has only the head.
                ScrollView { PageHeadView(page: id, isNew: isNew, state: state, dispatch: dispatch) }
            }
        }
        .onAppear {
            open = open ?? shell.source.openText(id)
            guard let text = open?.text else { return }
            text.titleGoneAt = titleGoneAt
            text.failed = { [weak shell] in shell?.say(.error, "Could not save", detail: $0) }
            text.addPhoto = { [weak shell, weak text] in if let shell, let text { Photos.add($0, to: text, shell) } }
            text.newPageInside = state.canAddInside ? { dispatch(.newPageInside) } : nil
            text.pasteImages = { [weak shell, weak text] in if let shell, let text { Photos.paste($0, to: text, shell) } }
            text.openComments = { [weak shell] thread in shell?.present(.comments(page: id, thread: thread)) }
            text.openLink = { [weak shell, weak text] type, attrs in
                guard let shell, let text else { return }
                Task { await shell.follow(text, type, attrs) }
            }
        }
        .onChange(of: state.canAddInside) { open?.text.newPageInside = state.canAddInside ? { dispatch(.newPageInside) } : nil }
        .onChange(of: titleGoneAt) { open?.text.titleGoneAt = titleGoneAt }
    }
}

// What there is to say about the text, over it.
private struct TextNotes: View {
    let text: PageText
    @State private var shared: Shared?
    private struct Shared: Identifiable { let id = UUID(), words: String }

    var body: some View {
        let state = text.state
        VStack(alignment: .leading, spacing: 12) {
            if let line = text.trouble ?? state.line { Text(line).font(.subheadline).foregroundStyle(Ink.secondary).accessibilityIdentifier("line") }
            if state.comments > 0 {
                Button(state.comments == 1 ? "1 comment" : "\(state.comments) comments") { text.openComments?(nil) }
                    .font(.subheadline).foregroundStyle(Ink.secondary).buttonStyle(.plain).accessibilityIdentifier("comments")
            }
            if state.canRetry { Button("Try again") { text.retry() }.buttonStyle(.bordered) }
            if state.unsent {
                if let shared { ShareLink("Copy or share the text", item: shared.words).buttonStyle(.bordered) } else {
                    ProgressView().task { shared = Shared(words: await text.words()) }
                }
            }
            if state.isLoading { Waiting { VStack(alignment: .leading, spacing: 14) { WaitingBar(width: 280); WaitingBar(width: 240); WaitingBar(width: 260) } } }
        }
        .padding(.horizontal, 20).frame(maxWidth: .infinity, alignment: .leading)
    }
}

private struct PagesInside: View {
    let pages: [TextState.Inside]
    @Environment(Shell.self) private var shell

    var body: some View {
        if !pages.isEmpty {
            VStack(spacing: 2) {
                ForEach(pages) { page in
                    Button { shell.open(page: page.id) } label: {
                        HStack(spacing: Row.gap) {
                            PageMark(icon: page.icon, isCollection: page.collection)
                            Text(page.title).font(.body).foregroundStyle(Ink.text).lineLimit(1)
                        }
                    }
                    .buttonStyle(RowStyle()).accessibilityIdentifier("inside:\(page.id)").pageMenu(page.id)
                }
            }
            .padding(.horizontal, Row.inset).padding(.bottom, 24)
        }
    }
}

// In the bar: what the page is in, then its title. Pressed, back to the top.
private struct PageBarTitle: View {
    let title: String?
    let inside: String
    let toTop: () -> Void

    var body: some View {
        Text(title ?? inside).font(title == nil ? .subheadline : .headline).foregroundStyle(title == nil ? Ink.secondary : Ink.text).lineLimit(1)
            .frame(maxWidth: 220, minHeight: 44).contentShape(.rect).onTapGesture(perform: toTop)
            .accessibilityLabel(title ?? "In \(inside)").accessibilityIdentifier("bar title")
    }
}

// The way up, and what can be done with the page.
private struct PageBarMenu: View {
    let page: String
    let find: (() -> Void)?
    @Environment(Shell.self) private var shell
    @State private var menu: Opened<PageMenu>?
    // The page went by this menu: nothing is left to look at.
    @State private var isLeaving = false

    var body: some View {
        let state = menu?.state
        Menu {
            Section(state?.section ?? "") {
                ForEach(state?.above ?? []) { crumb in Button(crumb.title, systemImage: crumb.collection ? "square.grid.2x2" : "doc.text") { menu?.dispatch(.goUp(.init(page: crumb.id))) } }
            }
            if let find { Button("Find in page", systemImage: "magnifyingglass", action: find) }
            ForEach((state?.actions ?? []).filter { $0.id != .open }, id: \.id) { action in
                Button(action.title, systemImage: action.id == .favorite && state?.favorite == true ? "star.slash" : action.id.symbol, role: action.id == .trash ? .destructive : nil) {
                    if action.id == .trash { isLeaving = true }
                    menu?.dispatch(.choose(.init(action: action.id)))
                }
            }
        } label: {
            Image(systemName: "ellipsis")
        }
        .accessibilityLabel("Page menu").accessibilityHint("Shows where the page is and what you can do with it").accessibilityIdentifier("page menu")
        .onAppear { menu = menu ?? shell.menus.open(page, shell) }
        .onDisappear {
            if menu != nil { shell.menus.close(page) }
            menu = nil
        }
        .onChange(of: state?.phase) { if isLeaving, state?.phase == .gone { shell.close(page: page) } }
    }
}
