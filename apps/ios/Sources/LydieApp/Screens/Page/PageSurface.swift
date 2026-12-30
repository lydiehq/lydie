import PlumeKit
import SwiftUI

// A page around its text: the head at the top of it and what is under it scroll with the text, which scrolls
// itself, since only then TextKit lays out no more than is seen. They lie behind the text, so that the bar's blur,
// which is the scroll view's, covers them as it covers the text.
final class PageSurface: UIView {
    private unowned let text: PageText
    private var editor: PlumeEditor?
    let head = Beside()
    let foot = Beside()
    private let suggestions = Beside()
    private var keyboard = CGRect.null
    private var observer: (any NSObjectProtocol)?

    // SwiftUI, as tall as what is in it.
    final class Beside: UIHostingController<AnyView> {
        fileprivate(set) var height: CGFloat = 0
        fileprivate var onHeight: () -> Void = {}

        init() {
            super.init(rootView: AnyView(EmptyView()))
            safeAreaRegions = []
            view.backgroundColor = .clear
        }
        @available(*, unavailable) required init?(coder: NSCoder) { fatalError() }

        func show(_ content: some View) {
            rootView = AnyView(
                content
                    .fixedSize(horizontal: false, vertical: true)
                    .onGeometryChange(for: CGFloat.self) { $0.size.height.rounded(.up) } action: { [weak self] in
                        guard let self, height != $0 else { return }
                        height = $0
                        onHeight()
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top))
        }
        // Before the first layout, so that the text starts where it stays.
        fileprivate func measure(_ width: CGFloat) {
            guard height == 0, width > 0 else { return }
            height = sizeThatFits(in: CGSize(width: width, height: 10_000)).height.rounded(.up)
        }
    }

    init(_ text: PageText) {
        self.text = text
        super.init(frame: .zero)
        clipsToBounds = true
        suggestions.show(SuggestionList(text: text))
        for beside in [foot, head, suggestions] {
            addSubview(beside.view)
            beside.onHeight = { [weak self] in self?.setNeedsLayout() }
        }
        observer = NotificationCenter.default.addObserver(forName: UIResponder.keyboardWillChangeFrameNotification, object: nil, queue: .main) { [weak self] note in
            guard let frame = note.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect else { return }
            MainActor.assumeIsolated {
                self?.keyboard = frame
                self?.avoidKeyboard()
            }
        }
    }
    @available(*, unavailable) required init?(coder: NSCoder) { fatalError() }

    deinit { if let observer { NotificationCenter.default.removeObserver(observer) } }

    func show(_ next: PlumeEditor) {
        editor?.scrolls(from: nil)
        editor?.textView.removeFromSuperview()
        editor = next
        next.textView.alwaysBounceVertical = true
        next.textView.keyboardDismissMode = .interactive
        next.textView.accessibilityIdentifier = "text"
        next.textView.backgroundColor = .clear
        insertSubview(next.textView, belowSubview: suggestions.view)
        next.scrolls(from: self, isHead: { [weak self] in
            guard let self else { return false }
            return $0.isDescendant(of: head.view) || $0.isDescendant(of: foot.view)
        })
        setNeedsLayout()
    }

    override var accessibilityElements: [Any]? {
        get {
            guard let editor else { return nil }
            let around = [foot.view!, suggestions.view!].filter { !$0.isHidden && $0.frame.height > 0 }
            return [head.view!, editor.textView] + editor.accessibleObjects + around
        }
        set {}
    }

