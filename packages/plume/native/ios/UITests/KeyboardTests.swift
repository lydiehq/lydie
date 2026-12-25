import XCTest

// Types on the simulator's own keyboard, key by key, so autocorrection, smart punctuation and
// predictions are iOS's. Each test types the same into a plain UITextView and into the editor
// (a page, and a table's cell): text and caret must end the same. Run by uitest.sh.
final class KeyboardTests: XCTestCase {
    private struct Held: Decodable, Equatable {
        var text: String
        var caret: Int
        var length: Int
        var engine: Int?
        var mismatch: String?
        var blocks: [String]?
        var scrolled: Int?
        var presses: Int?
    }

    private var app = XCUIApplication(bundleIdentifier: "co.lydie.plume.proof")

    private func start(_ mode: String) {
        app.terminate()
        app.launchArguments = ["-keyboard", mode]
        app.launch()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 10), "no software keyboard")
        // The swipe-to-type introduction, on a simulator that never showed a keyboard.
        let tip = app.buttons["Continue"]
        if tip.exists { tip.tap() }
    }

    private func held() -> Held {
        let label = app.staticTexts["state"].label
        return (try? JSONDecoder().decode(Held.self, from: Data(label.utf8))) ?? Held(text: "unreadable \(label)", caret: -1, length: 0)
    }

    // The state once it has been the same for a while.
    private func settled() -> Held {
        var last = held()
        var same = 0
        for _ in 0..<40 {
            Thread.sleep(forTimeInterval: 0.1)
            let next = held()
            same = next == last ? same + 1 : 0
            last = next
            if same >= 4 { break }
        }
        return last
    }

    private func type(_ text: String) {
        let keyboard = app.keyboards.firstMatch
        for character in text {
            let name = character == " " ? "space" : String(character)
            let key = { keyboard.keys[name].exists ? keyboard.keys[name] : keyboard.keys[name.uppercased()] }
            if !key().exists {
                // The other plane: "more" is 123 on letters and ABC on numbers.
                keyboard.keys["more"].firstMatch.tap()
            }
            key().tap()
        }
    }

    private func same(_ text: String, modes: [String] = ["page", "cell"], pick: String? = nil) {
        var wanted: Held?
        for mode in ["plain"] + modes {
            start(mode)
            type(text)
            if let pick {
                let prediction = app.buttons.matching(NSPredicate(format: "label ==[c] %@", pick)).firstMatch
                guard prediction.waitForExistence(timeout: 3) else { 
                    return XCTFail("\(mode): no prediction \(pick)")
                }
                prediction.tap()
            }
            let now = settled()
            print("KEYBOARD \(mode) \(text.debugDescription) -> \(now)")
            guard let plain = wanted else {
                print("KEYBOARD what UIKit did:\n\(app.staticTexts["trace"].label)\nKEYBOARD end")
                wanted = now
                continue
            }
            XCTAssertEqual(now.text, plain.text, "\(mode): text")
            XCTAssertEqual(now.caret, plain.caret, "\(mode): caret")
            XCTAssertEqual(now.engine, plain.caret, "\(mode): the engine's caret")
            XCTAssertEqual(now.mismatch, "", "\(mode): the view and the engine")
        }
    }

    func testMisspeltWord() { same("i went to teh shop ") }
    func testIm() { same("so im here ") }
    func testDont() { same("i dont know ") }
    func testApostropheTyped() { same("so i'm here ") }
    func testQuotes() { same("so \"yes\" and ") }
    func testDash() { same("so -- and ") }
    func testDoubleSpacePeriod() { same("i dont  ") }
    func testPrediction() { same("tomorr", pick: "tomorrow") }

    // iOS writes the grey rest of a word it predicts into the text itself. It is no one's text until
    // it is taken: neither the page nor the engine may have it.
    func testAWordBeingTypedHasNothingMore() {
        for mode in ["page", "cell"] {
            start(mode)
            type("tomorr")
            let now = settled()
            print("KEYBOARD \(mode) unfinished -> \(now)")
            XCTAssertEqual(now.text, "Tomorr", mode)
            XCTAssertEqual(now.caret, 6, mode)
            XCTAssertEqual(now.engine, 6, mode)
        }
    }

    // The page's head lies beside the text view, not in it: a drag on it scrolls the text all the same,
    // and lets go of what it started on.
    func testADragOnTheHeadScrollsTheText() {
        app.terminate()
        app.launchArguments = ["-keyboard", "head"]
        app.launch()
        let property = app.buttons["Property"]
        XCTAssertTrue(property.waitForExistence(timeout: 10))
        property.tap()
        XCTAssertEqual(settled().presses, 1, "a tap on the head still presses")
        let at = property.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.7))
        // Short enough to end on the button it began on.
        at.press(forDuration: 0.05, thenDragTo: at.withOffset(CGVector(dx: 0, dy: -30)), withVelocity: .slow, thenHoldForDuration: 0.2)
        let short = settled()
        XCTAssertGreaterThan(short.scrolled ?? 0, 5)
        XCTAssertEqual(short.presses, 1, "the drag let go of the button")
        let bar = app.buttons["Bar"].coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
        bar.press(forDuration: 0.05, thenDragTo: bar.withOffset(CGVector(dx: 0, dy: -100)), withVelocity: .slow, thenHoldForDuration: 0.2)
        XCTAssertEqual(settled().scrolled, short.scrolled, "a drag on the bar is not the text's")
        let text = app.textViews.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.7))
        text.press(forDuration: 0.05, thenDragTo: text.withOffset(CGVector(dx: 0, dy: -120)), withVelocity: .fast, thenHoldForDuration: 0)
        let far = settled()
        XCTAssertGreaterThan(far.scrolled ?? 0, (short.scrolled ?? 0) + 50, "a drag on the text scrolls as before")
        print("KEYBOARD head \(short.scrolled ?? -1) \(short.presses ?? -1) far \(far.scrolled ?? -1)")
    }

    // Input rules see what smart punctuation left.
    private func rule(_ text: String, makes block: String) {
        start("page")
        type(text)
        let now = settled()
        print("KEYBOARD rule \(text.debugDescription) -> \(now)")
        XCTAssertTrue(now.blocks?.contains { $0.contains(block) } ?? false, "\(now)")
        XCTAssertEqual(now.mismatch, "")
        XCTAssertEqual(now.caret, now.engine)
    }

    func testThreeHyphensMakeADivider() { rule("---", makes: "horizontalRule") }
    func testAQuotationMarkMakesAQuote() { rule("\" ", makes: "blockquote") }
}
