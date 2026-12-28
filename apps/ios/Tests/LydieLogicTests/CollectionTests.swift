// apps/mobile/src/core/collection-layout.test.ts, collection-table.test.ts and collection-chart.test.ts. Each test
// has the name of the one it is.
import LydieLogic
import XCTest

final class CollectionTests: XCTestCase {
    // "what is on screen follows from the scroll offset"
    func testWhatIsOnScreenFollowsFromTheScrollOffset() {
        let offsets = listOffsets([.group, .row, .row, .row], row: 50, group: 30)
        XCTAssertEqual(offsets, [0, 30, 80, 130, 180])
        XCTAssertEqual(itemsOnScreen(offsets, top: 0, height: 60), 0..<2)
        // The second row, half gone, and the last.
        XCTAssertEqual(itemsOnScreen(offsets, top: 100, height: 500), 2..<4)
        // Below the end (the list bounces), and still under the page's head.
        XCTAssertEqual(itemsOnScreen(offsets, top: 400, height: 60), 3..<4)
        XCTAssertEqual(itemsOnScreen(offsets, top: -40, height: 60), 0..<1)
        XCTAssertEqual(itemsOnScreen(offsets, top: -90, height: 60), 0..<0)
        XCTAssertEqual(itemsOnScreen([0], top: 0, height: 60), 0..<0)
    }

    // "the columns of a board that are read reach the one a swipe ends on"
    func testTheColumnsOfABoardThatAreReadReachTheOneASwipeEndsOn() {
        XCTAssertEqual([0, 20, 160, 322, 600].map { columnAt($0, step: 322) }, [0, 0, 1, 1, 2])
    }

    // "the cards on screen are those measured there, also when half of one is"
    func testTheCardsOnScreenAreThoseMeasuredThereAlsoWhenHalfOfOneIs() {
        let places = [
            "a": CardPlace(y: 44, height: 60), "b": CardPlace(y: 112, height: 100), "c": CardPlace(y: 220, height: 60), "gone": CardPlace(y: 44, height: 60),
        ]
        XCTAssertEqual(cardsOnScreen(["a", "b", "c", "new"], places, top: 110, height: 105), ["b"])
        XCTAssertEqual(cardsOnScreen(["a", "b", "c", "new"], places, top: 100, height: 130), ["a", "b", "c"])
        // The board is still below the screen.
        XCTAssertEqual(cardsOnScreen(["a", "b"], places, top: -900, height: 844), [])
    }

    // "the title leaves room for a column at any width it was given on the desktop"
    func testTheTitleLeavesRoomForAColumnAtAnyWidthItWasGivenOnTheDesktop() {
        let table = tableColumns(titleWidth: 600, columns: [(.other, 900), (.checkbox, nil)], screen: 400, fontScale: 1)
        XCTAssertEqual(table, TableColumns(title: 208, widths: [280, 88], offsets: [0, 280, 368]))
    }

    // "a table of titles alone fills the screen"
    func testATableOfTitlesAloneFillsTheScreen() {
        XCTAssertEqual(tableColumns(titleWidth: 0, columns: [], screen: 400, fontScale: 1), TableColumns(title: 400, widths: [], offsets: [0]))
    }

    // Swift only: the desktop's own width counts as none, and large text stops widening at half as much again.
    func testAWidthNobodySetIsThePhonesOwn() {
        let columns: [(type: ColumnType, width: Double?)] = [(.checkbox, 180), (.number, nil), (.other, 200)]
        XCTAssertEqual(tableColumns(titleWidth: 0, columns: columns, screen: 1000, fontScale: 1).widths, [88, 108, 200])
        XCTAssertEqual(tableColumns(titleWidth: 0, columns: columns, screen: 1000, fontScale: 3).widths, [132, 162, 300])
    }

    // "a long line keeps its peak"
    func testALongLineKeepsItsPeak() {
        let values = (0..<1000).map { $0 == 501 ? 90.0 : Double($0 % 3) }
        let kept = thinned(values, most: 100)
        XCTAssertLessThanOrEqual(kept.count, 100)
        XCTAssertTrue(kept.contains(501))
        XCTAssertEqual(kept.last, 999)
        XCTAssertEqual(kept, Array(Set(kept)).sorted())
    }

    // Swift only: the TypeScript has no test of it.
    func testALongDrawingIsToldByItsEndsAndItsExtremes() {
        let marks = [3.0, 9, 1, 4].map { ChartMark(label: "d\(Int($0))", text: "\(Int($0))", value: $0) }
        XCTAssertEqual(spokenMarks(marks), "d3: 3, d9: 9, d1: 1, d4: 4")
        let long = [ChartMark](repeating: ChartMark(label: "x", text: "5", value: 5), count: 10)
        XCTAssertEqual(spokenMarks(marks + long), "14 points, first d3: 3, lowest d1: 1, highest d9: 9, last x: 5")
    }
}
