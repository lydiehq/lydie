import LydieContracts
import LydieLogic
import SwiftUI

// The icon, the title and the first properties of a page.
struct PageHeadView: View {
    let isNew: Bool
    let state: PageHeadState
    let dispatch: Dispatch<PageHeadAction>
    var onReturn: () -> Void = {}
    @ScaledMetric(relativeTo: .largeTitle) private var titleSize: CGFloat = 30

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            VStack(alignment: .leading, spacing: 8) {
                if let icon = state.icon { PageMark(icon: icon, isCollection: state.content == .collection, size: 40).accessibilityHidden(false).accessibilityIdentifier("icon") }
                if state.canEdit { PageTitleField(isNew: isNew, state: state, dispatch: dispatch, onReturn: onReturn) } else {
                    Text(state.title).font(.system(size: titleSize, weight: .bold)).foregroundStyle(Ink.text).textSelection(.enabled).accessibilityIdentifier("title")
                }
                if !state.properties.isEmpty || state.more != nil {
                    VStack(alignment: .leading, spacing: 0) {
                        ForEach(state.properties) { PropertyLineRow(line: $0, actions: .init(head: dispatch)) }
                        if let more = state.more {
                            Button { dispatch(.showProperties) } label: {
                                HStack(spacing: 9) {
                                    Image(systemName: "chevron.down").font(.footnote.weight(.medium)).foregroundStyle(Ink.tertiary)
                                    Text(more).font(.subheadline).foregroundStyle(Ink.secondary)
                                }
                                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                            }
                            .buttonStyle(PressStyle(radius: WebTheme.Radius.lg)).accessibilityIdentifier("more properties")
                        }
                    }
                }
            }
            .padding(.horizontal, 20).padding(.top, 8).padding(.bottom, 12)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

private struct PageTitleField: View {
    let isNew: Bool
    let state: PageHeadState
    let dispatch: Dispatch<PageHeadAction>
    let onReturn: () -> Void
    @State private var text = ""
    // What was typed and has not come back in a State yet: that one would undo what was typed since.
    @State private var sent: [String] = []
    @FocusState private var isFocused: Bool
    @ScaledMetric(relativeTo: .largeTitle) private var titleSize: CGFloat = 30
    @Environment(\.scenePhase) private var phase

    var body: some View {
        TextField(state.placeholder, text: Binding(get: { text }, set: type), axis: .vertical)
            .font(.system(size: titleSize, weight: .bold)).foregroundStyle(Ink.text).submitLabel(.next).focused($isFocused)
            .accessibilityLabel("Title").accessibilityIdentifier("title").stillText()
            .onAppear {
                text = state.titleText
                if isNew { isFocused = true }
            }
            .onChange(of: state.titleText) { _, next in
                if let at = sent.firstIndex(of: next) { sent.removeFirst(at + 1) } else {
                    sent = []
                    text = next
                }
            }
            .onChange(of: isFocused) { if !isFocused { leave() } }
            // Leaving the app must not lose the last letters.
            .onChange(of: phase) { if phase != .active { leave() } }
    }

    private func type(_ next: String) {
        // Return ends the title and goes on in the text.
        if next.contains("\n"), next.replacing("\n", with: "") == text {
            isFocused = false
            return onReturn()
        }
        let next = String(next.replacing("\n", with: " ").prefix(255))
        guard next != text else { return }
        text = next
        sent.append(next)
        dispatch(.typeTitle(.init(text: next)))
    }
    private func leave() { dispatch(.leaveTitle) }
}
