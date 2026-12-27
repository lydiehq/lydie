import UIKit

@main
final class AppDelegate: UIResponder, UIApplicationDelegate {
    func application(
        _ application: UIApplication, configurationForConnecting session: UISceneSession,
        options: UIScene.ConnectionOptions
    ) -> UISceneConfiguration {
        let configuration = UISceneConfiguration(name: "Default", sessionRole: session.role)
        configuration.delegateClass = SceneDelegate.self
        return configuration
    }
}

final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
        guard let scene = scene as? UIWindowScene else { return }
        let window = UIWindow(windowScene: scene)
        window.rootViewController = ProcessInfo.processInfo.arguments.contains("-keyboard")
            ? KeyboardViewController() : EditorViewController()
        window.makeKeyAndVisible()
        self.window = window
    }
}

final class EditorViewController: UIViewController {
    private(set) var editor: PlumeEditor!
    private let status = UILabel()
    let formatBar = FormatBar()
    private(set) var opened: [(String, [String: JSON])] = []
    private(set) var requested: [(String, JSON)] = []

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground

        let bar = UIStackView()
        bar.axis = .horizontal
        bar.spacing = 6
        let remote = UIButton(type: .system, primaryAction: UIAction(title: "Remote") { [weak self] _ in
            self?.editor.remote(" Someone else typed this.")
        })
        remote.configuration = .bordered()
        remote.configuration?.title = "Remote"
        bar.addArrangedSubview(remote)
        formatBar.onCommand = { [weak self] item in
            guard let self else { return }
            if item.command == "blur" { self.editor.textView.resignFirstResponder() } else { self.editor.command(item.command, args: item.args) }
        }

        let scroll = UIScrollView()
        scroll.showsHorizontalScrollIndicator = false
        scroll.addSubview(bar)
        status.font = .monospacedSystemFont(ofSize: 11, weight: .regular)
        status.textColor = .secondaryLabel
        status.numberOfLines = 2

        for subview in [scroll, status] as [UIView] {
            subview.translatesAutoresizingMaskIntoConstraints = false
            view.addSubview(subview)
        }
        bar.translatesAutoresizingMaskIntoConstraints = false
        let guide = view.safeAreaLayoutGuide
        NSLayoutConstraint.activate([
            scroll.topAnchor.constraint(equalTo: guide.topAnchor, constant: 6),
            scroll.leadingAnchor.constraint(equalTo: guide.leadingAnchor, constant: 12),
            scroll.trailingAnchor.constraint(equalTo: guide.trailingAnchor),
            scroll.heightAnchor.constraint(equalToConstant: 36),
            bar.topAnchor.constraint(equalTo: scroll.contentLayoutGuide.topAnchor),
            bar.bottomAnchor.constraint(equalTo: scroll.contentLayoutGuide.bottomAnchor),
            bar.leadingAnchor.constraint(equalTo: scroll.contentLayoutGuide.leadingAnchor),
            bar.trailingAnchor.constraint(equalTo: scroll.contentLayoutGuide.trailingAnchor, constant: -12),
            bar.heightAnchor.constraint(equalTo: scroll.frameLayoutGuide.heightAnchor),
            status.topAnchor.constraint(equalTo: scroll.bottomAnchor, constant: 4),
            status.leadingAnchor.constraint(equalTo: guide.leadingAnchor, constant: 16),
            status.trailingAnchor.constraint(equalTo: guide.trailingAnchor, constant: -16),
        ])

