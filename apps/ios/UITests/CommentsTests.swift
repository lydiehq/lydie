import XCTest

@MainActor
final class CommentsTests: XCTestCase {
    func testAccess() throws { try play("comments-access", CommentsReading()) }
    func testEdit() throws { try play("comments-edit", CommentsReading()) }
    func testNew() throws { try play("comments-new", CommentsReading()) }
    func testResolved() throws { try play("comments-resolved", CommentsReading()) }
    func testThreads() throws { try play("comments-threads", CommentsReading()) }
    func testYours() throws { try play("comments-yours", CommentsReading()) }
    func testUndoRefused() throws { try play("comments-undo-refused", CommentsReading()) }
}

@MainActor
private struct CommentsReading: Reading {
    func perform(_ action: CommentsAction, _ state: CommentsState, _ hand: Hand) -> [String]? {
        switch action {
        case .openThread(let open): return press("thread:\(open.thread)", hand)
        case .toggleResolved: return press("resolved", hand)
        case .typeComment(let type):
            let field = hand.find("field:\(type.thread ?? "new")")
            guard field.waitForExistence(timeout: 2) else { return nil }
            if !hand.app.keyboards.firstMatch.exists, !hand.tap(field) { return nil }
            field.typeText(type.text)
            return []
        case .sendComment(let send): return press("send:\(send.thread ?? "new")", hand)
        case .editComment(let edit):
            let row = hand.find("message:\(edit.comment)")
            guard hand.reach(row) else { return nil }
            row.swipeLeft(velocity: .slow)
            let button = hand.app.buttons["Edit"].firstMatch
            guard button.waitForExistence(timeout: 2) else { return nil }
            button.tap()
            return []
        case .typeEdit(let type):
            let field = hand.find("field:edit:\(type.comment)")
            guard field.waitForExistence(timeout: 2) else { return nil }
            if !hand.app.keyboards.firstMatch.exists, !hand.tap(field) { return nil }
            // The keyboard writes on after what is there.
            let held = field.value as? String ?? ""
            guard type.text.hasPrefix(held) else { return nil }
            field.typeText(String(type.text.dropFirst(held.count)))
            return []
        case .saveEdit(let save): return press("send:edit:\(save.comment)", hand)
        case .cancelEdit(let cancel): return press("cancel:edit:\(cancel.comment)", hand)
        case .resolveThread(let resolve): return press("resolve:\(resolve.thread)", hand)
        case .deleteComment(let delete):
            hideKeyboard(hand)
            // A thread has a button, a reply only its swipe.
            if hand.find("delete:\(delete.comment)").exists { return press("delete:\(delete.comment)", hand) }
            let row = hand.find("message:\(delete.comment)")
            guard hand.reach(row) else { return nil }
            row.swipeLeft(velocity: .slow)
            // Not the button of the thread it is in.
            let button = hand.app.buttons.matching(NSPredicate(format: "label == 'Delete' AND NOT identifier BEGINSWITH 'delete:'")).firstMatch
            guard button.waitForExistence(timeout: 2) else { return nil }
            button.tap()
            return []
        case .undoDelete:
            let button = hand.app.buttons["Undo"]
            guard button.exists else { return nil }
            button.tap()
            return []
        case .unknown: return nil
        }
    }
    private func press(_ id: String, _ hand: Hand) -> [String]? {
        let button = hand.find(id)
        return button.exists && button.isEnabled && hand.tap(button) ? [] : nil
    }
    private func hideKeyboard(_ hand: Hand) {
        let button = hand.app.buttons["Hide the keyboard"]
        if button.exists { button.tap() }
        _ = hand.app.keyboards.firstMatch.waitForNonExistence(timeout: 2)
    }

    func performed(_ effect: CommentsEffect, _: CommentsState, _ hand: Hand) {
        switch effect {
        case .deleted(let deleted):
            hand.showsToast(deleted.message, nil)
            hand.wants(hand.app.buttons[deleted.undo], deleted.undo)
        case .toast(let toast): hand.showsToast(toast.message, toast.detail)
        case .unknown: break
        }
    }

    func differences(_ state: CommentsState, _ seen: Tree) {
        seen.want(seen.has("Comments"), "the title")
        seen.says("message", state.message)
        seen.says("passage", state.passage)
        field("new", state.compose, seen)
        if let resolved = state.resolved {
            seen.says("resolved", resolved.label)
            seen.want(seen.byId["resolved"]?.isEnabled == resolved.canToggle, "whether the resolved can be hidden")
        } else { seen.want(seen.byId["resolved"] == nil, "resolved are shown") }
        let threads = state.threads + (state.resolved?.threads ?? [])
        // One that is being changed is a field.
        seen.piece(
            threads.flatMap { $0.open ? ($0.edit == nil ? ["message:\($0.id)"] : []) + $0.replies.filter { $0.edit == nil }.map { "message:\($0.id)" } : ["thread:\($0.id)"] },
            ["thread:", "message:"])
        for thread in threads {
            guard thread.open else {
                let gone = thread.passageGone ? "No longer in the page" : nil
                seen.says("thread:\(thread.id)", [thread.passage, gone, thread.by, thread.when, thread.text, thread.replyCount].compactMap { $0 }.joined(separator: ", "))
                continue
            }
            let passage = seen.byId["passage:\(thread.id)"]?.label
            seen.want(
                thread.passage.map { passage?.contains($0) == true && passage?.contains("No longer in the page") == thread.passageGone } ?? (passage == nil),
                "passage: want \(thread.passage ?? "none") \(thread.passageGone) have \(passage ?? "none")")
            said(thread.id, "\(thread.by), \(thread.when), \(thread.text)", thread.edit, seen)
            for reply in thread.replies { said(reply.id, "\(reply.by), \(reply.when), \(reply.text)", reply.edit, seen) }
            field(thread.id, thread.reply, seen)
            seen.says("resolve:\(thread.id)", thread.resolve)
            seen.says("delete:\(thread.id)", thread.canDelete ? "Delete" : nil)
        }
    }
    private func said(_ id: String, _ words: String, _ edit: CommentsField?, _ seen: Tree) {
        seen.says("message:\(id)", edit == nil ? words : nil)
        field("edit:\(id)", edit, seen)
    }
    private func field(_ id: String, _ field: CommentsField?, _ seen: Tree) {
        let shown = seen.byId["field:\(id)"]
        seen.want(shown?.label == field?.label, "field: want \(field?.label ?? "none") have \(shown?.label ?? "none")")
        // An empty one has its label for a value.
        if let field { seen.want(shown?.value == field.text || (field.text.isEmpty && shown?.value == field.label), "text: want \(field.text) have \(shown?.value ?? "none")") }
        let send = seen.byId["send:\(id)"]
        let wanted = field.flatMap { $0.canSend || $0.busy ? $0 : nil }
        seen.want(send?.label == wanted?.button && send?.isEnabled == wanted.map { !$0.busy }, "send: \(send.map { "\($0.label) \($0.isEnabled)" } ?? "none")")
    }
}
