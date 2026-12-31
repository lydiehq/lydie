import LydieContracts
import SwiftUI

enum Comments: Contract {
    typealias State = CommentsState
    typealias Action = CommentsAction
    typealias Effect = CommentsEffect
    static let name = "comments"
}

// The comments of a page, in a sheet over it.
struct CommentsScreen: View {
    let open: JSONValue
    @Environment(Shell.self) private var shell

    init(open: JSONValue) { self.open = open }
    // `thread`: the one it opens with.
    init(page: String, thread: String?) {
        self.init(open: .object(["page": .string(page)].merging(thread.map { ["thread": .string($0)] } ?? [:]) { $1 }))
    }

    var body: some View {
        ScreenView(Comments.self, open: open) { state, dispatch in
            CommentsList(state: state, dispatch: dispatch)
        } perform: { effect, dispatch in
            switch effect {
            case .deleted(let deleted): shell.say(.info, deleted.message, button: deleted.undo) { dispatch(.undoDelete(.init(comment: deleted.comment))) }
            case .toast(let toast): shell.say(toast.style, toast.message, detail: toast.detail, lasts: toast.durationMs, key: toast.key)
            case .unknown: break
            }
        }
        .navigationTitle("Comments").navigationBarTitleDisplayMode(.inline)
    }
}

// Which field the keyboard writes in: of a comment of its own, a thread's, or of one that is changed.
enum CommentsFocus: Hashable { case new, reply(String), edit(String) }

private struct CommentsList: View {
    let state: CommentsState
    let dispatch: Dispatch<CommentsAction>
    @FocusState private var focus: CommentsFocus?

    private var opened: String? { (state.threads + (state.resolved?.threads ?? [])).first(where: \.open)?.id }

    var body: some View {
        ScrollViewReader { scroll in
            List {
                Group {
                    if let compose = state.compose {
                        Section {
                            if let passage = state.passage { Passage(text: passage, isGone: false).accessibilityIdentifier("passage") }
                            CommentField(field: compose, thread: nil, focus: $focus, dispatch: dispatch)
                        }
                    }
                    ForEach(state.threads) { ThreadSection(thread: $0, focus: $focus, dispatch: dispatch) }
                    if let message = state.message { Message(text: message).listRowBackground(Color.clear) }
                    if let resolved = state.resolved {
                        Section {
                            Button(resolved.label) { dispatch(.toggleResolved) }.font(.subheadline.weight(.medium)).foregroundStyle(Ink.secondary)
                                .disabled(!resolved.canToggle).accessibilityValue(resolved.shown ? "expanded" : "collapsed").accessibilityIdentifier("resolved")
                        }
                        ForEach(resolved.threads) { ThreadSection(thread: $0, focus: $focus, dispatch: dispatch) }
                    }
                }
                .listRowBackground(Ink.pressed)
            }
            .listStyle(.insetGrouped).listSectionSpacing(12).scrollContentBackground(.hidden).background(Ink.surface)
            .scrollDismissesKeyboard(.interactively)
            .overlay { if state.phase == .loading { Waiting { WaitingBar().padding(20) }.frame(maxHeight: .infinity, alignment: .top) } }
            .animation(.snappy(duration: 0.25), value: state)
            .toolbar {
                // A text of several lines has no key that ends it.
                ToolbarItemGroup(placement: .keyboard) {
                    Spacer()
                    Button("Hide the keyboard", systemImage: "keyboard.chevron.compact.down") { focus = nil }
                }
            }
            .onAppear {
                // A passage is only there when "Comment" was pressed on it.
                if state.passage != nil { focus = .new }
                if let opened { scroll.scrollTo("message:\(opened)", anchor: .top) }
            }
            // One that was just written, or whose passage was pressed.
            .onChange(of: opened) { if let opened { withAnimation { scroll.scrollTo("message:\(opened)") } } }
        }
    }
}

struct Passage: View {
    let text: String
    let isGone: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(text).lineLimit(2)
            if isGone { Text("No longer in the page") }
        }
        .font(.subheadline).foregroundStyle(Ink.secondary).multilineTextAlignment(.leading)
        .padding(.leading, 10).overlay(alignment: .leading) { Capsule().fill(Ink.outline).frame(width: 2) }
        .accessibilityElement(children: .combine)
    }
}