        let arguments = ProcessInfo.processInfo.arguments
        let size = arguments.firstIndex(of: "-blocks").flatMap { Int(arguments[$0 + 1]) } ?? 5000
        if arguments.contains("-long") {
            // Lydie's engine, so the long page has grid tables in it.
            let tables = !arguments.contains("-notables")
            install(lydie: !arguments.contains("-standard"), doc: Sample.long(blocks: size, tables: tables))
        } else if arguments.contains("-lydie") {
            install(lydie: true)
        } else {
            install(lydie: false)
            editor.load(doc: Sample.document)
        }
    }

    // A new editor, on the standard engine or on one with Lydie's schema and its sample page.
    @discardableResult
    func install(lydie: Bool, doc: [String: Any]? = nil, bundle: String? = nil, placeholder: String? = nil) -> PlumeEditor {
        editor?.textView.removeFromSuperview()
        let name = bundle ?? (lydie ? "lydie" : "plume")
        let script = try! String(contentsOf: Bundle.main.url(forResource: name, withExtension: "js")!, encoding: .utf8)
        editor = PlumeEditor(engine: Engine(script: script))
        editor.placeholder = placeholder
        editor.onChange = { [weak self] in self?.refresh() }
        editor.onOpenLink = { [weak self] type, attrs in
            self?.opened.append((type, attrs))
            NSLog("plume: open %@ %@", type, String(describing: attrs))
        }
        editor.onRequest = { [weak self] name, payload in
            self?.requested.append((name, payload))
            if name == "editLink" { self?.editor.openLinkEditor(href: payload["href"]?.string) }
            NSLog("plume: request %@", name)
        }
        let text = editor.textView
        text.inputAccessoryView = formatBar
        text.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(text)
        NSLayoutConstraint.activate([
            text.topAnchor.constraint(equalTo: status.bottomAnchor, constant: 4),
            text.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            text.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            text.bottomAnchor.constraint(equalTo: view.keyboardLayoutGuide.topAnchor),
        ])
        if let doc {
            editor.load(doc: doc)
        } else if lydie {
            editor.load(doc: Sample.lydie)
            if !ProcessInfo.processInfo.arguments.contains("-selftest") {
                editor.decorate(group: "find", [["id": "find", "type": "match", "from": 10, "to": 13]])
                editor.decorate(group: "threads", [["id": "thread", "type": "comment", "from": 22, "to": 28]])
                editor.decorate(group: "presence", [[
                    "id": "maya", "type": "caret", "from": 16, "to": 16, "attrs": ["name": "Maya", "color": "#AF52DE"],
                ]])
            }
        }
        view.layoutIfNeeded()
        return editor
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        let arguments = ProcessInfo.processInfo.arguments
        let text = editor.textView
        if arguments.contains("-end") {
            text.scrollRangeToVisible(NSRange(location: text.textStorage.length - 1, length: 0))
        }
        if arguments.contains("-focus") { text.becomeFirstResponder() }
        if let at = arguments.firstIndex(of: "-grid"),
            let engine = editor.blocks.firstIndex(where: {
                $0.text == (arguments.dropFirst(at + 1).first == "wide" ? "Rest" : "Engine") && $0.gridCell != nil
            })
        {
            text.scrollRectToVisible(editor.rect(block: engine).insetBy(dx: 0, dy: -250), animated: false)
            text.layoutIfNeeded()
            text.layoutIfNeeded()
            let mode = arguments.indices.contains(at + 1) ? arguments[at + 1] : ""
            if mode != "across" { editor.enterCell(editor.blocks[engine].key) }
            if arguments.indices.contains(at + 1), arguments[at + 1] == "cells" { editor.keyInCell("Shift-ArrowDown") }
            if arguments.indices.contains(at + 1), arguments[at + 1] == "across" {
                // From the start of the line above the table into a cell, as a dragged handle would.
                let first = editor.gridIndices(of: engine).first ?? engine
                let above = (0..<first).last { editor.blocks[$0].kind == "text" } ?? 0
                text.becomeFirstResponder()
                // Once the keyboard is up: UIKit sets the selection again as it brings it.
                DispatchQueue.main.asyncAfter(deadline: .now() + 1) { [self] in
                    editor.caret(block: above, offset: 0, length: editor.start(engine) + 2 - editor.start(above))
                    text.scrollRectToVisible(editor.rect(block: above).insetBy(dx: 0, dy: -40), animated: false)
                }
            }
        }
        if arguments.contains("-cell"), let table = editor.blocks.firstIndex(where: { $0.type == "table" }) {
            let frame = editor.rect(block: table)
            text.scrollRectToVisible(frame.insetBy(dx: 0, dy: -200), animated: false)
            text.layoutIfNeeded()
            if let grid = editor.overlays.values.first(where: { $0.frame.contains(CGPoint(x: frame.midX, y: frame.midY)) }) {
                editor.openCell(at: CGPoint(x: grid.frame.minX + grid.frame.width * 0.75, y: grid.frame.maxY - 6))
            }
        }
        if arguments.contains("-ring"), let embed = editor.blocks.firstIndex(where: { $0.type == "embed" }) {
            text.scrollRectToVisible(editor.rect(block: embed).insetBy(dx: 0, dy: -200), animated: false)
            text.layoutIfNeeded()
            editor.selectObject(at: CGPoint(x: editor.rect(block: embed).midX, y: editor.rect(block: embed).midY))
        }
        if ProcessInfo.processInfo.arguments.contains("-conformance") {
            let arguments = ProcessInfo.processInfo.arguments
            let only = arguments.firstIndex(of: "-only").flatMap { arguments.indices.contains($0 + 1) ? arguments[$0 + 1] : nil }
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { [self] in Conformance(controller: self).run(only: only) }
        } else if ProcessInfo.processInfo.arguments.contains("-selftest") {
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { [self] in SelfTest(controller: self).run() }
        }
    }

    private func refresh() {
        if let format = editor.format { formatBar.show(format) }
        let engine = editor.engine
        status.text = String(
            format: "rev %d · %d blocks · %d edits, %d without a patch · %d resyncs\nlast dispatch %.2f ms · slowest %.2f ms",
            engine.rev, editor.blocks.count, editor.edits, editor.quietEdits, editor.resyncs,
            engine.lastDispatch, engine.slowestDispatch)
    }
}

