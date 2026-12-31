import SwiftUI
import UIKit

@main
struct BenchApp: App {
    var body: some Scene { WindowGroup { BenchView() } }
}

struct BenchView: View {
    // Each run of each engine, the oldest first: kept, as the app is closed between two.
    @AppStorage("runs") private var stored = Data()
    @State private var status = "Close other apps. Tap an engine."
    @State private var isRunning = false
    @State private var hasRun = false

    private struct Run: Codable { let engine: EngineName, rows: [Row], heat: Int }
    private var runs: [Run] { (try? JSONDecoder().decode([Run].self, from: stored)) ?? [] }

    var body: some View {
        NavigationStack {
            ScrollView([.horizontal, .vertical]) { Text(report).font(.system(size: 9, design: .monospaced)).textSelection(.enabled).padding() }
                .safeAreaInset(edge: .bottom) {
                    VStack(spacing: 12) {
                        Text(status).font(.callout).multilineTextAlignment(.center)
                        HStack { ForEach(EngineName.allCases, id: \.self) { name in Button(name.rawValue) { run(name) }.buttonStyle(.borderedProminent).disabled(isRunning || hasRun) } }
                    }
                    .padding().frame(maxWidth: .infinity).background(.bar)
                }
                .navigationTitle("Plume, two engines").navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    Button("Copy") { UIPasteboard.general.string = report }
                    Button("Clear", role: .destructive) { stored = Data() }.disabled(isRunning)
                }
        }
        .task {
            let arguments = ProcessInfo.processInfo.arguments
            if arguments.contains("-clear") { stored = Data() }
            if let name = EngineName.allCases.first(where: { arguments.contains("-\($0.rawValue)") }) { run(name) }
        }
    }

    private func run(_ name: EngineName) {
        isRunning = true
        UIApplication.shared.isIdleTimerDisabled = true
        Thread.detachNewThread {
            Thread.current.qualityOfService = .userInteractive
            // Past the start of the app itself.
            Thread.sleep(forTimeInterval: 2)
            let result = Result { try Bench { line in DispatchQueue.main.async { status = line } }.run(name) }
            DispatchQueue.main.async { finish(name, result) }
        }
    }
    private func finish(_ name: EngineName, _ result: Result<[Row], Error>) {
        (isRunning, hasRun) = (false, true)
        UIApplication.shared.isIdleTimerDisabled = false
        switch result {
        case .success(let rows):
            stored = (try? JSONEncoder().encode(runs + [Run(engine: name, rows: rows, heat: ProcessInfo.processInfo.thermalState.rawValue)])) ?? stored
            status = "\(name.rawValue) is done. Swipe the app away and open it again for the next."
        case .failure(let error): status = "\(name.rawValue) failed: \(error.localizedDescription)"
        }
        let said = "\(status)\n\n\(report)"
        try? said.write(to: URL.documentsDirectory.appending(path: "bench.txt"), atomically: true, encoding: .utf8)
    }

    // A column for each run. Milliseconds: the middle and the worst. Heat: 0 is cool, 3 is as warm as it gets.
    private var report: String {
        guard let first = runs.first else { return "Nothing has run yet." }
        func pad(_ text: String, _ width: Int) -> String { String(repeating: " ", count: max(0, width - text.count)) + text }
        var lines = ["\(UIDevice.current.systemName) \(UIDevice.current.systemVersion), \(model)", ""]
        lines.append("ms, middle / worst".padding(toLength: 38, withPad: " ", startingAt: 0) + runs.map { pad($0.engine.rawValue, 17) }.joined())
        for (at, row) in first.rows.enumerated() {
            let name = row.blocks == 0 ? row.what : "\(row.what), \(row.blocks) blocks"
            lines.append(name.padding(toLength: 38, withPad: " ", startingAt: 0) + runs.map { run in
                guard run.rows.indices.contains(at) else { return pad("-", 17) }
                let row = run.rows[at]
                return pad(row.worst.map { String(format: "%.2f / %.1f", row.middle, $0) } ?? String(format: "%.1f MB", row.middle), 17)
            }.joined())
        }
        lines.append("heat after it".padding(toLength: 38, withPad: " ", startingAt: 0) + runs.map { pad("\($0.heat)", 17) }.joined())
        return lines.joined(separator: "\n")
    }
    private var model: String {
        var info = utsname()
        uname(&info)
        return withUnsafeBytes(of: &info.machine) { String(decoding: $0.prefix { $0 != 0 }, as: UTF8.self) }
    }
}
