import LydieContracts
import SwiftUI

// Where a comment is written. The core keeps the text, and empties it once it is saved.
struct CommentField: View {
    let field: CommentsField
    // Nil: a comment of its own.
    let thread: String?
    let focus: FocusState<CommentsFocus?>.Binding
    let dispatch: Dispatch<CommentsAction>
    // The keyboard is ahead of what the core has heard.
    @State private var text = ""
    // What was sent, while the text still begins with it: more can be typed before the answer.
    @State private var sent: String?

    var body: some View {
        VStack(alignment: .trailing, spacing: 8) {
            // Said by the field: an `onChange` misses the last letter when a State comes in with it.
            TextField(
                field.label,
                text: Binding(
                    get: { text },
                    set: { next in
                        guard next != text else { return }
                        text = next
                        if let sent, !next.hasPrefix(sent) { self.sent = nil }
                        type()
                    }), axis: .vertical
            )
            .lineLimit(1...8)
            .font(.body).foregroundStyle(Ink.text).prose()
            .focused(focus, equals: thread.map { .reply($0) } ?? .new)
            .accessibilityLabel(field.label).accessibilityIdentifier("field:\(thread ?? "new")").stillText()
            if field.canSend || field.busy {
                Button(field.button) {
                    sent = text
                    dispatch(.sendComment(.init(thread: thread)))
                }
                .font(.subheadline.weight(.semibold)).foregroundStyle(Ink.surface).buttonStyle(.borderedProminent).controlSize(.small)
                .disabled(field.busy).accessibilityIdentifier("send:\(thread ?? "new")")
            }
        }
        .onAppear { if text.isEmpty { text = field.text } }
        .onChange(of: field.text) { _, now in
            guard now.isEmpty, let sent else { return }
            self.sent = nil
            text = String(text.dropFirst(sent.count))
            if !text.isEmpty { type() }
        }
    }

    private func type() { dispatch(.typeComment(.init(thread: thread, text: text))) }
}
