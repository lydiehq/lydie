import LydieContracts
import SwiftUI

// A thread: closed, its first message, which opens it; open, every message and what can be done.
struct ThreadSection: View {
    let thread: CommentsThread
    let focus: FocusState<CommentsFocus?>.Binding
    let dispatch: Dispatch<CommentsAction>

    var body: some View {
        Section {
            if thread.open { opened } else { closed }
        }
    }

    private var closed: some View {
        Button { dispatch(.openThread(.init(thread: thread.id))) } label: {
            VStack(alignment: .leading, spacing: 8) {
                if let passage = thread.passage { Passage(text: passage, isGone: thread.passageGone) }
                MessageFace(by: thread.by, when: thread.when, text: thread.text, lines: 3)
                if let count = thread.replyCount { Text(count).font(.subheadline).foregroundStyle(Ink.secondary) }
            }
            .frame(maxWidth: .infinity, alignment: .leading).contentShape(.rect)
        }
        .accessibilityLabel(
            [thread.passage, thread.passageGone ? "No longer in the page" : nil, thread.by, thread.when, thread.text, thread.replyCount].compactMap { $0 }.joined(separator: ", ")
        )
        .accessibilityIdentifier("thread:\(thread.id)").id("message:\(thread.id)")
    }

    @ViewBuilder private var opened: some View {
        if let passage = thread.passage { Passage(text: passage, isGone: thread.passageGone).accessibilityIdentifier("passage:\(thread.id)") }
        MessageRow(id: thread.id, by: thread.by, when: thread.when, text: thread.text, canEdit: thread.canEdit, edit: thread.edit, canDelete: thread.canDelete, focus: focus, dispatch: dispatch)
        ForEach(thread.replies) { MessageRow(id: $0.id, by: $0.by, when: $0.when, text: $0.text, canEdit: $0.canEdit, edit: $0.edit, canDelete: $0.canDelete, focus: focus, dispatch: dispatch) }
        if let reply = thread.reply { CommentField(field: reply, thread: thread.id, focus: focus, dispatch: dispatch) }
        if thread.resolve != nil || thread.canDelete {
            HStack(spacing: 20) {
                if let resolve = thread.resolve {
                    Button(resolve) { dispatch(.resolveThread(.init(thread: thread.id))) }.foregroundStyle(Ink.text).accessibilityIdentifier("resolve:\(thread.id)")
                }
                if thread.canDelete {
                    Button("Delete", role: .destructive) { dispatch(.deleteComment(.init(comment: thread.id))) }.foregroundStyle(Ink.danger).accessibilityIdentifier("delete:\(thread.id)")
                }
            }
            .font(.subheadline.weight(.medium)).buttonStyle(.borderless)
        }
    }
}

private struct MessageRow: View {
    let id: String
    let by: String
    let when: String
    let text: String
    let canEdit: Bool
    let edit: CommentsField?
    let canDelete: Bool
    let focus: FocusState<CommentsFocus?>.Binding
    let dispatch: Dispatch<CommentsAction>

    var body: some View {
        if let edit {
            VStack(alignment: .leading, spacing: 3) {
                MessageHead(by: by, when: when)
                CommentField(edit: edit, comment: id, focus: focus, dispatch: dispatch)
            }
            .id("message:\(id)").onAppear { focus.wrappedValue = .edit(id) }
        } else { said }
    }

    private var said: some View {
        MessageFace(by: by, when: when, text: text, lines: nil)
            .frame(maxWidth: .infinity, alignment: .leading).contentShape(.rect)
            .accessibilityElement(children: .ignore).accessibilityLabel("\(by), \(when), \(text)").accessibilityIdentifier("message:\(id)")
            .swipeActions(edge: .trailing, allowsFullSwipe: false) {
                if canDelete { Button("Delete", systemImage: "trash", action: delete).tint(Ink.swipeTrash) }
                if canEdit { Button("Edit", systemImage: "pencil", action: change).tint(Ink.secondary) }
            }
            .contextMenu {
                Button("Copy", systemImage: "doc.on.doc") { UIPasteboard.general.string = text }
                if canEdit { Button("Edit", systemImage: "pencil", action: change) }
                if canDelete { Button("Delete", systemImage: "trash", role: .destructive, action: delete) }
            }
            .id("message:\(id)")
    }

    private func change() { dispatch(.editComment(.init(comment: id))) }
    private func delete() { dispatch(.deleteComment(.init(comment: id))) }
}

private struct MessageHead: View {
    let by: String
    let when: String

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Text(by).font(.subheadline.weight(.semibold)).foregroundStyle(Ink.text).lineLimit(1)
            Text(when).font(.footnote).foregroundStyle(Ink.secondary).layoutPriority(1)
        }
    }
}

private struct MessageFace: View {
    let by: String
    let when: String
    let text: String
    let lines: Int?

    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            MessageHead(by: by, when: when)
            Text(text).font(.body).foregroundStyle(Ink.text).prose().lineLimit(lines).multilineTextAlignment(.leading)
        }
    }
}
