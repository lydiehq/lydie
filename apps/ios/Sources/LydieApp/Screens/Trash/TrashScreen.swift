import LydieContracts
import SwiftUI

enum Trash: Contract {
    typealias State = TrashState
    typealias Action = TrashAction
    typealias Effect = TrashEffect
    static let name = "trash"
}

struct TrashScreen: View {
    @Environment(Shell.self) private var shell

    var body: some View {
        ScreenView(Trash.self) { state, dispatch in
            TrashList(state: state, dispatch: dispatch)
        } perform: { effect, dispatch in
            switch effect {
            case .confirm(let ask):
                shell.ask(ask.message, detail: ask.detail, confirm: ask.confirm, isDestructive: ask.destructive) {
                    dispatch(.answer(.init(ask: ask.ask, yes: $0)))
                }
            case .toast(let toast): shell.say(toast.style, toast.message, detail: toast.detail, lasts: toast.durationMs, key: toast.key)
            // The app stays in the trash, where more can be brought back.
            case .openPage, .unknown: break
            }
        }
        .navigationTitle("Trash")
    }
}

private struct TrashList: View {
    let state: TrashState
    let dispatch: Dispatch<TrashAction>
    @Environment(\.scenePhase) private var phase

    var body: some View {
        List {
            if state.phase == .ready, let detail = state.detail {
                Text(detail).font(.footnote).foregroundStyle(Ink.secondary).padding(.horizontal, Row.pad).padding(.vertical, 8).listed()
                    .accessibilityIdentifier("detail")
            }
            ForEach(state.entries) { entry in
                TrashRow(entry: entry, isBusy: state.busy, dispatch: dispatch).listed()
            }
        }
        .plainList()
        .refreshable { dispatch(.refresh) }
        .overlay {
            if state.phase == .loading { Waiting { WaitingBar().padding(20) }.frame(maxHeight: .infinity, alignment: .top) }
            if let message = state.message {
                ContentUnavailableView {
                    Label { Text(message).accessibilityIdentifier("message") } icon: { Image(systemName: state.phase == .failed ? "exclamationmark.triangle" : "trash") }
                } description: {
                    if let detail = state.detail { Text(detail).accessibilityIdentifier("detail") }
                } actions: {
                    if let retry = state.retry { Button(retry) { dispatch(.refresh) }.buttonStyle(.bordered) }
                }
            }
        }
        .toolbar {
            if state.canEmpty { ToolbarItem(placement: .primaryAction) { Button("Empty trash") { dispatch(.empty) }.disabled(state.busy) } }
        }
        .animation(.snappy(duration: 0.25), value: state.entries)
        // The trash does not follow the store by itself.
        .onChange(of: phase) { if phase == .active { dispatch(.refresh) } }
    }
}

private struct TrashRow: View {
    let entry: TrashEntry
    let isBusy: Bool
    let dispatch: Dispatch<TrashAction>
    @Environment(\.dynamicTypeSize) private var textSize

    var body: some View {
        // Side by side, the largest text leaves the title no room.
        let layout = textSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: 0)) : AnyLayout(HStackLayout(spacing: 0))
        layout {
            VStack(alignment: .leading, spacing: 2) {
                Text(entry.title).font(.body).foregroundStyle(Ink.text).lineLimit(textSize.isAccessibilitySize ? 2 : 1)
                Text(entry.detail).font(.footnote).foregroundStyle(Ink.secondary)
            }
            .padding(.vertical, 8).frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityElement(children: .ignore).accessibilityLabel("\(entry.title), \(entry.detail)").accessibilityIdentifier("entry:\(entry.id)")
            HStack(spacing: 0) {
                if entry.canRestore {
                    Button("Restore", action: restore).font(.subheadline.weight(.semibold)).foregroundStyle(Ink.text).padding(.horizontal, 12)
                        .frame(minWidth: 44, minHeight: 44).contentShape(.rect)
                        .accessibilityLabel("Restore \(entry.title)").accessibilityIdentifier("restore:\(entry.id)")
                }
                if entry.canDelete {
                    Button(action: delete) { Image(systemName: "trash").foregroundStyle(Ink.secondary).frame(minWidth: 44, minHeight: 44).contentShape(.rect) }
                        .accessibilityLabel("Delete \(entry.title) forever").accessibilityIdentifier("delete:\(entry.id)")
                }
            }
            .padding(.leading, textSize.isAccessibilitySize ? -12 : 0)
            .buttonStyle(.borderless).disabled(isBusy).opacity(isBusy ? 0.4 : 1)
        }
        .padding(.leading, Row.pad).frame(minHeight: 60)
        .swipeActions(edge: .trailing, allowsFullSwipe: false) {
            if entry.canDelete { Button("Delete", systemImage: "trash", action: delete).tint(Ink.swipeTrash).disabled(isBusy) }
        }
        .swipeActions(edge: .leading, allowsFullSwipe: false) {
            if entry.canRestore { Button("Restore", systemImage: "arrow.uturn.backward", action: restore).tint(Ink.swipeMove).disabled(isBusy) }
        }
    }

    private func restore() { dispatch(.restore(.init(entry: entry.id))) }
    private func delete() { dispatch(.delete(.init(entry: entry.id))) }
}