enum Sample {
    private static func text(_ string: String, _ marks: [String] = []) -> [String: Any] {
        var node: [String: Any] = ["type": "text", "text": string]
        if !marks.isEmpty { node["marks"] = marks.map { ["type": $0] } }
        return node
    }

    private static func paragraph(_ content: [String: Any]...) -> [String: Any] {
        paragraph(content)
    }

    private static func paragraph(_ content: [[String: Any]]) -> [String: Any] {
        ["type": "paragraph", "content": content]
    }

    private static func heading(_ level: Int, _ string: String) -> [String: Any] {
        ["type": "heading", "attrs": ["level": level], "content": [text(string)]]
    }

    private static func list(_ type: String, item: String = "listItem", _ items: [[String: Any]]...) -> [String: Any] {
        ["type": type, "content": items.map { ["type": item, "content": $0] }]
    }

    static let document: [String: Any] = [
        "type": "doc",
        "content": [
            heading(1, "Plume on iOS"),
            paragraph(
                text("One UITextView. The keyboard types into it, and the engine answers with "),
                text("patches", ["bold"]), text(". Try "), text("- ", ["code"]), text(" or "),
                text("# ", ["code"]), text(" at the start of a line.")),
            list("bulletList", [paragraph(text("A list item"))], [
                paragraph(text("Another, with "), text("italic", ["italic"]), text(" in it")),
                list("bulletList", [paragraph(text("Nested"))]),
            ]),
            list("orderedList", [paragraph(text("Numbered"))], [paragraph(text("Return above renumbers this one"))]),
            list("taskList", item: "taskItem", [paragraph(text("A task, tap its box"))], [paragraph(text("Another"))]),
            ["type": "blockquote", "content": [paragraph(text("A quote, with a "), text("highlight", ["highlight"]))]],
            ["type": "codeBlock", "content": [text("session.dispatch({ type: \"split\" })\n// Return stays inside")]],
            ["type": "horizontalRule"],
            paragraph(text("The last paragraph.")),
        ],
    ]

