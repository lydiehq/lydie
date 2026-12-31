import LydieContracts
import SwiftUI

// Where a comment is written, or changed. The core keeps the text, and empties it once it is saved.
struct CommentField: View {
    let field: CommentsField
    let id: String
    let focus: FocusState<CommentsFocus?>.Binding
    let place: CommentsFocus
    let onType: (String) -> Void
    let onSend: () -> Void
    var onCancel: (() -> Void)?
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
            .focused(focus, equals: place)
            .accessibilityLabel(field.label).accessibilityIdentifier("field:\(id)").stillText()
            HStack(spacing: 16) {
                if let onCancel {
                    Button("Cancel", action: onCancel).font(.subheadline.weight(.medium)).foregroundStyle(Ink.text).buttonStyle(.borderless)
                        .disabled(field.busy).accessibilityIdentifier("cancel:\(id)")
                }
                if field.canSend || field.busy {
                    Button(field.button) {
                        sent = text
                        onSend()
                    }
                    .font(.subheadline.weight(.semibold)).foregroundStyle(Ink.surface).buttonStyle(.borderedProminent).controlSize(.small)
                    .disabled(field.busy).accessibilityIdentifier("send:\(id)")
                }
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

    private func type() { onType(text) }
}

extension CommentField {
    // `thread`: nil for a comment of its own.
    init(field: CommentsField, thread: String?, focus: FocusState<CommentsFocus?>.Binding, dispatch: Dispatch<CommentsAction>) {
        self.init(
            field: field, id: thread ?? "new", focus: focus, place: thread.map { .reply($0) } ?? .new,
            onType: { dispatch(.typeComment(.init(thread: thread, text: $0))) }, onSend: { dispatch(.sendComment(.init(thread: thread))) })
    }
    // Of what was said before.
    init(edit: CommentsField, comment: String, focus: FocusState<CommentsFocus?>.Binding, dispatch: Dispatch<CommentsAction>) {
        self.init(
            field: edit, id: "edit:\(comment)", focus: focus, place: .edit(comment),
            onType: { dispatch(.typeEdit(.init(comment: comment, text: $0))) }, onSend: { dispatch(.saveEdit(.init(comment: comment))) },
            onCancel: { dispatch(.cancelEdit(.init(comment: comment))) })
    }
}
