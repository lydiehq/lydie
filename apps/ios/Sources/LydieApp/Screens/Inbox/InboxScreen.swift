import LydieContracts
import SwiftUI

enum Inbox: Contract {
    typealias State = InboxState
    typealias Action = InboxAction
    typealias Effect = InboxEffect
    static let name = "inbox"
}

// What others said to the person, and the rows they were put on.
struct InboxScreen: View {
    @Environment(Shell.self) private var shell

    var body: some View {
        ScreenView(Inbox.self) { state, dispatch in
            InboxList(state: state, dispatch: dispatch)
        } perform: { effect, _ in
            switch effect {
            case .openPage(let open):
                shell.open(page: open.page)
                if let thread = open.thread { shell.present(.comments(page: open.page, thread: thread)) }
            case .preparePage: break
            case .turnOnNotifications(let turnOn): shell.turnOnNotifications(failed: turnOn.failed)
            case .openSettings(let settings): shell.open(address: UIApplication.openSettingsURLString, failed: settings.failed)
            case .unknown: break
            }
        }
        .navigationTitle("Inbox")
    }
}

extension Shell {
    // The system asks once, so only after a press on what says what they are for.
    fileprivate func turnOnNotifications(failed: String) {
        guard let app = source as? AppModel else { return }
        Task { do { _ = try await app.core.call("turnOnNotifications") } catch { say(.error, failed, detail: error.localizedDescription) } }
    }
}

private struct InboxList: View {
    let state: InboxState
    let dispatch: Dispatch<InboxAction>

    var body: some View {
        List {
            if let offer = state.offer {
                VStack(alignment: .leading, spacing: 12) {
                    Text(offer.text).font(.subheadline).foregroundStyle(Ink.secondary).prose().accessibilityIdentifier("offer")
                    Button(offer.button) { dispatch(.pressOffer) }.buttonStyle(.bordered).accessibilityIdentifier("pressOffer")
                }
                .padding(.horizontal, Row.pad).padding(.vertical, 8).frame(maxWidth: .infinity, alignment: .leading).listed()
            }
            ForEach(state.items) { item in
                Button { dispatch(.openItem(.init(item: item.id))) } label: { InboxFace(item: item) }
                    .buttonStyle(RowStyle(onPress: { dispatch(.pressItem(.init(item: item.id))) }))
                    .accessibilityLabel([item.read ? nil : "Unread", item.title, item.text, item.when].compactMap { $0 }.joined(separator: ", "))
                    .accessibilityIdentifier("item:\(item.id)").listed()
            }
            if let message = state.message { Message(text: message).listed() }
        }
        .plainList()
        .overlay { if state.phase == .loading { Waiting { WaitingBar().padding(20) }.frame(maxHeight: .infinity, alignment: .top) } }
        .toolbar {
            if state.canReadAll {
                ToolbarItem(placement: .primaryAction) { Button("Mark all as read", systemImage: "checkmark") { dispatch(.readAll) } }
            }
        }
        .animation(.snappy(duration: 0.25), value: state)
    }
}

private struct InboxFace: View {
    let item: InboxEntry
    @Environment(\.dynamicTypeSize) private var textSize
    @ScaledMetric(relativeTo: .body) private var line = 21

    var body: some View {
        HStack(alignment: .top, spacing: Row.gap) {
            Circle().fill(item.read ? .clear : Ink.danger).frame(width: 8, height: 8).frame(height: line)
            // Beside them, the largest text leaves the words no room.
            let layout = textSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: 2)) : AnyLayout(HStackLayout(alignment: .firstTextBaseline, spacing: Row.gap))
            layout {
                VStack(alignment: .leading, spacing: 2) {
                    Text(item.title).font(.body).fontWeight(item.read ? .regular : .semibold).foregroundStyle(Ink.text).lineLimit(textSize.isAccessibilitySize ? nil : 2)
                    if let text = item.text { Text(text).font(.subheadline).foregroundStyle(Ink.secondary).lineLimit(2).prose() }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                Text(item.when).font(.footnote).foregroundStyle(Ink.secondary)
            }
        }
        .multilineTextAlignment(.leading).padding(.vertical, 10)
    }
}
