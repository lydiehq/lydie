import LydieContracts
import SwiftUI

enum Search: Contract {
    typealias State = SearchState
    typealias Action = SearchAction
    typealias Effect = SearchEffect
    static let name = "search"
}

// Under a search field that is another screen's: the pages to go back to, then what is found.
struct SearchResults: View {
    let text: String
    @Environment(Shell.self) private var shell

    var body: some View {
        ScreenView(Search.self, open: .string(text)) { state, dispatch in
            List {
                if let heading = state.heading {
                    Text(heading).font(.subheadline.weight(.medium)).foregroundStyle(Ink.secondary).padding(.horizontal, Row.pad).padding(.top, 8).listed()
                        .accessibilityAddTraits(.isHeader).accessibilityIdentifier("heading")
                }
                ForEach(state.hits) { hit in
                    Button { dispatch(.openPage(.init(page: hit.id))) } label: { HitFace(hit: hit) }
                        .buttonStyle(RowStyle(onPress: { dispatch(.pressPage(.init(page: hit.id))) }))
                        .accessibilityLabel([hit.title, hit.where].compactMap { $0 }.joined(separator: ", ")).accessibilityIdentifier("hit:\(hit.id)")
                        .pageMenu(hit.id, hit.menu).listed()
                }
                if let message = state.message {
                    Text(message).font(.subheadline).foregroundStyle(Ink.secondary).frame(maxWidth: .infinity).padding(.top, 32).listed().accessibilityIdentifier("message")
                }
                if let retry = state.retry { Button(retry) { dispatch(.retry) }.frame(maxWidth: .infinity, minHeight: 44).listed() }
                if let create = state.create {
                    Button { dispatch(.createPage) } label: { Label(create, systemImage: "plus").foregroundStyle(Ink.text) }.buttonStyle(RowStyle()).listed()
                }
            }
            .plainList()
            .environment(\.rowMenus, state.menus)
            .onChange(of: text) { dispatch(.search(.init(text: text))) }
        } perform: { effect, _ in
            switch effect {
            case .openPage(let open): shell.open(page: open.page, isNew: open.isNew)
            case .preparePage: break
            case .toast(let toast): shell.say(toast.style, toast.message, detail: toast.detail, lasts: toast.durationMs, key: toast.key)
            case .haptic(let haptic): shell.feel(haptic.style)
            case .unknown: break
            }
        }
    }
}

private struct HitFace: View {
    let hit: LydiePageHit

    var body: some View {
        HStack(spacing: Row.gap) {
            PageMark(icon: hit.icon, isCollection: hit.collection)
            VStack(alignment: .leading, spacing: 2) {
                Text(hit.title).font(.body).foregroundStyle(Ink.text).lineLimit(1)
                if !hit.snippet.isEmpty { snippet.font(.footnote).foregroundStyle(Ink.secondary).lineLimit(2) }
                if let place = hit.where { Text(place).font(.footnote).foregroundStyle(Ink.tertiary).lineLimit(1) }
            }
            .padding(.vertical, 8)
        }
    }
    private var snippet: Text {
        hit.snippet.reduce(Text(verbatim: "")) { all, part in
            all + (part.marked ? Text(part.text).fontWeight(.semibold).foregroundColor(Ink.text) : Text(part.text))
        }
    }
}
