// The names are those of the TypeScript tests these come from (Sources/LydieLogic/PARITY.md).
import LydieLogic
import XCTest

private struct Setup {
    var toasts = ToastQueue<String>()
    var now = 0.0

    mutating func pass(_ ms: Double) {
        now += ms
        toasts.pass(now)
    }
    mutating func show(_ message: String, _ kind: ToastKind = .info) { toasts.show(ToastInput(message: message, kind: kind), now) }
    // `action`: what its button would do.
    mutating func undo(_ action: String = "undo") { toasts.show(ToastInput(message: "Moved to trash", button: "Undo", action: action), now) }
    var words: [String?] { [toasts.shown?.said.message, toasts.leaving?.said.message] }
}

final class ToastTests: XCTestCase {
    // "a toast shows for a while, fades and is gone, without its action being run"
    func testAToastShowsForAWhileFadesAndIsGoneWithoutItsActionBeingRun() {
        var it = Setup()
        it.undo()
        it.pass(5_999)
        XCTAssertEqual(it.words, ["Moved to trash", nil])
        it.pass(1)
        XCTAssertEqual(it.words, [nil, "Moved to trash"])
        it.pass(toastExitMs)
        XCTAssertEqual(it.words, [nil, nil])
        // The queue has no way to run an action.
        XCTAssertNil(it.toasts.nextAt)
    }

    // "a newer one takes its place, and has its whole time"
    func testANewerOneTakesItsPlaceAndHasItsWholeTime() {
        var it = Setup()
        it.show("Link copied")
        it.pass(3_900)
        it.show("Could not move the page", .error)
        XCTAssertEqual(it.words, ["Could not move the page", "Link copied"])
        it.pass(5_999)
        XCTAssertEqual(it.words, ["Could not move the page", nil])
        it.pass(1)
        XCTAssertEqual(it.words, [nil, "Could not move the page"])
    }

    // "the same message again starts its time over, stays the same toast and undoes the newest"
    func testTheSameMessageAgainStartsItsTimeOverStaysTheSameToastAndUndoesTheNewest() {
        var it = Setup()
        it.undo("first")
        let id = it.toasts.shown?.id
        it.pass(5_000)
        it.undo("second")
        XCTAssertEqual(it.toasts.shown?.id, id)
        XCTAssertEqual(it.toasts.shown?.repeats, 1)
        it.pass(5_000)
        XCTAssertEqual(it.words, ["Moved to trash", nil])
        XCTAssertEqual(it.toasts.shown?.said.action, "second")
    }

    // Of the phone's own: rows can be trashed one after the other, each with a way back.
    func testUndoOfTheLastBringsTheOneBeforeWithItsOwn() {
        var it = Setup()
        func trashed(_ page: String) { it.toasts.show(ToastInput(message: "Moved “\(page)” to trash", button: "Undo", action: page, key: "trashed \(page)"), it.now) }
        func undo() -> String? {
            let said = it.toasts.shown
            if let said { it.toasts.act(said.id, it.now) }
            return said?.said.action
        }
        trashed("Packing")
        it.pass(3_000)
        trashed("Trip")
        it.pass(3_000)
        trashed("Tent")
        XCTAssertEqual(it.toasts.shown?.said.message, "Moved “Tent” to trash")
        XCTAssertEqual(undo(), "Tent")
        XCTAssertEqual(it.toasts.shown?.said.message, "Moved “Trip” to trash")
        // It has its whole time again.
        it.pass(5_999)
        XCTAssertEqual(undo(), "Trip")
        XCTAssertEqual(undo(), "Packing")
        XCTAssertNil(it.toasts.shown)
    }
    func testOneThatIsLetGoTakesThoseBeforeItAlong() {
        for ending in 0..<3 {
            var it = Setup()
            for page in ["Packing", "Trip"] { it.toasts.show(ToastInput(message: "Moved “\(page)” to trash", button: "Undo", action: page, key: page), it.now) }
            switch ending {
            case 0: it.pass(6_000)
            case 1: it.toasts.dismiss(it.toasts.shown!.id, it.now)
            default: it.toasts.clear(it.now)
            }
            XCTAssertNil(it.toasts.shown)
            it.toasts.show(ToastInput(message: "Moved", button: "Undo", action: "move", key: "moved"), it.now)
            it.toasts.act(it.toasts.shown!.id, it.now)
            XCTAssertNil(it.toasts.shown)
        }
    }

