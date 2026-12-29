import LydieContracts
import SwiftUI

enum MoveCard: Contract {
    typealias State = MoveCardState
    typealias Action = MoveCardAction
    typealias Effect = MoveCardEffect
    static let name = "moveCard"
}

// The columns of a board, to put a card in one.
struct MoveCardScreen: View {
    let open: JSONValue
    // Done here; the sheet it is in goes.
    let close: () -> Void
    @Environment(Shell.self) private var shell

    init(open: JSONValue, close: @escaping () -> Void) { (self.open, self.close) = (open, close) }
    init(collection: String, view: String, card: String, from: String, close: @escaping () -> Void) {
        self.init(open: .object(["collection": .string(collection), "view": .string(view), "card": .string(card), "from": .string(from)]), close: close)
    }

    var body: some View {
        ScreenView(MoveCard.self, open: open) { state, dispatch in
            List {
                ForEach(state.groups) { group in
                    PickRow(id: "group:\(group.id)", label: group.label, color: group.color, isSelected: group.selected) { dispatch(.pickGroup(.init(group: group.id))) }
                }
                if let message = state.message { Message(text: message).listed() }
            }
            .plainList()
            .navigationTitle("Move to").navigationBarTitleDisplayMode(.inline)
        } perform: { effect, dispatch in
            switch effect {
            case .close: close()
            case .toast(let toast): shell.say(toast.style, toast.message, detail: toast.detail, button: toast.undo?.label, lasts: toast.durationMs, key: toast.key) { if let undo = toast.undo { dispatch(.undoStep(.init(step: undo.step))) } }
            case .unknown: break
            }
        }
    }
}

struct MoveCardSheet: View {
    let collection: String
    let view: String
    let card: String
    let from: String
    @Environment(Shell.self) private var shell

    var body: some View { MoveCardScreen(collection: collection, view: view, card: card, from: from) { shell.dismissSheet() } }
}
