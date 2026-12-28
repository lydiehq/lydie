import LydieContracts
import SwiftUI

// Every place there is to go, and what draws it. A new screen changes its own line here and nothing else of
// the shell.
enum Route: Hashable {
    case page(id: String, isNew: Bool)
    // A collection by itself, for the measurements: on a page it stands under the head.
    case collection(id: String)
    case inbox
    case trash

    var pageId: String? { if case .page(let id, _) = self { id } else { nil } }

    @MainActor @ViewBuilder var view: some View {
        switch self {
        case .page(let id, let isNew): PageScreen(id: id, isNew: isNew)
        case .collection(let id): CollectionScreen(id: id)
        case .inbox: Unbuilt("Inbox")
        case .trash: Unbuilt("Trash")
        }
    }
}

enum SheetRoute: Hashable, Identifiable {
    case workspaces
    case captures
    case movePage(id: String)
    case pageMenu(id: String)
    case pageProperties(id: String)
    case editProperty(page: String, property: String)
    case collectionViews(id: String)
    case viewOptions(collection: String, view: String, property: String?)
    case moveCard(collection: String, view: String, card: String, from: String)
    case comments(page: String, thread: String?)

    var id: Self { self }

    @MainActor @ViewBuilder var view: some View {
        switch self {
        case .workspaces: Unbuilt("Workspaces")
        case .captures: Unbuilt("Shared to Lydie")
        case .movePage: Unbuilt("Move")
        case .pageMenu: Unbuilt("The page's menu")
        case .pageProperties: Unbuilt("Properties")
        case .editProperty: Unbuilt("A property")
        case .collectionViews: Unbuilt("Views")
        case .viewOptions: Unbuilt("View options")
        case .moveCard: Unbuilt("Move a card")
        case .comments: Unbuilt("Comments")
        }
    }
}

struct Unbuilt: View {
    let name: String
    init(_ name: String) { self.name = name }

    var body: some View {
        ContentUnavailableView(name, systemImage: "hammer", description: Text("Not built yet")).accessibilityIdentifier("unbuilt:\(name)")
    }
}
