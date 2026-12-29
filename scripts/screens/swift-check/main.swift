// Reads every recording with the generated types: what is read and written again is what it was, and
// patches applied here give the States the core had.
import Foundation

struct Expect: Decodable {
    let patches: [ScreenPatch]
    let effects: [JSONValue]
}
struct Step: Decodable {
    let action: JSONValue?
    let expect: Expect
}
struct Start: Decodable {
    let state: JSONValue
    let effects: [JSONValue]
}
struct Recording: Decodable {
    let name: String
    let screen: String
    let start: Start
    let steps: [Step]
}
struct Case: Decodable {
    let recording: Recording
    let states: [JSONValue]
}

var failures = 0
var checked = 0

// Null and left out are one thing.
func plain(_ value: JSONValue) -> JSONValue {
    switch value {
    case .object(let fields): return .object(fields.filter { $0.value != .null }.mapValues(plain))
    case .array(let entries): return .array(entries.map(plain))
    default: return value
    }
}

func same<T: Codable>(_ value: JSONValue, as type: T.Type, _ place: String) {
    checked += 1
    do {
        let back = try JSONValue(encoding: try value.decoded(as: type))
        if plain(back) != plain(value) {
            failures += 1
            print("\(place): \(type) is not the same when written again")
        }
    } catch {
        failures += 1
        print("\(place): \(error)")
    }
}

// What reads the parts of one screen.
struct Types {
    let state: (JSONValue, String) -> Void
    let action: (JSONValue, String) -> Void
    let effect: (JSONValue, String) -> Void
    let read: (JSONValue) throws -> Void

    init<S: Codable, A: Codable, E: Codable>(_ state: S.Type, _ action: A.Type, _ effect: E.Type) {
        self.state = { same($0, as: state, $1) }
        self.action = { same($0, as: action, $1) }
        self.effect = { same($0, as: effect, $1) }
        read = { _ = try $0.decoded(as: state) }
    }
}
let data = try Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1]))
let cases = try JSONDecoder().decode([Case].self, from: data)
var slowest = (ms: 0.0, name: "")
for each in cases {
    let recording = each.recording
    var state = recording.start.state
    guard let types = screens[recording.screen] else { fatalError("No types for \(recording.screen)") }
    let name = "\(recording.screen) \(recording.name)"
    types.state(state, "\(name) start")
    for effect in recording.start.effects { types.effect(effect, "\(name) start") }
    for (index, step) in recording.steps.enumerated() {
        let place = "\(name) step \(index)"
        if let action = step.action { types.action(action, place) }
        for effect in step.expect.effects { types.effect(effect, place) }
        let begun = DispatchTime.now().uptimeNanoseconds
        try state.apply(step.expect.patches)
        try types.read(state)
        let ms = Double(DispatchTime.now().uptimeNanoseconds - begun) / 1_000_000
        if ms > slowest.ms { slowest = (ms, place) }
        if state != each.states[index] {
            failures += 1
            print("\(place): the patches give another State")
        }
        types.state(state, place)
    }
}

// What a newer core may say.
for union in unions where (try? union.passes()) != true {
    failures += 1
    print("\(union.name) does not read a case it does not know as unknown")
}

print("\(cases.count) recordings, \(checked) values, \(unions.count) unions, \(failures) failures")
print(String(format: "slowest patch and decode: %.2f ms (%@)", slowest.ms, slowest.name))
exit(failures == 0 ? 0 : 1)
