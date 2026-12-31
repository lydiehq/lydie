import LydieContracts
import SwiftUI

enum PageMenu: Contract {
    typealias State = PageMenuState
    typealias Action = PageMenuAction
    typealias Effect = PageMenuEffect
    static let name = "pageMenu"
}

// The way up, and what can be done with the page.
struct PageBarMenu: View {
    let page: String
    let find: (() -> Void)?
    @Environment(Shell.self) private var shell
    @State private var menu: Opened<PageMenu>?

    var body: some View {
        let state = menu?.state
        Menu {
            // One line however deep the page is: what can be done with it has to fit without scrolling.
            if let parent = state?.above.last {
                Menu("In \(parent.title)", systemImage: "arrow.turn.left.up") {
                    Section(state?.section ?? "") {
                        ForEach(state?.above ?? []) { crumb in Button(crumb.title, systemImage: crumb.collection ? "square.grid.2x2" : "doc.text") { menu?.dispatch(.goUp(.init(page: crumb.id))) } }
                    }
                }
            }
            if let find { Button("Find in page", systemImage: "magnifyingglass", action: find) }
            ForEach((state?.actions ?? []).filter { $0.id != .open }, id: \.id) { action in
                Button(action.title, systemImage: action.id == .favorite && state?.favorite == true ? "star.slash" : action.id.symbol, role: action.id == .trash ? .destructive : nil) {
                    if action.id == .trash { shell.leaving = menu }
                    menu?.dispatch(.choose(.init(action: action.id)))
                }
            }
        } label: {
            Image(systemName: "ellipsis")
        }
        .accessibilityLabel("Page menu").accessibilityHint("Shows where the page is and what you can do with it").accessibilityIdentifier("page menu")
        .onAppear { menu = menu ?? open() }
        .onDisappear { menu = nil }
    }
    private func open() -> Opened<PageMenu> {
        let menu = Opened<PageMenu>(shell.source, open: .string(page))
        menu.perform = { [weak shell, weak menu] effect in if let shell, let menu { perform(effect, page, menu.holding, shell) } }
        return menu
    }
}

// `dispatch` holds the menu: an alert and a toast's Undo outlast the page it was opened over.
@MainActor
private func perform(_ effect: PageMenuEffect, _ page: String, _ dispatch: Dispatch<PageMenuAction>, _ shell: Shell) {
    switch effect {
    case .openPage(let open): shell.open(page: open.page, isNew: open.isNew)
    case .goUp(let up): shell.goUp(to: up.page)
    case .movePage(let move): shell.present(.movePage(id: move.page))
    case .askName(let ask): shell.nameQuestion = .init(title: ask.title) { dispatch(.rename(.init(title: $0))) }
    case .copy(let copy): shell.copy(copy.text, copied: copy.copied)
    // A menu closes by itself.
    case .done, .unknown: break
    // Not when State says that the page is gone: the bar loses this menu at that, and nobody is left to hear it.
    case .trashed(let trashed):
        shell.close(page: page)
        shell.say(.info, trashed.message, button: trashed.undo, lasts: trashed.durationMs, key: trashed.key) { dispatch(.undo) }
    case .confirm(let ask):
        shell.ask(ask.message, detail: ask.detail, confirm: ask.confirm, isDestructive: ask.destructive) { dispatch(.answer(.init(ask: ask.ask, yes: $0))) }
    case .toast(let toast): shell.say(toast.style, toast.message, detail: toast.detail, button: toast.undo?.label, lasts: toast.durationMs, key: toast.key) {
        if let undo = toast.undo { dispatch(.undoStep(.init(step: undo.step))) }
    }
    case .haptic(let haptic): shell.feel(haptic.style)
    }
}