    // "its time stands still under a finger, and goes on from there"
    func testItsTimeStandsStillUnderAFingerAndGoesOnFromThere() {
        var it = Setup()
        it.undo()
        it.pass(4_000)
        it.toasts.hold(it.now)
        it.pass(60_000)
        XCTAssertEqual(it.words, ["Moved to trash", nil])
        it.toasts.release(it.now)
        it.pass(1_999)
        XCTAssertEqual(it.words, ["Moved to trash", nil])
        it.pass(1)
        XCTAssertEqual(it.words, [nil, "Moved to trash"])
    }

    // "a swiped one is gone at once; an old one's end does not touch the newer"
    func testASwipedOneIsGoneAtOnceAnOldOnesEndDoesNotTouchTheNewer() throws {
        var it = Setup()
        it.undo()
        let id = try XCTUnwrap(it.toasts.shown?.id)
        it.toasts.hold(it.now)
        it.toasts.dismiss(id, atOnce: true, it.now)
        XCTAssertEqual(it.words, [nil, nil])
        it.show("Link copied")
        it.toasts.dismiss(id, it.now)
        XCTAssertEqual(it.words, ["Link copied", nil])
        // The finger that held the old one does not hold this one.
        it.pass(4_000)
        XCTAssertEqual(it.words, [nil, "Link copied"])
    }

    // "with a screen reader there is time to reach the action"
    func testWithAScreenReaderThereIsTimeToReachTheAction() {
        var it = Setup()
        it.undo()
        it.pass(5_000)
        it.toasts.setReader(true, it.now)
        it.pass(29_999)
        XCTAssertEqual(it.words, ["Moved to trash", nil])
        it.pass(1)
        XCTAssertEqual(it.words, [nil, "Moved to trash"])
    }

    // "a sheet that comes up over a toast has it drawn anew, with the time it had left"
    func testASheetThatComesUpOverAToastHasItDrawnAnewWithTheTimeItHadLeft() {
        var it = Setup()
        it.toasts.raise(it.now)
        XCTAssertEqual(it.toasts.raised, 0)
        it.show("Page made")
        it.show("Link copied")
        let id = it.toasts.shown?.id
        it.pass(100)
        it.toasts.raise(it.now)
        XCTAssertEqual(it.words, ["Link copied", nil])
        XCTAssertEqual(it.toasts.raised, 1)
        XCTAssertEqual(it.toasts.shown?.id, id)
        it.pass(3_899)
        XCTAssertEqual(it.words, ["Link copied", nil])
        it.pass(1)
        XCTAssertEqual(it.words, [nil, "Link copied"])
    }

    // swipe.test.ts: "a toast is thrown down or to a side, by distance or by speed, and never up"
    func testAToastIsThrownDownOrToASideByDistanceOrBySpeedAndNeverUp() {
        XCTAssertEqual([wayOf(dx: 3, dy: 4), wayOf(dx: -10, dy: 4), wayOf(dx: 4, dy: 10)], [nil, .x, .y])
        XCTAssertEqual(throwsAway(.y, by: 50, speed: 0), 1)
        XCTAssertEqual(throwsAway(.y, by: 12, speed: 0.5), 1)
        XCTAssertNil(throwsAway(.y, by: 12, speed: 0.05))
        XCTAssertNil(throwsAway(.y, by: -80, speed: -1))
        XCTAssertEqual(throwsAway(.x, by: -50, speed: 0), -1)
        XCTAssertEqual(throwsAway(.x, by: -12, speed: -0.5), -1)
        // Far out, but on its way back.
        XCTAssertNil(throwsAway(.x, by: 60, speed: -0.5))
        XCTAssertGreaterThan(toastAt(.y, by: -100), -20)
        XCTAssertEqual(toastAt(.y, by: 100), 100)
    }
}