    // Lydie's own nodes: callouts, a wiki link, a footnote, images, a table, an embed, tasks.
    static var lydie: [String: Any] {
        func cell(_ type: String, _ string: String) -> [String: Any] { ["type": type, "content": [paragraph(text(string))]] }
        func row(_ type: String, _ cells: String...) -> [String: Any] { ["type": "tableRow", "content": cells.map { cell(type, $0) }] }
        let link: [String: Any] = ["type": "text", "text": "a link", "marks": [["type": "link", "attrs": ["href": "https://lydie.co"]]]]
        return [
            "type": "doc",
            "content": [
                heading(1, "Lydie on iOS"),
                paragraph(
                    text("See "), ["type": "wikiLink", "attrs": ["target": "Roadmap"]], text(", follow "), link,
                    text(" or read the note"), ["type": "footnoteReference", "attrs": ["label": "1"]], text(".")),
                ["type": "callout", "attrs": ["kind": "note", "title": "Heads up"], "content": [
                    paragraph(text("A callout has a fill and a title.")),
                    paragraph(text("Its second paragraph stays inside.")),
                    ["type": "codeBlock", "content": [text("let last = true")]],
                ]],
                ["type": "callout", "attrs": ["kind": "warning"], "content": [
                    list("bulletList", [paragraph(text("A warning without a title"))]),
                ]],
                ["type": "blockquote", "content": [
                    paragraph(text("A quote over two paragraphs")), paragraph(text("keeps one bar.")),
                ]],
                list("bulletList", [
                    paragraph(text("An item's first paragraph")),
                    paragraph(text("and its second, indented under the first")),
                ], [paragraph(text("The next item"))], [paragraph(text("Bold", ["bold"]), text(" item with "), link)]),
                ["type": "taskList", "content": [
                    ["type": "taskItem", "attrs": ["checked": true], "content": [paragraph(text("A task that is done"))]],
                    ["type": "taskItem", "attrs": ["checked": false], "content": [paragraph(text("One that is not"))]],
                ]],
                paragraph(["type": "image", "attrs": ["src": picture().absoluteString, "alt": "A gradient"]]),
                ["type": "table", "content": [
                    row("tableHeader", "Part", "Runs in"), row("tableCell", "Engine", "JavaScriptCore"),
                    row("tableCell", "Adapter", "UITextView"),
                ]],
                ["type": "table", "content": [
                    row("tableHeader", "Week", "Mon", "Tue", "Wed", "Thu", "Fri"),
                    row("tableCell", "Reading", "Plume", "TextKit", "Grids", "Hermes", "Rest"),
                ]],
                ["type": "embed", "attrs": ["target": "Meeting notes"]],
                paragraph(text("Before the fold.")),
                ["type": "callout", "attrs": ["kind": "tip", "title": "Folded", "fold": "-"], "content": [
                    paragraph(text("Hidden until unfolded.")), paragraph(text("So is this.")),
                ]],
                paragraph(["type": "image", "attrs": ["src": "https://example.invalid/missing.png", "alt": "An image that cannot load"]]),
                ["type": "horizontalRule"],
                paragraph(text("The end.")),
            ],
        ]
    }

    // A picture written to a file, so the sample loads a file URL without the network.
    static func picture() -> URL {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("plume-sample.png")
        if !FileManager.default.fileExists(atPath: url.path) {
            let image = UIGraphicsImageRenderer(size: CGSize(width: 600, height: 300)).image { context in
                let colors = [UIColor.systemTeal.cgColor, UIColor.systemIndigo.cgColor] as CFArray
                let gradient = CGGradient(colorsSpace: CGColorSpaceCreateDeviceRGB(), colors: colors, locations: nil)!
                context.cgContext.drawLinearGradient(gradient, start: .zero, end: CGPoint(x: 600, y: 300), options: [])
            }
            try? image.pngData()?.write(to: url)
        }
        return url
    }

    static func long(blocks: Int, tables: Bool = true) -> [String: Any] {
        var content: [[String: Any]] = []
        var index = 0
        while content.count < blocks {
            if tables && index % 200 == 100 {
                let cell = { (type: String, text: String) -> [String: Any] in
                    ["type": type, "content": [["type": "paragraph", "content": [["type": "text", "text": text]]]]]
                }
                let row = { (type: String, cells: [String]) -> [String: Any] in
                    ["type": "tableRow", "content": cells.map { cell(type, $0) }]
                }
                content.append(["type": "table", "content": [
                    row("tableHeader", ["Part", "Runs in", "Notes"]),
                    row("tableCell", ["Engine \(index)", "Hermes", "No JIT"]),
                    row("tableCell", ["Adapter", "UITextView", "TextKit 2"]),
                ]])
            } else if index % 20 == 0 {
                content.append(heading(2, "Section \(index / 20 + 1)"))
            } else if index % 7 == 0 {
                content.append(list("bulletList", [paragraph(text("One"))], [paragraph(text("Two"))], [paragraph(text("Three"))]))
            } else {
                content.append(paragraph(
                    text("Paragraph \(index). The quick brown fox jumps over the lazy dog, "),
                    text("boldly", ["bold"]), text(", and keeps on running.")))
            }
            index += 1
        }
        return ["type": "doc", "content": content]
    }
}
