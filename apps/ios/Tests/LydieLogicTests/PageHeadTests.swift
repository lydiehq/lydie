// The names are those of the TypeScript tests these come from (Sources/LydieLogic/PARITY.md).
import LydieLogic
import XCTest

final class PageHeadTests: XCTestCase {
    // "every form the web writes is read, and no drawing's name is shown as text"
    func testEveryFormTheWebWritesIsReadAndNoDrawingsNameIsShownAsText() {
        let glyphs: [String: UInt32] = ["doodle:star": 100, "mingcute:pizza": 200]
        func read(_ icon: String?, size: Double = 20) -> PageIcon? { pageIcon(icon, size: size, glyphs: glyphs, colors: ["gray", "blue"]) }
        for icon in ["🚀", "A", "lucide:pizza", "mingcute:a:b:c"] { XCTAssertEqual(read(" \(icon) "), .text(icon)) }
        for icon in [nil, " ", "doodle:nope", "mingcute:no-such-icon"] { XCTAssertNil(read(icon)) }
        let star = PageIcon.drawing(glyph: 100, color: "gray")
        XCTAssertEqual(read("doodle:star"), star)
        XCTAssertEqual(read("doodle:star:teal"), star)
        XCTAssertEqual(read("doodle:star:blue"), .drawing(glyph: 100, color: "blue"))
        XCTAssertEqual(read("mingcute:pizza:blue"), .drawing(glyph: 200, color: "blue"))
        // Swift only: the finer drawing at the head of a page.
        XCTAssertEqual(read("doodle:star", size: 40), .drawing(glyph: 101, color: "gray"))
        XCTAssertEqual(read("mingcute:pizza", size: 40), .drawing(glyph: 200, color: "gray"))
    }
}
