// The names are those of the TypeScript tests these come from (Sources/LydieLogic/PARITY.md).
import LydieLogic
import XCTest

// Cards of 40 with 10 between, under a header of 44.
private func column(_ id: String, _ cards: String...) -> BoardColumn {
    BoardColumn(id: id, cards: cards.enumerated().map { BoardCard(id: $1, y: 44 + Double($0) * 50, height: 40) })
}
private let board = [column("Todo", "a", "b", "c"), column("Doing", "d"), column("Done")]
private func place(_ x: Double, _ y: Double, _ card: String) -> DropPlace? { dropPlace(board, step: 300, gap: 10, x: x, y: y, card: card) }

final class BoardDropTests: XCTestCase {
    // "the card under a finger, and none beside the cards"
    func testTheCardUnderAFingerAndNoneBesideTheCards() {
        let under = cardAt(board, step: 300, x: 10, y: 100)
        XCTAssertEqual(under?.index, 0)
        XCTAssertEqual(under?.column, "Todo")
        XCTAssertEqual(under?.card.id, "b")
        XCTAssertEqual(cardAt(board, step: 300, x: 310, y: 60)?.card.id, "d")
        XCTAssertNil(cardAt(board, step: 300, x: 10, y: 88))
        XCTAssertNil(cardAt(board, step: 300, x: 700, y: 60))
    }

    // "a drop lands before the first card whose middle is below it, the dragged one aside"
    func testADropLandsBeforeTheFirstCardWhoseMiddleIsBelowItTheDraggedOneAside() {
        XCTAssertEqual(place(10, 0, "d"), DropPlace(column: 0, at: 0, line: 39))
        XCTAssertEqual(place(10, 70, "d"), DropPlace(column: 0, at: 1, line: 89))
        XCTAssertEqual(place(10, 900, "d"), DropPlace(column: 0, at: 3, line: 189))
        // Among b and c only.
        XCTAssertEqual(place(10, 130, "a")?.column, 0)
        XCTAssertEqual(place(10, 130, "a")?.at, 1)
        XCTAssertEqual(place(700, 60, "a"), DropPlace(column: 2, at: 0, line: nil))
        // Past the last column is the last column.
        XCTAssertEqual(place(5000, 60, "a")?.column, 2)
    }
}
