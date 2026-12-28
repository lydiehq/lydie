// apps/mobile/src/core/tree-drag.test.ts and home.test.ts. Each test has the name of the one it is.
import LydieLogic
import XCTest

private let favorites = TreeSection(id: "favorites", isTree: false, canArrange: false)
private let t1 = TreeSection(id: "t1", isTree: true, canArrange: true)
private let own = TreeSection(id: "private", isTree: true, canArrange: true)
private let shared = TreeSection(id: "shared", isTree: true, canArrange: false)

private func page(_ id: String, in section: TreeSection, _ depth: Int = 0, _ parent: String? = nil, key: String? = nil) -> TreeItem {
    TreeItem(key: key ?? id, section: section, kind: .page(TreePage(id: id, depth: depth, parent: parent)))
}
private func heading(_ section: TreeSection) -> TreeItem { TreeItem(key: "section:\(section.id)", section: section, kind: .heading) }

// 40 each, from the top.
private let items = [
    heading(favorites),  // 0
    page("b", in: favorites, key: "favorite:b"),  // 40
    heading(t1),  // 80
    page("a", in: t1),  // 120
    page("a1", in: t1, 1, "a"),  // 160
    page("a2", in: t1, 1, "a"),  // 200
    page("deep", in: t1, 2, "a2"),  // 240
    page("b", in: t1),  // 280
    TreeItem(key: "more:t1", section: t1, kind: .more(depth: 0)),  // 320
    heading(own),  // 360
    TreeItem(key: "empty:private", section: own, kind: .empty),  // 400
    heading(shared),  // 440
    page("s", in: shared),  // 480
    page("under", in: shared, 1, "s"),  // 520
]
private func spots(_ items: [TreeItem]) -> [String: Spot] {
    Dictionary(uniqueKeysWithValues: items.enumerated().map { ($1.key, Spot(y: Double($0) * 40, height: 40)) })
}
private func drop(_ id: String, _ y: Double, _ deeper: Int = 0) -> TreeDrop? { treeDrop(items, spots(items), id: id, y: y, deeper: deeper) }

final class TreeDragTests: XCTestCase {
    // "a page lands before, in or after the row under the finger"
    func testAPageLandsBeforeInOrAfterTheRowUnderTheFinger() {
        XCTAssertEqual(drop("b", 165), TreeDrop(parent: "a", before: "a1", section: "t1", mark: .line(key: "a1", edge: .top, depth: 1)))
        XCTAssertEqual(drop("b", 180), TreeDrop(parent: "a1", section: "t1", mark: .into(id: "a1")))
        XCTAssertEqual(drop("b", 195, 1), TreeDrop(parent: "a", after: "a1", section: "t1", mark: .line(key: "a1", edge: .bottom, depth: 1)))
        // Under a row whose pages show: the first of them.
        XCTAssertEqual(drop("b", 155), TreeDrop(parent: "a", before: "a1", section: "t1", mark: .line(key: "a", edge: .bottom, depth: 1)))
    }

    // "after the last of a level the finger's place to the side says how deep"
    func testAfterTheLastOfALevelTheFingersPlaceToTheSideSaysHowDeep() {
        func at(_ depth: Int) -> TreeDrop.Mark { .line(key: "deep", edge: .bottom, depth: depth) }
        XCTAssertEqual(drop("s", 275, 2), TreeDrop(parent: "a2", after: "deep", section: "t1", mark: at(2)))
        XCTAssertEqual(drop("s", 275, 1), TreeDrop(parent: "a", after: "a2", section: "t1", mark: at(1)))
        XCTAssertEqual(drop("s", 275, 0), TreeDrop(parent: nil, after: "a", section: "t1", mark: at(0)))
        XCTAssertEqual(drop("s", 275, -3), TreeDrop(parent: nil, after: "a", section: "t1", mark: at(0)))
    }

