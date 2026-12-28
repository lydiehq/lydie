import LydieContracts
import SwiftUI
import UIKit

// What screens ask of the phone, done one way: where to go, what to put over it, what to say. A screen's
// switch over its Effects is all that calls these.
@MainActor @Observable
final class Shell {
    struct Toast: Equatable, Identifiable {
        let id = UUID()
        var style = LydieToastStyle.info
        var message: String
        var detail: String?
        var button: String?
        var action: (() -> Void)?
        static func == (a: Toast, b: Toast) -> Bool { a.id == b.id }
    }
    struct Question: Identifiable {
        let id = UUID()
        let message: String
        let detail: String?
        let confirm: String
        let isDestructive: Bool
        let answer: (Bool) -> Void
    }
    struct NameQuestion: Identifiable {
        let id = UUID()
        let title: String
        let answer: (String) -> Void
    }

    let source: ScreenSource
    var path: [Route] = []
    // What the app was opened for, until Home does it.
    var errand: Arrival?
    // One over the other.
    var sheets: [SheetRoute] = []
    var question: Question?
    var nameQuestion: NameQuestion?
    private(set) var toast: Toast?
    // The menu of each row on screen (Shell/RowMenus.swift).
    @ObservationIgnored let menus = RowMenus()

    init(source: ScreenSource) { self.source = source }

    func open(page: String, isNew: Bool = false) {
        sheets = []
        path.append(.page(id: page, isNew: isNew))
    }
    func go(_ route: Route) {
        sheets = []
        path.append(route)
    }
    // Back to a page that is open below, else to it from here.
    func goUp(to page: String) {
        sheets = []
        if let at = path.lastIndex(where: { $0.pageId == page }) { path.removeLast(path.count - at - 1) } else { path.append(.page(id: page, isNew: false)) }
    }
    // The page is no more, by something that was done here.
    func close(page: String) { if path.last?.pageId == page { path.removeLast() } }

    func open(address: String, failed: String) {
        guard let url = URL(string: address) else { return say(.error, failed) }
        // A recording ends in this app.
        guard !source.isRecording else { return }
        UIApplication.shared.open(url) { [weak self] isOpen in if !isOpen { self?.say(.error, failed) } }
    }
    // What was tapped in a page's text.
    func follow(_ text: PageText, _ type: String, _ attrs: JSONValue) async {
        struct Ask: Encodable { let text: Int, type: String, attrs: JSONValue }
        struct Goes: Decodable { let kind: String, url: String?, id: String? }
        let goes = try? await text.core.call("followLink", Ask(text: text.number, type: type, attrs: attrs), as: Goes.self)
        if let url = goes?.url { open(address: url, failed: "Could not open the link") } else if let page = goes?.id { open(page: page) } else {
            UINotificationFeedbackGenerator().notificationOccurred(.warning)
        }
    }

    func present(_ sheet: SheetRoute) { sheets.append(sheet) }
    func dismissSheet() { if !sheets.isEmpty { sheets.removeLast() } }

    func ask(_ message: String, detail: String?, confirm: String, isDestructive: Bool, answer: @escaping (Bool) -> Void) {
        // Whoever asked before still waits.
        question?.answer(false)
        var isAnswered = false
        question = Question(message: message, detail: detail, confirm: confirm, isDestructive: isDestructive) { yes in
            guard !isAnswered else { return }
            isAnswered = true
            answer(yes)
        }
    }

    func say(_ style: LydieToastStyle, _ message: String, detail: String? = nil, button: String? = nil, action: (() -> Void)? = nil) {
        let next = Toast(style: style, message: message, detail: detail, button: button, action: action)
        toast = next
        UIAccessibility.post(notification: .announcement, argument: [message, detail].compactMap { $0 }.joined(separator: ". "))
        Task {
            try? await Task.sleep(for: .seconds(button == nil ? 4 : 6))
            if toast == next { toast = nil }
        }
    }
    func hideToast() { toast = nil }

    func feel(_ style: LydieHapticStyle) {
        switch style {
        case .selection, .unknown: UISelectionFeedbackGenerator().selectionChanged()
        case .light: UIImpactFeedbackGenerator(style: .light).impactOccurred()
        case .success: UINotificationFeedbackGenerator().notificationOccurred(.success)
        }
    }

    func copy(_ text: String, copied: String) {
        UIPasteboard.general.string = text
        say(.success, copied)
    }
}
