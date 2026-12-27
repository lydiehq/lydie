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

let data = try Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1]))
let cases = try JSONDecoder().decode([Case].self, from: data)
var slowest = (ms: 0.0, name: "")
for each in cases {
    let recording = each.recording
    var state = recording.start.state
    same(state, as: CollectionState.self, "\(recording.name) start")
    for effect in recording.start.effects { same(effect, as: CollectionEffect.self, "\(recording.name) start") }
    for (index, step) in recording.steps.enumerated() {
        let place = "\(recording.name) step \(index)"
        if let action = step.action { same(action, as: CollectionAction.self, place) }
        for effect in step.expect.effects { same(effect, as: CollectionEffect.self, place) }
        let begun = DispatchTime.now().uptimeNanoseconds
        try state.apply(step.expect.patches)
        _ = try state.decoded(as: CollectionState.self)
        let ms = Double(DispatchTime.now().uptimeNanoseconds - begun) / 1_000_000
        if ms > slowest.ms { slowest = (ms, place) }
        if state != each.states[index] {
            failures += 1
            print("\(place): the patches give another State")
        }
        same(state, as: CollectionState.self, place)
    }
}

// What a newer core may say.
let newer = Data(#"{"kind":"gantt","bars":[1]}"#.utf8)
if try JSONDecoder().decode(CollectionBody.self, from: newer) != .unknown("gantt") { failures += 1 }

print("\(cases.count) recordings, \(checked) values, \(failures) failures")
print(String(format: "slowest patch and decode: %.2f ms (%@)", slowest.ms, slowest.name))
exit(failures == 0 ? 0 : 1)
