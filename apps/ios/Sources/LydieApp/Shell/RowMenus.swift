import LydieContracts
import SwiftUI

enum PageMenu: Contract {
    typealias State = PageMenuState
    typealias Action = PageMenuAction
    typealias Effect = PageMenuEffect
    static let name = "pageMenu"
}

// The menu of every page that is listed on screen, a screen of its own (`pageMenu`). A system menu and a swipe
// need to know what they offer before a finger is down, so a row opens its menu as it comes on screen.
@MainActor
final class RowMenus {
    private var opened: [String: (menu: Opened<PageMenu>, rows: Int)] = [:]
    // Closed, but with something still to do or to say: a move to the trash and its undo.
    private var last: Opened<PageMenu>?

    func open(_ page: String, _ shell: Shell) -> Opened<PageMenu> {
        if let known = opened[page] {
            opened[page]!.rows += 1
            return known.menu
        }
        let menu = Opened<PageMenu>(shell.source, open: .string(page))
        menu.perform = { [weak self, weak shell, weak menu] effect in
            guard let shell, let menu else { return }
            self?.last = menu
            // Held by the toast for as long as it offers to undo.
            perform(effect, menu.dispatch, shell) {
                self?.last = menu
                menu.dispatch(.undo)
            }
        }
        opened[page] = (menu, 1)
        return menu
    }
    func close(_ page: String) {
        guard let known = opened[page] else { return }
        if known.rows > 1 { opened[page]!.rows -= 1 } else { opened[page] = nil }
    }
}

@MainActor
private func perform(_ effect: PageMenuEffect, _ dispatch: Dispatch<PageMenuAction>, _ shell: Shell, undo: @escaping () -> Void) {
    switch effect {
    case .openPage(let open): shell.open(page: open.page, isNew: open.isNew)
    case .goUp(let up): shell.goUp(to: up.page)
    case .movePage(let move): shell.present(.movePage(id: move.page))
    case .askName(let ask): shell.nameQuestion = .init(title: ask.title) { dispatch(.rename(.init(title: $0))) }
    case .copy(let copy): shell.copy(copy.text, copied: copy.copied)
    // A menu closes by itself.
    case .done, .unknown: break
    case .trashed(let trashed): shell.say(.info, trashed.message, button: trashed.undo, action: undo)
    case .confirm(let ask):
        shell.ask(ask.message, detail: ask.detail, confirm: ask.confirm, isDestructive: ask.destructive) { dispatch(.answer(.init(ask: ask.ask, yes: $0))) }
    case .toast(let toast): shell.say(toast.style, toast.message, detail: toast.detail)
    case .haptic(let haptic): shell.feel(haptic.style)
    }
}

extension View {
    // Everything a listed page offers: its menu under a hold, and its swipes.
    func pageMenu(_ page: String) -> some View { modifier(PageMenuModifier(page: page)) }
}

private struct PageMenuModifier: ViewModifier {
    let page: String
    @Environment(Shell.self) private var shell
    @State private var menu: Opened<PageMenu>?

    func body(content: Content) -> some View {
        let actions = menu?.state?.actions ?? []
        content
            .contextMenu {
                ForEach(actions, id: \.id) { action in
                    Button(action.title, systemImage: action.id.symbol, role: action.id == .trash ? .destructive : nil) { choose(action.id) }
                }
            }
            .swipeActions(edge: .trailing, allowsFullSwipe: false) {
                ForEach(actions.filter { $0.id == .trash || $0.id == .move }.reversed(), id: \.id) { action in
                    Button(action.title, systemImage: action.id.symbol) { choose(action.id) }.tint(action.id == .trash ? Ink.swipeTrash : Ink.swipeMove)
                }
            }
            .swipeActions(edge: .leading, allowsFullSwipe: false) {
                ForEach(actions.filter { $0.id == .favorite }, id: \.id) { action in
                    Button(action.title, systemImage: action.id.symbol) { choose(action.id) }.tint(Ink.swipeFavorite)
                }
            }
            .accessibilityActions { ForEach(actions, id: \.id) { action in Button(action.title) { choose(action.id) } } }
            .onAppear { menu = menu ?? shell.menus.open(page, shell) }
            .onDisappear {
                if menu != nil { shell.menus.close(page) }
                menu = nil
            }
    }

    private func choose(_ action: PageMenuActionId) { menu?.dispatch(.choose(.init(action: action))) }
}

extension PageMenuActionId {
    var symbol: String {
        switch self {
        case .open, .unknown: "arrow.up.forward.square"
        case .newInside: "plus"
        case .rename: "pencil"
        case .duplicate: "plus.square.on.square"
        case .favorite: "star"
        case .move: "folder"
        case .copyLink: "link"
        case .trash: "trash"
        }
    }
}
