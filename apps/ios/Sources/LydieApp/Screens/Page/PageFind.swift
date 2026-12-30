import PlumeKit
import UIKit

// Find in the page, in the system's own bar. The engine finds, and marks what it found.
@MainActor
final class PageFind: NSObject, UIFindInteractionDelegate {
    private unowned let text: PageText
    private var interaction: UIFindInteraction!
    private var session: Session?

    init(_ text: PageText) {
        self.text = text
        super.init()
        interaction = UIFindInteraction(sessionDelegate: self)
        text.surface.addInteraction(interaction)
    }

    func show() { interaction.presentFindNavigator(showingReplace: false) }

    func told(_ status: FindStatus?) {
        guard let session else { return }
        session.found = status
        interaction.updateResultCount()
    }

    func findInteraction(_: UIFindInteraction, sessionFor _: UIView) -> UIFindSession? {
        let session = Session { [weak text] in text?.editor.find($0) }
        self.session = session
        return session
    }
    func findInteraction(_: UIFindInteraction, didEnd _: UIFindSession) {
        session = nil
        // The match it ended on stays selected.
        text.editor.find(["close": true, "select": true])
    }

    private final class Session: UIFindSession {
        private let ask: ([String: Any]) -> Void
        var found: FindStatus?
        init(ask: @escaping ([String: Any]) -> Void) { self.ask = ask }

        override var resultCount: Int { found?.count ?? 0 }
        override var highlightedResultIndex: Int { found.map { $0.count > 0 ? $0.current : NSNotFound } ?? NSNotFound }
        override var supportsReplacement: Bool { false }
        override func performSearch(query: String, options _: UITextSearchOptions?) { ask(["query": query]) }
        override func highlightNextResult(in direction: UITextStorageDirection) { ask(["step": direction == .forward ? 1 : -1]) }
        override func invalidateFoundResults() { ask(["query": ""]) }
    }
}
