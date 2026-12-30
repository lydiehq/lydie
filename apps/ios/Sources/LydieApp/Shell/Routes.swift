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

    // What the tests call it: in a recording, where nothing answers another screen, a placeholder stands there.
    var place: String {
        switch self {
        case .page(let id, _), .collection(let id): "page:\(id)"
        case .inbox: "Inbox"
        case .trash: "Trash"
        }
    }
    var pageId: String? { if case .page(let id, _) = self { id } else { nil } }

    @MainActor @ViewBuilder var view: some View {
        switch self {
        case .page(let id, let isNew): PageScreen(id: id, isNew: isNew)
        case .collection(let id): CollectionScreen(id: id)
        case .inbox: InboxScreen()
        case .trash: TrashScreen()
        }
    }
}

enum SheetRoute: Hashable, Identifiable {
    case workspaces
    case signIn
    case deleteAccount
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
    // Signing in is taller than half a screen, and a keyboard comes.
    var detents: Set<PresentationDetent> { self == .signIn ? [.large] : [.medium, .large] }
    var place: String {
        switch self {
        case .workspaces: "Workspaces"
        case .captures: "Shared to Lydie"
        case .movePage: "Move"
        case .pageMenu: "The page's menu"
        case .pageProperties: "Properties"
        case .editProperty: "A property"
        case .collectionViews: "Views"
        case .viewOptions: "View options"
        case .moveCard: "Move a card"
        case .comments: "Comments"
        default: "\(self)"
        }
    }

    @MainActor @ViewBuilder var view: some View {
        switch self {
        case .workspaces: WorkspacesScreen()
        case .signIn: SignInScreen()
        case .deleteAccount: DeleteAccountScreen()
        case .captures: CapturesScreen()
        case .movePage(let id): MovePageSheet(id: id)
        case .pageMenu: Unbuilt("The page's menu")
        case .pageProperties(let id): PagePropertiesSheet(id: id)
        case .editProperty(let page, let property): EditPropertySheet(page: page, property: property)
        case .collectionViews(let id): CollectionViewsSheet(id: id)
        case .viewOptions(let collection, let view, let property): ViewOptionsScreen(collection: collection, view: view, property: property)
        case .moveCard(let collection, let view, let card, let from): MoveCardSheet(collection: collection, view: view, card: card, from: from)
        case .comments(let page, let thread): CommentsScreen(page: page, thread: thread)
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
