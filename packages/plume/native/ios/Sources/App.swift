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
        window.rootViewController = EditorViewController()
        window.makeKeyAndVisible()
        self.window = window
    }
}

private struct Tool {
    let title: String
    let command: String
    var args: [String: Any]? = nil
    var mark: String? = nil
    var container: String? = nil
}

final class EditorViewController: UIViewController {
    private var editor: PlumeEditor!
    private let status = UILabel()
    private var buttons: [(Tool, UIButton)] = []

    private let tools: [Tool] = [
        Tool(title: "B", command: "bold", mark: "bold"),
        Tool(title: "I", command: "italic", mark: "italic"),
        Tool(title: "S", command: "strike", mark: "strike"),
        Tool(title: "H1", command: "heading", args: ["level": 1]),
        Tool(title: "H2", command: "heading", args: ["level": 2]),
        Tool(title: "•", command: "bulletList", container: "bulletList"),
        Tool(title: "1.", command: "orderedList", container: "orderedList"),
        Tool(title: "☐", command: "taskList", container: "taskList"),
        Tool(title: "❝", command: "blockquote", container: "blockquote"),
        Tool(title: "↶", command: "undo"),
        Tool(title: "↷", command: "redo"),
    ]

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        let script = try! String(contentsOf: Bundle.main.url(forResource: "plume", withExtension: "js")!, encoding: .utf8)
        editor = PlumeEditor(engine: Engine(script: script))
        editor.onChange = { [weak self] in self?.refresh() }

        let bar = UIStackView()
        bar.axis = .horizontal
        bar.spacing = 6
        for tool in tools {
            let button = UIButton(type: .system, primaryAction: UIAction(title: tool.title) { [weak self] _ in
                self?.editor.command(tool.command, args: tool.args)
            })
            button.configuration = style(tool, active: false)
            bar.addArrangedSubview(button)
            buttons.append((tool, button))
        }
        let remote = UIButton(type: .system, primaryAction: UIAction(title: "Remote") { [weak self] _ in
            self?.editor.remote(" Someone else typed this.")
        })
        remote.configuration = .bordered()
        remote.configuration?.title = "Remote"
        bar.addArrangedSubview(remote)

        let scroll = UIScrollView()
        scroll.showsHorizontalScrollIndicator = false
        scroll.addSubview(bar)
        status.font = .monospacedSystemFont(ofSize: 11, weight: .regular)
        status.textColor = .secondaryLabel
        status.numberOfLines = 2

        for subview in [scroll, status, editor.textView] as [UIView] {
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
            editor.textView.topAnchor.constraint(equalTo: status.bottomAnchor, constant: 4),
            editor.textView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            editor.textView.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            editor.textView.bottomAnchor.constraint(equalTo: view.keyboardLayoutGuide.topAnchor),
        ])

        let arguments = ProcessInfo.processInfo.arguments
        editor.load(doc: arguments.contains("-long") ? Sample.long(blocks: 5000) : Sample.document)
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        editor.refreshGutter()
        if ProcessInfo.processInfo.arguments.contains("-selftest") {
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { [self] in SelfTest(editor: editor).run() }
        }
    }

    private func style(_ tool: Tool, active: Bool) -> UIButton.Configuration {
        var configuration: UIButton.Configuration = active ? .borderedProminent() : .bordered()
        configuration.title = tool.title
        configuration.buttonSize = .small
        configuration.contentInsets = NSDirectionalEdgeInsets(top: 5, leading: 10, bottom: 5, trailing: 10)
        return configuration
    }

    private func refresh() {
        guard let format = editor.format else { return }
        for (tool, button) in buttons {
            let active =
                (tool.mark.map(format.marks.contains) ?? false)
                || (tool.container.map(format.containers.contains) ?? false)
                || (tool.command == "heading" && format.block?.type == "heading"
                    && format.block?.attrs["level"]?.int == tool.args?["level"] as? Int)
            button.configuration = style(tool, active: active)
            if tool.command == "undo" { button.isEnabled = format.canUndo }
            if tool.command == "redo" { button.isEnabled = format.canRedo }
        }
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

    static func long(blocks: Int) -> [String: Any] {
        var content: [[String: Any]] = []
        var index = 0
        while content.count < blocks {
            if index % 20 == 0 {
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
