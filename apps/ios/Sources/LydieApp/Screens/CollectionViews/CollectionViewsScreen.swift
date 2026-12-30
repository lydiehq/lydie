import LydieContracts
import SwiftUI

enum CollectionViews: Contract {
    typealias State = CollectionViewsState
    typealias Action = CollectionViewsAction
    typealias Effect = CollectionViewsEffect
    static let name = "collectionViews"
}

// The views of a collection, to open one.
struct CollectionViewsScreen: View {
    let id: String
    // Done here; the sheet it is in goes.
    let close: () -> Void

    var body: some View {
        ScreenView(CollectionViews.self, open: .string(id)) { state, dispatch in
            List {
                ForEach(state.views) { view in
                    PickRow(id: "view:\(view.id)", label: view.name, symbol: view.type.symbol, isSelected: view.selected) { dispatch(.pickView(.init(view: view.id))) }
                }
                if let message = state.message { Message(text: message).listed() }
            }
            .plainList()
            .navigationTitle("Views").navigationBarTitleDisplayMode(.inline)
        } perform: { effect, _ in
            switch effect {
            case .close: close()
            case .unknown: break
            }
        }
    }
}

struct CollectionViewsSheet: View {
    let id: String
    @Environment(Shell.self) private var shell

    var body: some View { CollectionViewsScreen(id: id) { shell.dismissSheet() } }
}
