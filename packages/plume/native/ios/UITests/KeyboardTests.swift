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
        var selected: String?
        // The engine's selection covers what the view's does.
        var agrees: Bool?
        // x, top and bottom of the selection's two ends, and of the caret, on the screen.
        var ends: [Int]?
        var caretAt: [Int]?
        var marks: [String]?
        var texts: [String]?
        var cells: Bool?
        var gridX: Int?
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
            let name = character == " " ? "space" : character == "\u{8}" ? "delete" : String(character)
            let key = { keyboard.keys[name].exists ? keyboard.keys[name] : keyboard.keys[name.uppercased()] }
            if !key().exists {
                // The other plane: "more" is 123 on letters and ABC on numbers.
                keyboard.keys["more"].firstMatch.tap()
            }
            let found = key()
            for _ in 0..<20 where !app.frame.contains(found.frame) { Thread.sleep(forTimeInterval: 0.1) }
            found.tap()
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

    // MARK: Beyond the keys

    private func open(_ mode: String) -> XCUIElement {
        app.terminate()
        app.launchArguments = ["-keyboard", mode]
        app.launch()
        let text = app.textViews.firstMatch
        XCTAssertTrue(text.waitForExistence(timeout: 10))
        _ = app.keyboards.firstMatch.waitForExistence(timeout: 5)
        return text
    }

    private func at(_ x: Int, _ y: Int) -> XCUICoordinate {
        app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: x, dy: y))
    }

    private func item(_ name: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", name)).firstMatch
    }

    func testBackspaceAfterACorrection() { same("i went to teh \u{8}") }
    func testBackspaceTakesARuleBack() {
        start("page")
        type("- ")
        XCTAssertTrue(settled().blocks?.first?.contains("listItem") ?? false)
        type("\u{8}")
        let now = settled()
        XCTAssertEqual(now.blocks, ["paragraph"])
        XCTAssertEqual(now.text, "- ")
        XCTAssertEqual(now.mismatch, "")
    }

    func testPredictionsAfterATableAreNotItsWords() {
        start("after")
        type("qwob")
        let now = settled()
        XCTAssertEqual(now.text, "Qwob")
        let offered = app.keyboards.firstMatch.descendants(matching: .any).allElementsBoundByIndex.map(\.label)
            + app.buttons.allElementsBoundByIndex.map(\.label)
        print("KEYBOARD offered \(offered.filter { $0.count > 1 })")
        XCTAssertFalse(offered.contains { $0.lowercased().hasPrefix("qwobble") }, "\(offered)")
    }

    // A hardware keyboard's keys, as the system delivers them.
    func testShortcuts() {
        let text = open("lines")
        // The simulator drops the first key after a hardware keyboard appears.
        text.typeKey(.rightArrow, modifierFlags: [])
        text.typeKey("a", modifierFlags: .command)
        XCTAssertTrue(settled().selected?.hasPrefix("First") ?? false, "\(settled())")
        at(40, 136).doubleTap()
        let word = settled()
        XCTAssertEqual(word.selected, "First")
        text.typeKey("b", modifierFlags: .command)
        text.typeKey("i", modifierFlags: .command)
        XCTAssertEqual(Set(settled().marks ?? []), ["bold", "italic"])
        text.typeKey("z", modifierFlags: .command)
        XCTAssertEqual(settled().marks, ["bold"])
        text.typeKey("z", modifierFlags: [.command, .shift])
        XCTAssertEqual(Set(settled().marks ?? []), ["bold", "italic"])
        text.typeKey("8", modifierFlags: [.command, .shift])
        let listed = settled()
        XCTAssertTrue(listed.blocks?.first?.contains("bulletList") ?? false, "\(listed)")
        XCTAssertEqual(listed.mismatch, "")
    }

    func testKeysInATable() {
        _ = open("cell")
        let cell = app.textViews.firstMatch
        type("a")
        cell.typeKey(.tab, modifierFlags: [])
        type("b")
        cell.typeKey(.tab, modifierFlags: [])
        type("c")
        XCTAssertEqual(settled().texts?.count, 5, "Tab in the last cell adds a row")
        cell.typeKey(.tab, modifierFlags: .shift)
        cell.typeKey(.tab, modifierFlags: .shift)
        XCTAssertEqual(settled().text.lowercased(), "a")
        cell.typeKey(.downArrow, modifierFlags: .shift)
        XCTAssertEqual(settled().cells, true, "\(settled())")
        type("x")
        let now = settled()
        XCTAssertEqual(now.mismatch, "")
        XCTAssertEqual(now.texts?.map { $0.lowercased() }, ["", "b", "x", "", ""], "\(now)")
    }

    func testHandlesAcrossParagraphs() {
        _ = open("lines")
        at(40, 136).doubleTap()
        let word = settled()
        XCTAssertEqual(word.selected, "First")
        guard let ends = word.ends, ends.count == 6 else { return XCTFail("\(word)") }
        // The end handle's knob is under the line.
        at(ends[3], ends[5] + 4).press(forDuration: 0.4, thenDragTo: at(ends[3] + 40, ends[5] + 75), withVelocity: .slow, thenHoldForDuration: 0.3)
        let wide = settled()
        print("KEYBOARD handles \(wide.selected ?? "") \(wide.ends ?? [])")
        XCTAssertTrue(wide.selected?.hasPrefix("First words here\nSec") ?? false, "\(wide)")
        XCTAssertEqual(wide.agrees, true)
    }

    func testTheEditMenu() {
        let text = open("lines")
        // The simulator drops the first key after a hardware keyboard appears.
        text.typeKey(.rightArrow, modifierFlags: [])
        at(40, 136).doubleTap()
        XCTAssertEqual(settled().selected, "First")
        text.typeKey("b", modifierFlags: .command)
        XCTAssertEqual(settled().marks, ["bold"])
        if !item("Copy").waitForExistence(timeout: 2) { at(40, 136).tap() }
        XCTAssertTrue(item("Copy").waitForExistence(timeout: 3))
        for name in ["Cut", "Copy", "Paste"] { XCTAssertTrue(item(name).exists, name) }
        item("Copy").tap()
        text.typeKey(.downArrow, modifierFlags: .command)
        let end = settled()
        XCTAssertEqual(end.text, "Last words")
        XCTAssertEqual(end.caret, 10)
        at(end.caretAt?[0] ?? 0, ((end.caretAt?[1] ?? 0) + (end.caretAt?[2] ?? 0)) / 2).tap()
        XCTAssertTrue(item("Paste").waitForExistence(timeout: 3))
        item("Paste").tap()
        let pasted = settled()
        XCTAssertEqual(pasted.text, "Last wordsFirst")
        XCTAssertEqual(pasted.marks, ["bold"], "it stays bold")
        XCTAssertEqual(pasted.mismatch, "")
    }

    func testDraggingTheCaretOverAMarker() {
        _ = open("lines")
        at(100, 200).tap()
        let there = settled()
        XCTAssertEqual(there.text, "Item words", "\(there)")
        let y = ((there.caretAt?[1] ?? 0) + (there.caretAt?[2] ?? 0)) / 2
        at(there.caretAt?[0] ?? 0, y).press(forDuration: 0.8, thenDragTo: at(4, y), withVelocity: .slow, thenHoldForDuration: 0.3)
        let now = settled()
        XCTAssertEqual(now.text, "Item words")
        XCTAssertEqual(now.caret, 0)
        XCTAssertEqual(now.engine, 0)
        XCTAssertEqual(now.agrees, true)
    }

    func testTappingADividerAndUnderTheText() {
        _ = open("lines")
        at(100, 340).tap()
        let end = settled()
        XCTAssertEqual(end.text, "Last words")
        XCTAssertEqual(end.caret, 10)
        let last = end.caretAt?[1] ?? 0
        at(200, last - 18).tap()
        let ringed = settled()
        XCTAssertEqual(ringed.length, 1, "\(ringed)")
        type("\u{8}")
        let now = settled()
        XCTAssertFalse(now.blocks?.contains("horizontalRule") ?? true, "\(now)")
        XCTAssertEqual(now.mismatch, "")
    }

    func testAWideTableFollowsTheCaret() {
        _ = open("wide")
        XCTAssertEqual(settled().gridX, 0)
        let cell = app.textViews.firstMatch
        for _ in 0..<5 { cell.typeKey(.tab, modifierFlags: []) }
        type("typed at the end")
        let now = settled()
        XCTAssertGreaterThan(now.gridX ?? 0, 100)
        XCTAssertLessThan(now.caretAt?[0] ?? .max, Int(app.frame.width))
        XCTAssertGreaterThan(now.caretAt?[0] ?? 0, 0)
    }

    func testRotatingWhileTyping() {
        defer { XCUIDevice.shared.orientation = .portrait }
        for mode in ["lines", "cell"] {
            XCUIDevice.shared.orientation = .portrait
            start(mode == "lines" ? "page" : mode)
            type("some words")
            XCUIDevice.shared.orientation = .landscapeLeft
            Thread.sleep(forTimeInterval: 1)
            type(" more")
            let now = settled()
            XCTAssertEqual(now.text.lowercased(), "some words more", mode)
            XCTAssertEqual(now.mismatch, "")
            let bottom = Int(app.keyboards.firstMatch.frame.minY)
            XCTAssertLessThan(now.caretAt?[2] ?? .max, bottom, "\(mode): the caret is over the keyboard")
            XCTAssertGreaterThan(now.caretAt?[1] ?? -1, 0, mode)
        }
    }

    // A finger drawn over the letters. One straight stroke is all a test can draw, so a word whose
    // letters are on a line.
    func testSwipedWord() throws {
        var wanted: String?
        for mode in ["plain", "page", "cell"] {
            start(mode)
            let keyboard = app.keyboards.firstMatch
            let key = { (name: String) in (keyboard.keys[name].exists ? keyboard.keys[name] : keyboard.keys[name.uppercased()]).coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)) }
            key("p").press(forDuration: 0, thenDragTo: key("o"), withVelocity: .slow, thenHoldForDuration: 0)
            key("t").press(forDuration: 0, thenDragTo: key("o"), withVelocity: .default, thenHoldForDuration: 0.05)
            let now = settled()
            print("KEYBOARD swiped \(mode) -> \(now.text.debugDescription) \(now.caret)")
            guard let plain = wanted else {
                wanted = now.text
                try XCTSkipIf(now.text.count < 2, "this simulator does not take a stroke as a word: \(now.text)")
                continue
            }
            XCTAssertEqual(now.text, plain, mode)
            XCTAssertEqual(now.caret, now.engine, mode)
            XCTAssertEqual(now.mismatch, "", mode)
        }
    }

    // Romaji, its marked text and the candidate bar. uitest.sh adds the keyboard.
    func testJapanese() throws {
        defer { englishKeyboard() }
        for mode in ["plain", "page", "cell"] {
            start(mode)
            try japaneseKeyboard()
            for letter in "nihonn" { romaji(letter) }
            XCTAssertEqual(settled().text, "にほん", mode)
            let candidate = app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", "日本")).firstMatch
            XCTAssertTrue(candidate.waitForExistence(timeout: 3), "\(mode): no candidate")
            let picked = candidate.label
            candidate.tap()
            let now = settled()
            print("KEYBOARD japanese \(mode) \(picked) -> \(now.text)")
            XCTAssertEqual(now.text, "日本", mode)
            XCTAssertEqual(now.caret, 2, mode)
            if mode != "plain" {
                XCTAssertEqual(now.engine, 2, mode)
                XCTAssertEqual(now.mismatch, "", mode)
            }
        }
    }

    // A tap on another cell in the middle of a composition: what is marked stays, and nothing follows.
    func testLeavingACellWhileComposing() throws {
        defer { englishKeyboard() }
        start("cell")
        try japaneseKeyboard()
        for letter in "niho" { romaji(letter) }
        let marked = settled()
        XCTAssertEqual(marked.text, "にほ")
        let caret = marked.caretAt ?? [0, 0, 0]
        at(Int(app.frame.width * 0.75), (caret[1] + caret[2]) / 2).tap()
        let left = settled()
        XCTAssertEqual(left.texts, ["にほ", "", ""], "\(left)")
        for letter in "ka" { romaji(letter) }
        let now = settled()
        XCTAssertEqual(now.texts, ["にほ", "か", ""], "\(now)")
        XCTAssertEqual(now.mismatch, "")
    }

    private func japaneseKeyboard() throws {
        let next = app.buttons["Next keyboard"].firstMatch
        try XCTSkipUnless(next.waitForExistence(timeout: 3), "one keyboard only")
        let long = app.keyboards.keys["ー"]
        for _ in 0..<4 where !long.exists {
            next.tap()
            _ = long.waitForExistence(timeout: 2)
        }
    }

    // Some simulators draw the keys of this keyboard in capitals.
    private func romaji(_ letter: Character) {
        app.keyboards.keys.matching(NSPredicate(format: "label ==[c] %@", String(letter))).firstMatch.tap()
    }

    // The keyboard last used is the one every later test would get.
    private func englishKeyboard() {
        let long = app.keyboards.keys["ー"]
        for _ in 0..<4 where long.exists {
            app.buttons["Next keyboard"].firstMatch.tap()
            _ = long.waitForNonExistence(timeout: 2)
        }
    }
}
