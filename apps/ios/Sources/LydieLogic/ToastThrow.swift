// A toast is thrown away down or to a side: the web's numbers.
private let throwDistance = 45.0
private let throwSpeed = 0.11
private let start = 6.0

public enum Way: Equatable, Sendable { case x, y }

// Which way a finger on a toast goes, once it goes anywhere.
public func wayOf(dx: Double, dy: Double) -> Way? {
    if max(abs(dx), abs(dy)) < start { return nil }
    return abs(dx) > abs(dy) ? .x : .y
}

// How far it is moved. Upwards it only gives a little.
public func toastAt(_ way: Way, by: Double) -> Double {
    way == .y && by < 0 ? by / (1.5 + abs(by) / 20) : by
}

// Whether it goes, and to which side of its way: 1 right or down, -1 left. `speed` in points per ms.
public func throwsAway(_ way: Way, by: Double, speed: Double) -> Int? {
    let side = by < 0 ? -1.0 : 1.0
    if way == .y && side < 0 { return nil }
    // Brought back at the end, it stays.
    if speed * side < -throwSpeed { return nil }
    let goes = abs(by) >= throwDistance || (by != 0 && speed * side > throwSpeed)
    return goes ? Int(side) : nil
}