    // "sections take pages at their top, but not another person's"
    func testSectionsTakePagesAtTheirTopButNotAnotherPersons() {
        let top = drop("b", 90)
        XCTAssertEqual([top?.parent, top?.before, top?.section], [nil, "a", "t1"])
        XCTAssertEqual(drop("b", 370), TreeDrop(parent: nil, section: "private", mark: .line(key: "section:private", edge: .bottom, depth: 0)))
        let empty = drop("b", 410)
        XCTAssertEqual([empty?.parent, empty?.section], [nil, "private"])
        XCTAssertEqual(drop("s", 330), TreeDrop(parent: nil, after: "b", section: "t1", mark: .line(key: "more:t1", edge: .bottom, depth: 0)))
        XCTAssertNil(drop("b", 450))
        XCTAssertNil(drop("b", 485))
        let into = drop("b", 500)
        XCTAssertEqual([into?.parent, into?.section], ["s", "shared"])
        XCTAssertNil(drop("b", 50))
    }

    // "where it is, and in itself, is no place to go"
    func testWhereItIsAndInItselfIsNoPlaceToGo() {
        for (id, y) in [("a", 90.0), ("a", 130), ("a", 260), ("a", 285), ("b", 330), ("a2", 195), ("a1", 205)] {
            XCTAssertNil(drop(id, y), "\(id) at \(y)")
        }
        // Out of its parent, to right under it.
        XCTAssertEqual(drop("a2", 195, -1), TreeDrop(parent: nil, after: "a", section: "t1", mark: .line(key: "a1", edge: .bottom, depth: 0)))
    }

    // "a page carries what is in it, and a favorite is not the page's place"
    func testAPageCarriesWhatIsInItAndAFavoriteIsNotThePagesPlace() {
        XCTAssertEqual(subtreeIn(items, "a"), ["a", "a1", "a2", "deep"])
        XCTAssertEqual(subtreeIn(items, "b"), ["b"])
        XCTAssertEqual(rowIn(items, "b")?.section.id, "t1")
        XCTAssertNil(rowIn(items, "favorite:b"))
    }

    // "the list of the notes on this phone has no headings"
    func testTheListOfTheNotesOnThisPhoneHasNoHeadings() {
        let notes = TreeSection(id: "documents", isTree: true, canArrange: true)
        let plain = [page("a", in: notes), page("b", in: notes)]
        let first = treeDrop(plain, spots(plain), id: "b", y: 5, deeper: 0)
        XCTAssertEqual([first?.parent, first?.before], [nil, "a"])
        let last = treeDrop(plain, spots(plain), id: "a", y: 900, deeper: 0)
        XCTAssertEqual([last?.parent, last?.after], [nil, "b"])
    }

    // home.test.ts: "a drag finds each page's parent in what Home shows, and a favorite is not its place"
    func testADragFindsEachPagesParentInWhatHomeShowsAndAFavoriteIsNotItsPlace() {
        func section(_ id: String, _ kind: ListedSection.Kind, _ entries: [ListedSection.Entry]) -> ListedSection {
            ListedSection(id: id, kind: kind, hasTitle: true, hasMessage: false, canArrange: true, entries: entries)
        }
        let items = treeItems([
            section("favorites", .favorites, [.page(id: "b", depth: 0)]),
            section(
                "t1", .pages,
                [.page(id: "a", depth: 0), .page(id: "b", depth: 1), .page(id: "c", depth: 2), .more(id: "more:a", depth: 1), .page(id: "d", depth: 0)]),
        ])
        for (id, parent) in [("a", nil), ("b", "a"), ("c", "b"), ("d", nil)] as [(String, String?)] {
            XCTAssertEqual(rowIn(items, id)?.section.id, "t1")
            XCTAssertEqual(rowIn(items, id)?.page.parent, parent, id)
        }
        XCTAssertEqual(Set(items.map(\.key)).count, items.count)
    }
}
