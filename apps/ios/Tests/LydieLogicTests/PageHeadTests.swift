// apps/mobile/src/core/page-cover.test.ts and page-icon.test.ts. Each test has the name of the one it is.
import LydieLogic
import XCTest

final class PageHeadTests: XCTestCase {
    // "every form the web writes is read": as State says it; what is no cover never leaves the core.
    func testEveryFormTheWebWritesIsRead() {
        func read(_ fill: String) -> CoverFill? { coverFill(fill, colors: ["blue": 0x2b7fffff], gradients: ["dusk"]) }
        XCTAssertEqual(read("blue"), .color(0x2b7fffff))
        XCTAssertEqual(read("#e8d5c4"), .color(0xe8d5c4ff))
        XCTAssertEqual(read("gradient:dusk"), .gradient("dusk"))
        // Swift only: React Native reads the short form itself.
        XCTAssertEqual(read("#abc"), .color(0xaabbccff))
        XCTAssertNil(read("gradient:later"))
        XCTAssertNil(read("constructor"))
    }

    // "a cover fills its box around its focus"
    func testACoverFillsItsBoxAroundItsFocus() {
        XCTAssertEqual(
            placeCover(imageWidth: 800, imageHeight: 1000, boxWidth: 400, boxHeight: 160, position: 25), CoverPlace(width: 400, height: 500, left: 0, top: -85))
        XCTAssertEqual(
            placeCover(imageWidth: 1600, imageHeight: 320, boxWidth: 400, boxHeight: 160, position: 25), CoverPlace(width: 800, height: 160, left: -200, top: 0))
    }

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
