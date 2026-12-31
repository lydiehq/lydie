import Foundation
import QuartzCore

struct Page: Decodable {
    let count: Int
    // The page as Yjs has it, and letters someone else writes in it, in base64.
    let state: String
    let letters: [String]
}

struct Row: Codable {
    let what: String
    let blocks: Int
    // Milliseconds, or megabytes with `worst` empty.
    let middle: Double
    let worst: Double?
}

// One engine, alone in its process, so that memory is its own. No view: only the engine and its text are timed.
struct Bench {
    let say: (String) -> Void
    private let warming = 20

    init(say: @escaping (String) -> Void) { self.say = say }

    func run(_ name: EngineName) throws -> [Row] {
        let pages = try JSONDecoder().decode([Page].self, from: Data(try resource("pages.json").utf8))
        var rows: [Row] = []
        func add(_ what: String, _ page: Page?, _ times: [Double]) {
            let sorted = times.sorted()
            rows.append(Row(what: what, blocks: page?.count ?? 0, middle: sorted[sorted.count / 2], worst: sorted.last))
        }
        func memory(_ what: String, _ page: Page?, _ value: Double) { rows.append(Row(what: what, blocks: page?.count ?? 0, middle: value, worst: nil)) }

        say("starting \(name.rawValue)")
        let before = footprint().now
        var made: Host?
        add("start the engine", nil, [try timed { made = try name.make() }])
        let host = made!
        memory("memory: the engine", nil, footprint().now - before)

        for page in pages {
            say("\(name.rawValue), \(page.count) blocks")
            var opens: [Double] = []
            var opened = ""
            let empty = footprint().now
            // The last stays open.
            for at in 0..<5 {
                opens.append(try timed { opened = try open(host, page) })
                if at == 0 { memory("memory: the page", page, footprint().now - empty) }
                if at < 4 { _ = try host.call("close", [try id(opened)]) }
            }
            add("open", page, opens)

            let session = try id(opened)
            let block = try middle(host, session)
            func send(_ intent: String) throws -> Double {
                var answer = ""
                let time = try timed { answer = try host.call("dispatch", [session, intent]) }
                guard answer.contains("\"handled\":true") else { throw Failure("\(intent.prefix(80)): \(answer)") }
                return time
            }
            func at(_ offset: Int) -> String { "{\"block\":\"\(block)\",\"offset\":\(offset)}" }
            func caret(_ offset: Int) throws { _ = try host.call("dispatch", [session, "{\"type\":\"select\",\"anchor\":\(at(offset)),\"head\":\(at(offset))}"]) }

            try caret(20)
            add("a letter", page, Array(try (0..<200 + warming).map { try send("{\"type\":\"edit\",\"from\":\(at(20 + $0)),\"to\":\(at(20 + $0)),\"text\":\"a\",\"applied\":true}") }.dropFirst(warming)))
            add("someone else's letter", page, Array(try page.letters.map { letter in try timed { _ = try host.call("applyUpdates", [session, "[\"\(letter)\"]"]) } }.dropFirst(warming)))
            add("Return", page, try (0..<30).map { _ in try send("{\"type\":\"split\"}") })
            _ = try host.call("close", [session])

            let lines = (0..<2_000).map { "Line \($0) of what was copied" }.joined(separator: "\\n")
            add("paste 2,000 lines", page, try (0..<3).map { _ in
                let session = try id(try open(host, page))
                let block = try middle(host, session)
                _ = try host.call("dispatch", [session, "{\"type\":\"select\",\"anchor\":{\"block\":\"\(block)\",\"offset\":20},\"head\":{\"block\":\"\(block)\",\"offset\":20}}"])
                var answer = ""
                let time = try timed { answer = try host.call("dispatch", [session, "{\"type\":\"paste\",\"text\":\"\(lines)\"}"]) }
                guard answer.contains("of what was copied") else { throw Failure("the paste: \(answer)") }
                _ = try host.call("close", [session])
                return time
            })
        }
        memory("memory: the most at any time", nil, footprint().most)
        return rows
    }

    private func open(_ host: Host, _ page: Page) throws -> String {
        try host.call("openYjs", ["{\"state\":\"\(page.state)\",\"editable\":true,\"focused\":true,\"mac\":true,\"user\":{\"name\":\"Ann\",\"color\":\"#000000\"}}"])
    }
    private func id(_ answer: String) throws -> Int {
        guard let found = answer.firstMatch(of: #/"id":(\d+)/#), let id = Int(found.1) else { throw Failure(answer) }
        return id
    }
    // The text in the middle of the page.
    private func middle(_ host: Host, _ session: Int) throws -> String {
        struct Snapshot: Decodable {
            struct Block: Decodable { let key: String, type: String }
            let blocks: [Block]
        }
        let blocks = try JSONDecoder().decode(Snapshot.self, from: Data(try host.call("snapshot", [session]).utf8)).blocks
        guard let block = blocks[(blocks.count / 2)...].first(where: { $0.type == "paragraph" }) else { throw Failure("no paragraph") }
        return block.key
    }
    private func timed(_ run: () throws -> Void) rethrows -> Double {
        let start = CACurrentMediaTime()
        // What the last call left behind is not this one's.
        try autoreleasepool(invoking: run)
        return (CACurrentMediaTime() - start) * 1000
    }
    // Megabytes, as iOS counts them when it ends an app for its memory.
    private func footprint() -> (now: Double, most: Double) {
        var info = task_vm_info_data_t()
        var count = mach_msg_type_number_t(MemoryLayout<task_vm_info_data_t>.size / MemoryLayout<integer_t>.size)
        let size = Int(count)
        _ = withUnsafeMutablePointer(to: &info) {
            $0.withMemoryRebound(to: integer_t.self, capacity: size) { task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), $0, &count) }
        }
        return (Double(info.phys_footprint) / 1_048_576, Double(info.ledger_phys_footprint_peak) / 1_048_576)
    }
}
