import LydieContracts
import SwiftUI

enum RowActions: Contract {
    typealias State = RowActionsState
    typealias Action = RowActionsAction
    typealias Effect = RowActionsEffect
    static let name = "rowActions"
}

// What was chosen from a row, whichever list shows it: one screen for all of them, open from the first choice until
// the workspace closes. The row, its list and its sheet can go; a question about it, or its Undo, is still answered.
@MainActor
final class RowChoices {
    private var opened: Opened<RowActions>?

    func choose(_ action: PageMenuActionId, _ page: String, _ shell: Shell) {
        open(shell)
        opened?.dispatch(.choose(.init(page: page, action: action)))
    }
    func open(_ shell: Shell) {
        guard opened == nil else { return }
        let actions = Opened<RowActions>(shell.source)
        actions.perform = { [weak shell, weak actions] effect in
            if let shell, let actions { perform(effect, actions.dispatch, shell) }
        }
        opened = actions
    }
    func close() { opened = nil }
}

@MainActor
private func perform(_ effect: RowActionsEffect, _ dispatch: Dispatch<RowActionsAction>, _ shell: Shell) {
    switch effect {
    case .openPage(let open): shell.open(page: open.page, isNew: open.isNew)
    case .movePage(let move): shell.present(.movePage(id: move.page))
    case .askName(let ask): shell.nameQuestion = .init(title: ask.title) { dispatch(.rename(.init(page: ask.page, title: $0))) }
    case .copy(let copy): shell.copy(copy.text, copied: copy.copied)
    case .confirm(let ask):
        shell.ask(ask.message, detail: ask.detail, confirm: ask.confirm, isDestructive: ask.destructive) { dispatch(.answer(.init(ask: ask.ask, yes: $0))) }
    case .toast(let toast): shell.say(toast.style, toast.message, detail: toast.detail, button: toast.undo?.label, lasts: toast.durationMs, key: toast.key) {
        if let undo = toast.undo { dispatch(.undoStep(.init(step: undo.step))) }
    }
    case .haptic(let haptic): shell.feel(haptic.style)
    case .unknown: break
    }
}

// The menus of the list around a row, which says one of them by its key.
extension EnvironmentValues {
    @Entry var rowMenus: [LydieRowMenu] = []
}

extension View {
    // Everything a listed page offers: its menu under a hold, and its swipes. The menu is lifted in the row's shape.
    // `menu` is the row's; the list says `\.rowMenus`.
    func pageMenu(_ page: String, _ menu: String?, radius: CGFloat = Row.radius) -> some View {
        modifier(PageMenuModifier(page: page, menu: menu, radius: radius, extra: { EmptyView() }))
    }
    // In a collection, without swipes. `extra` is what the place itself has to offer.
    func cardMenu(_ page: String, _ menu: String?, radius: CGFloat = 0, @ViewBuilder extra: @escaping () -> some View = { EmptyView() }) -> some View {
        modifier(PageMenuModifier(page: page, menu: menu, radius: radius, isInCollection: true, extra: extra))
    }
}

private struct PageMenuModifier<Extra: View>: ViewModifier {
    let page: String
    let menu: String?
    let radius: CGFloat
    var isInCollection = false
    @ViewBuilder let extra: () -> Extra
    @Environment(Shell.self) private var shell
    @Environment(\.rowMenus) private var menus

    func body(content: Content) -> some View {
        let actions = menu.flatMap { key in menus.first { $0.id == key }?.actions } ?? []
        let held = content
            .contentShape(.contextMenuPreview, .rect(cornerRadius: radius, style: .continuous))
            .contextMenu {
                extra()
                ForEach(actions, id: \.id) { action in
                    Button(action.title, systemImage: action.id.symbol, role: action.id == .trash ? .destructive : nil) { choose(action.id) }
                }
            }
        if !isInCollection {
            held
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
        } else { held }
    }

    private func choose(_ action: PageMenuActionId) { shell.choices.choose(action, page, shell) }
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