    // A finger on the head or the foot is theirs, though the text lies over them.
    override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
        for beside in [head.view!, foot.view!] where !beside.isHidden && beside.frame.contains(point) {
            if let suggested = suggestions.view.hitTest(convert(point, to: suggestions.view), with: event) { return suggested }
            return beside.hitTest(convert(point, to: beside), with: event)
        }
        return super.hitTest(point, with: event)
    }

    // How far, from the top of the page.
    var scrolled: CGFloat { editor.map { $0.textView.contentOffset.y + $0.textView.adjustedContentInset.top } ?? 0 }

    override func safeAreaInsetsDidChange() {
        super.safeAreaInsetsDidChange()
        setNeedsLayout()
    }
    override func layoutSubviews() {
        super.layoutSubviews()
        guard let editor else { return }
        let area = bounds.inset(by: UIEdgeInsets(top: 0, left: safeAreaInsets.left, bottom: 0, right: safeAreaInsets.right))
        if editor.textView.frame != area { editor.textView.frame = area }
        head.measure(area.width)
        editor.setInsets(top: head.height + 8, bottom: foot.height + 40)
        editor.textView.verticalScrollIndicatorInsets.top = 0
        follow()
        avoidKeyboard()
    }

    // As the text scrolls, in the same frame.
    func follow() {
        guard let editor else { return }
        let area = editor.textView.frame
        let y = -editor.textView.contentOffset.y
        head.view.frame = CGRect(x: area.minX, y: y, width: area.width, height: max(head.height, 1))
        foot.view.frame = CGRect(x: area.minX, y: y + editor.textEnd + 24, width: area.width, height: foot.height)
        foot.view.isHidden = foot.height == 0 || !text.state.shown
    }

    // What the keyboard covers, with the bar that is part of it, and the list over that.
    private func avoidKeyboard() {
        guard let editor, let window else { return }
        let covered = keyboard.isNull ? 0 : convert(window.convert(keyboard, from: window.screen.coordinateSpace), from: window).intersection(bounds).height
        let list = covered > 0 ? suggestions.height : 0
        suggestions.view.frame = CGRect(x: 0, y: bounds.height - covered - list, width: bounds.width, height: list)
        let bottom = covered > 0 ? max(0, covered - safeAreaInsets.bottom + list) : 0
        guard editor.textView.contentInset.bottom != bottom else { return }
        editor.textView.contentInset.bottom = bottom
        editor.revealSelection()
    }

    // MARK: Over and in place of the keyboard

    private(set) lazy var bar: UIView = input(height: EditorBar.height, style: .default, EditorBar(text: text))
    private var inputs: [UIViewController] = []

    func panel(_ panel: PageText.Panel) -> UIView {
        inputs.removeAll { !($0 is UIHostingController<EditorBar>) }
        // As tall as the keyboard it stands for, without the bar.
        return input(height: max(260, keyboard.height - EditorBar.height), EditorPanel(text: text, panel: panel))
    }
    private func input(height: CGFloat, style: UIInputView.Style = .keyboard, _ content: some View) -> UIView {
        let host = UIHostingController(rootView: content)
        host.safeAreaRegions = []
        host.view.backgroundColor = .clear
        inputs.append(host)
        let view = UIInputView(frame: CGRect(x: 0, y: 0, width: 320, height: height), inputViewStyle: style)
        host.view.frame = view.bounds
        host.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(host.view)
        return view
    }
}

// The surface as a view of the page's screen, which says when the screen starts to go.
struct PageTextView<Head: View, Foot: View>: UIViewControllerRepresentable {
    let text: PageText
    @ViewBuilder let head: Head
    @ViewBuilder let foot: Foot
    @Environment(Shell.self) private var shell

    final class Controller: UIViewController {
        let text: PageText
        init(_ text: PageText) {
            self.text = text
            super.init(nibName: nil, bundle: nil)
        }
        @available(*, unavailable) required init?(coder: NSCoder) { fatalError() }
        override func loadView() {
            view = text.surface
            for beside in [text.surface.head, text.surface.foot] {
                addChild(beside)
                beside.didMove(toParent: self)
            }
        }
        // The slide begins, and may still be taken back.
        override func viewWillDisappear(_ animated: Bool) {
            super.viewWillDisappear(animated)
            text.leaves("slides")
        }
        override func viewDidDisappear(_ animated: Bool) {
            super.viewDidDisappear(animated)
            text.leaves("covered")
        }
    }

    func makeUIViewController(context: Context) -> Controller {
        update()
        return Controller(text)
    }
    func updateUIViewController(_: Controller, context: Context) { update() }
    private func update() {
        text.surface.head.show(head.environment(shell).tint(Ink.text))
        text.surface.foot.show(foot.environment(shell).tint(Ink.text))
    }
}
