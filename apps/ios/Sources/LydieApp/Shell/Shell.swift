import LydieContracts
import LydieCore
import LydieLogic
import SwiftUI
import UIKit

// What screens ask of the phone, done one way: where to go, what to put over it, what to say. A screen's
// switch over its Effects is all that calls these.
@MainActor @Observable
final class Shell {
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
    var sheets: [SheetRoute] = [] {
        didSet {
            guard sheets.count != oldValue.count else { return }
            // The toast moves to what is on top now. A finger on the one below is not heard of again.
            changeToasts {
                if sheets.count > oldValue.count { $0.raise($1) }
                $0.release($1)
            }
        }
    }
    var question: Question?
    var nameQuestion: NameQuestion?
    // What was just done, or could not be (LydieLogic, `ToastQueue`).
    private var toasts = ToastQueue<() -> Void>()
    @ObservationIgnored private var toastTimer: Task<Void, Never>?
    @ObservationIgnored private var readerObserver: (any NSObjectProtocol)?
    // What was chosen from rows (Shell/RowMenus.swift).
    @ObservationIgnored let choices = RowChoices()
    // The menu a page was last trashed from: the page closes before it has said so, and before a refused Undo has.
    @ObservationIgnored var leaving: Opened<PageMenu>?

    init(source: ScreenSource) {
        self.source = source
        toasts.setReader(UIAccessibility.isVoiceOverRunning, CACurrentMediaTimeMs())
        readerObserver = NotificationCenter.default.addObserver(forName: UIAccessibility.voiceOverStatusDidChangeNotification, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.changeToasts { $0.setReader(UIAccessibility.isVoiceOverRunning, $1) } }
        }
    }
    deinit { if let readerObserver { NotificationCenter.default.removeObserver(readerObserver) } }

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

    func say(_ style: LydieToastStyle, _ message: String, detail: String? = nil, button: String? = nil, lasts: Int? = nil, key: String? = nil, action: (() -> Void)? = nil) {
        let kind: ToastKind = switch style {
        case .error: .error
        case .success: .success
        default: .info
        }
        changeToasts { $0.show(ToastInput(message: message, detail: detail, kind: kind, button: button, action: action, lasts: lasts.map(Double.init), key: key), $1) }
        UIAccessibility.post(notification: .announcement, argument: [message, detail].compactMap { $0 }.joined(separator: ". "))
    }
    var toast: Toast<() -> Void>? { toasts.shown }
    // `thrown`: a finger has taken it off the screen already.
    func hideToast(_ id: Int, thrown: Bool = false) { changeToasts { $0.dismiss(id, atOnce: thrown, $1) } }
    // Its button was pressed.
    func tookToast(_ id: Int) { changeToasts { $0.act(id, $1) } }
    // While a finger is on it, its time stands still.
    func holdToast(_ isHeld: Bool) { changeToasts { if isHeld { $0.hold($1) } else { $0.release($1) } } }
    // Another workspace opened: it was about the one before.
    func clearToasts() { changeToasts { $0.clear($1) } }

    private func changeToasts(_ change: (inout ToastQueue<() -> Void>, _ now: Double) -> Void) {
        change(&toasts, CACurrentMediaTimeMs())
        toastTimer?.cancel()
        guard let next = toasts.nextAt else { return }
        toastTimer = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(max(0, next - CACurrentMediaTimeMs())))
            if !Task.isCancelled { self?.changeToasts { $0.pass($1) } }
        }
    }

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
