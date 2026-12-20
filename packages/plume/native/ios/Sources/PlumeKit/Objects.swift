import UIKit

// Objects in the text are attachments that keep their space and draw nothing; their views are
// laid over that space by Decorations. UITextView on TextKit 2 asks attachments for an image and
// never for a view provider, whether overridden or registered by file type.

enum ObjectContent {
    case pill(String, tone: String)
    case text(String, mono: Bool)
    case image(src: String, alt: String, aspect: CGFloat?)
    case table([[String]])
    case card(String, icon: String)
    case rule
    case button(String, event: String)

    // A view node as this adapter draws it. A component it does not know draws its fallback.
    init(_ view: JSON?, label: String, inline: Bool) {
        switch view?["kind"]?.string {
        case "rule":
            self = .rule
        case "button":
            self = .button(view?["label"]?.string ?? label, event: view?["event"]?.string ?? "")
        case "image":
            let aspect = view?["aspect"]?.double.map { CGFloat($0) }
            self = .image(
                src: view?["src"]?.string ?? "", alt: view?["alt"]?.string ?? label,
                aspect: aspect.flatMap { $0 > 0 ? $0 : nil })
        case "pill":
            let text = view?["text"]?.string ?? label
            self = inline ? .pill(text, tone: view?["tone"]?.string ?? "neutral") : .card(text, icon: "link")
        case "text":
            self = .text(view?["text"]?.string ?? label, mono: view?["style"]?.string == "mono")
        case "component":
            let props = view?["props"]
            switch view?["name"]?.string {
            case "table" where props?["rows"]?.array != nil:
                self = .table(props?["rows"]?.array?.map { $0.array?.map { $0.string ?? "" } ?? [] } ?? [])
            case "embed":
                self = .card(label, icon: "doc.text")
            default:
                self = ObjectContent(view?["fallback"], label: label, inline: inline)
            }
        default:
            self = inline ? .pill(label, tone: "neutral") : .card(label, icon: "square.dashed")
        }
    }
}

final class PlumeAttachment: NSTextAttachment {
    let content: ObjectContent
    let font: UIFont
    let scale: CGFloat
    // What a tap on it opens, when anything.
    let link: LinkTarget?
    // Asks the editor to lay the attachment out again, once an image knows its size.
    var resized: (() -> Void)?
    // An event of the block's own, such as a fold block's "unfold".
    var event: ((String) -> Void)?
    // The key of the block it is in.
    var block: String?
    var imageURL: (String) -> URL?
    fileprivate(set) var loaded: UIImage?
    fileprivate(set) var failed = false

    init(content: ObjectContent, font: UIFont, scale: CGFloat, label: String, link: LinkTarget?, imageURL: @escaping (String) -> URL?) {
        self.content = content
        self.font = font
        self.scale = scale
        self.link = link
        self.imageURL = imageURL
        super.init(data: nil, ofType: nil)
        accessibilityLabel = label
        if case .image(let src, _, _) = content, let image = ImageStore.shared.cached(src) { loaded = image }
    }

    required init?(coder: NSCoder) { fatalError("not decoded") }

    override func attachmentBounds(
        for attributes: [NSAttributedString.Key: Any], location: NSTextLocation, textContainer: NSTextContainer?,
        proposedLineFragment: CGRect, position: CGPoint
    ) -> CGRect {
        size(width: proposedLineFragment.width)
    }

    override func image(
        for bounds: CGRect, attributes: [NSAttributedString.Key: Any], location: NSTextLocation,
        textContainer: NSTextContainer?
    ) -> UIImage? { nil }

    func size(width: CGFloat) -> CGRect {
        let wide = max(40, floor(width) - 2)
        switch content {
        case .pill(let text, _), .text(let text, _):
            let label = PillView.measure(text, font: font)
            return CGRect(x: 0, y: font.descender, width: min(label.width, wide), height: ceil(font.lineHeight))
        case .rule:
            return CGRect(x: 0, y: 0, width: wide, height: (20 * scale).rounded())
        case .card:
            return CGRect(x: 0, y: 0, width: wide, height: ceil(CardView.font(scale).lineHeight) + (24 * scale).rounded())
        case .button:
            return CGRect(x: 0, y: 0, width: wide, height: ceil(CardView.font(scale).lineHeight) + (12 * scale).rounded())
        case .table(let rows):
            return CGRect(x: 0, y: 0, width: wide, height: TableView.height(rows, width: wide, scale: scale))
        case .image(_, _, let aspect):
            if let image = loaded, image.size.width > 0 {
                let shown = min(wide, image.size.width)
                return CGRect(x: 0, y: 0, width: shown, height: (shown * image.size.height / image.size.width).rounded())
            }
            let height = aspect.map { wide / $0 } ?? (96 * scale).rounded()
            return CGRect(x: 0, y: 0, width: wide, height: height.rounded())
        }
    }

    func view() -> UIView {
        let view: UIView
        switch content {
        case .pill(let text, let tone): view = PillView(text: text, tone: tone, font: font, mono: false)
        case .text(let text, let mono):
            view = PillView(text: text, tone: "neutral", font: mono ? .monospacedSystemFont(ofSize: font.pointSize * 0.9, weight: .regular) : font, mono: mono)
        case .rule: view = RuleView()
        case .card(let label, let icon): view = CardView(label: label, icon: icon, scale: scale)
        case .table(let rows): view = TableView(rows: rows, scale: scale)
        case .image(let src, let alt, _): view = ImageObjectView(attachment: self, src: src, alt: alt)
        case .button(let label, let event):
            let button = UIButton(type: .system, primaryAction: UIAction { [weak self] _ in self?.event?(event) })
            var configuration = UIButton.Configuration.plain()
            configuration.title = label
            configuration.image = UIImage(systemName: "chevron.right")
            configuration.imagePadding = 6
            configuration.contentInsets = NSDirectionalEdgeInsets(top: 0, leading: 0, bottom: 0, trailing: 0)
            configuration.baseForegroundColor = .secondaryLabel
            button.configuration = configuration
            button.contentHorizontalAlignment = .leading
            button.accessibilityLabel = label
            return button
        }
        view.isUserInteractionEnabled = false
        view.isAccessibilityElement = true
        view.accessibilityLabel = accessibilityLabel
        if case .image = content { view.accessibilityTraits = .image }
        return view
    }

    fileprivate func finished(_ image: UIImage?) {
        let before = loaded
        loaded = image
        failed = image == nil
        if image != nil && before == nil { resized?() }
    }
}

// MARK: Views

final class PillView: UIView {
    private let label = UILabel()

    static func measure(_ text: String, font: UIFont) -> CGSize {
        let size = (text as NSString).size(withAttributes: [.font: font.withSize(font.pointSize * 0.92)])
        return CGSize(width: ceil(size.width) + 14, height: ceil(size.height))
    }

    init(text: String, tone: String, font: UIFont, mono: Bool) {
        super.init(frame: .zero)
        label.text = text
        label.font = mono ? font : font.withSize(font.pointSize * 0.92)
        label.textAlignment = .center
        label.lineBreakMode = .byTruncatingTail
        switch tone {
        case "link": label.textColor = .link
        case "missing": label.textColor = .systemRed
        default: label.textColor = .secondaryLabel
        }
        backgroundColor = mono ? .clear : .secondarySystemFill
        addSubview(label)
    }

    required init?(coder: NSCoder) { fatalError("not decoded") }

    override func layoutSubviews() {
        super.layoutSubviews()
        layer.cornerRadius = min(bounds.height / 2, 9)
        label.frame = bounds.insetBy(dx: 7, dy: 1)
    }
}

final class RuleView: UIView {
    private let line = UIView()

    init() {
        super.init(frame: .zero)
        line.backgroundColor = .separator
        addSubview(line)
    }

    required init?(coder: NSCoder) { fatalError("not decoded") }

    override func layoutSubviews() {
        super.layoutSubviews()
        line.frame = CGRect(x: 0, y: (bounds.height / 2).rounded(), width: bounds.width, height: 1)
    }
}

final class CardView: UIView {
    private let icon = UIImageView()
    private let label = UILabel()
    private let scale: CGFloat

    static func font(_ scale: CGFloat) -> UIFont { .systemFont(ofSize: 15 * scale) }

    init(label text: String, icon name: String, scale: CGFloat) {
        self.scale = scale
        super.init(frame: .zero)
        backgroundColor = .secondarySystemBackground
        layer.cornerRadius = 10
        layer.borderWidth = 1 / UIScreen.main.scale
        layer.borderColor = UIColor.separator.cgColor
        icon.image = UIImage(systemName: name)
        icon.tintColor = .secondaryLabel
        icon.contentMode = .scaleAspectFit
        label.text = text
        label.font = Self.font(scale)
        label.textColor = .label
        label.lineBreakMode = .byTruncatingTail
        addSubview(icon)
        addSubview(label)
    }

    required init?(coder: NSCoder) { fatalError("not decoded") }

    override func layoutSubviews() {
        super.layoutSubviews()
        let side = (18 * scale).rounded()
        icon.frame = CGRect(x: 12, y: (bounds.height - side) / 2, width: side, height: side)
        label.frame = CGRect(x: icon.frame.maxX + 8, y: 0, width: bounds.width - icon.frame.maxX - 20, height: bounds.height)
    }

    override func traitCollectionDidChange(_ previous: UITraitCollection?) {
        super.traitCollectionDidChange(previous)
        layer.borderColor = UIColor.separator.resolvedColor(with: traitCollection).cgColor
    }
}

// A read-only grid: the first row is the header.
final class TableView: UIView {
    private let rows: [[String]]
    private let scale: CGFloat

    static func font(_ scale: CGFloat, header: Bool) -> UIFont {
        .systemFont(ofSize: 15 * scale, weight: header ? .semibold : .regular)
    }

    private static func padding(_ scale: CGFloat) -> CGFloat { (6 * scale).rounded() }

    private static func heights(_ rows: [[String]], width: CGFloat, scale: CGFloat) -> [CGFloat] {
        let columns = max(1, rows.map(\.count).max() ?? 1)
        let cell = width / CGFloat(columns) - 2 * padding(scale)
        return rows.enumerated().map { index, row in
            let font = Self.font(scale, header: index == 0)
            let tallest = row.map {
                ($0 as NSString).boundingRect(
                    with: CGSize(width: max(cell, 10), height: .greatestFiniteMagnitude),
                    options: [.usesLineFragmentOrigin], attributes: [.font: font], context: nil
                ).height
            }.max() ?? 0
            return ceil(max(tallest, font.lineHeight)) + 2 * padding(scale)
        }
    }

    static func height(_ rows: [[String]], width: CGFloat, scale: CGFloat) -> CGFloat {
        max(heights(rows, width: width, scale: scale).reduce(0, +), 20) + 1
    }

    init(rows: [[String]], scale: CGFloat) {
        self.rows = rows
        self.scale = scale
        super.init(frame: .zero)
        backgroundColor = .clear
        contentMode = .redraw
    }

    required init?(coder: NSCoder) { fatalError("not decoded") }

    // The row and column of the cell under a point of this view.
    func cell(at point: CGPoint) -> (row: Int, column: Int)? {
        let columns = max(1, rows.map(\.count).max() ?? 1)
        let width = (bounds.width - 1) / CGFloat(columns)
        var y: CGFloat = 0
        for (index, height) in Self.heights(rows, width: bounds.width - 1, scale: scale).enumerated() {
            if point.y >= y && point.y < y + height {
                let column = min(columns - 1, max(0, Int(point.x / width)))
                return column < rows[index].count ? (index, column) : nil
            }
            y += height
        }
        return nil
    }

    override func draw(_ rect: CGRect) {
        let columns = max(1, rows.map(\.count).max() ?? 1)
        let width = (bounds.width - 1) / CGFloat(columns)
        let heights = Self.heights(rows, width: bounds.width - 1, scale: scale)
        let padding = Self.padding(scale)
        let frame = UIBezierPath(roundedRect: bounds.insetBy(dx: 0.5, dy: 0.5), cornerRadius: 6)
        var y: CGFloat = 0.5
        for (index, row) in rows.enumerated() {
            let height = heights[index]
            if index == 0 {
                UIColor.tertiarySystemFill.setFill()
                UIBezierPath(rect: CGRect(x: 0, y: 0, width: bounds.width, height: height + 0.5)).fill()
            }
            let font = Self.font(scale, header: index == 0)
            for (column, text) in row.enumerated() {
                (text as NSString).draw(
                    with: CGRect(x: CGFloat(column) * width + padding + 0.5, y: y + padding, width: width - 2 * padding, height: height - 2 * padding),
                    options: [.usesLineFragmentOrigin, .truncatesLastVisibleLine],
                    attributes: [.font: font, .foregroundColor: UIColor.label], context: nil)
            }
            y += height
            if index < rows.count - 1 {
                UIColor.separator.setFill()
                UIRectFill(CGRect(x: 0, y: y, width: bounds.width, height: 1 / UIScreen.main.scale))
            }
        }
        UIColor.separator.setFill()
        for column in 1..<max(columns, 1) {
            UIRectFill(CGRect(x: CGFloat(column) * width, y: 0, width: 1 / UIScreen.main.scale, height: bounds.height))
        }
        UIColor.separator.setStroke()
        frame.lineWidth = 1
        frame.stroke()
    }

    override func traitCollectionDidChange(_ previous: UITraitCollection?) {
        super.traitCollectionDidChange(previous)
        setNeedsDisplay()
    }
}

// The image once loaded; until then, and when it cannot be, its alt text.
final class ImageObjectView: UIView {
    private let image = UIImageView()
    private let placeholder = UILabel()
    private let symbol = UIImageView(image: UIImage(systemName: "photo"))

    init(attachment: PlumeAttachment, src: String, alt: String) {
        super.init(frame: .zero)
        clipsToBounds = true
        layer.cornerRadius = 8
        image.contentMode = .scaleAspectFit
        placeholder.text = alt.isEmpty ? "Image" : alt
        placeholder.textColor = .secondaryLabel
        placeholder.font = .preferredFont(forTextStyle: .footnote)
        placeholder.textAlignment = .center
        placeholder.numberOfLines = 2
        symbol.tintColor = .tertiaryLabel
        symbol.contentMode = .scaleAspectFit
        for view in [image, symbol, placeholder] { addSubview(view) }
        if let loaded = attachment.loaded {
            show(loaded)
        } else {
            showPlaceholder(failed: attachment.failed)
            guard !attachment.failed else { return }
            guard let url = attachment.imageURL(src) else {
                attachment.finished(nil)
                showPlaceholder(failed: true)
                return
            }
            ImageStore.shared.load(src: src, url: url) { [weak self, weak attachment] loaded in
                attachment?.finished(loaded)
                if let loaded { self?.show(loaded) } else { self?.showPlaceholder(failed: true) }
            }
        }
    }

    required init?(coder: NSCoder) { fatalError("not decoded") }

    private func show(_ loaded: UIImage) {
        image.image = loaded
        image.isHidden = false
        placeholder.isHidden = true
        symbol.isHidden = true
        backgroundColor = .clear
    }

    private func showPlaceholder(failed: Bool) {
        image.isHidden = true
        placeholder.isHidden = false
        symbol.isHidden = false
        symbol.image = UIImage(systemName: failed ? "photo.badge.exclamationmark" : "photo")
        backgroundColor = .secondarySystemBackground
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        image.frame = bounds
        let side: CGFloat = min(28, bounds.height / 3)
        symbol.frame = CGRect(x: (bounds.width - side) / 2, y: bounds.midY - side - 2, width: side, height: side)
        placeholder.frame = CGRect(x: 8, y: bounds.midY + 2, width: bounds.width - 16, height: min(40, bounds.height / 2 - 4))
    }
}

// Images by source, loaded once and shared by every attachment that shows them.
final class ImageStore {
    static let shared = ImageStore()
    private let cache = NSCache<NSString, UIImage>()
    private var failed = Set<String>()
    private var waiting: [String: [(UIImage?) -> Void]] = [:]

    func cached(_ src: String) -> UIImage? { cache.object(forKey: src as NSString) }

    func load(src: String, url: URL, done: @escaping (UIImage?) -> Void) {
        if let image = cached(src) { return done(image) }
        if failed.contains(src) { return done(nil) }
        if waiting[src] != nil {
            waiting[src]?.append(done)
            return
        }
        waiting[src] = [done]
        let finish: (Data?) -> Void = { data in
            let image = data.flatMap { UIImage(data: $0) }?.preparingForDisplay()
            DispatchQueue.main.async { [self] in
                if let image { cache.setObject(image, forKey: src as NSString) } else { failed.insert(src) }
                let callbacks = waiting.removeValue(forKey: src) ?? []
                for callback in callbacks { callback(image) }
            }
        }
        if url.isFileURL {
            DispatchQueue.global(qos: .userInitiated).async { finish(try? Data(contentsOf: url)) }
        } else {
            URLSession.shared.dataTask(with: url) { data, response, _ in
                let ok = (response as? HTTPURLResponse).map { (200..<300).contains($0.statusCode) } ?? true
                finish(ok ? data : nil)
            }.resume()
        }
    }
}

// The sheet a tapped table cell opens: its text, plain, in a text view of its own. With `url`,
// the sheet Mod-k opens for a link's address: one line, a web address keyboard.
final class CellEditor: UIViewController {
    let text = UITextView()
    private let commit: (String) -> Void
    private let url: Bool

    init(title: String, text value: String, url: Bool = false, commit: @escaping (String) -> Void) {
        self.commit = commit
        self.url = url
        super.init(nibName: nil, bundle: nil)
        self.title = title
        text.text = value
    }

    required init?(coder: NSCoder) { fatalError("not decoded") }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        text.font = .preferredFont(forTextStyle: .body)
        text.adjustsFontForContentSizeCategory = true
        text.backgroundColor = .secondarySystemBackground
        text.layer.cornerRadius = 10
        text.textContainerInset = UIEdgeInsets(top: 10, left: 8, bottom: 10, right: 8)
        if url {
            text.keyboardType = .URL
            text.autocapitalizationType = .none
            text.autocorrectionType = .no
            text.textContainer.maximumNumberOfLines = 1
        }
        text.accessibilityLabel = title
        text.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(text)
        let guide = view.safeAreaLayoutGuide
        NSLayoutConstraint.activate([
            text.topAnchor.constraint(equalTo: guide.topAnchor, constant: 12),
            text.leadingAnchor.constraint(equalTo: guide.leadingAnchor, constant: 16),
            text.trailingAnchor.constraint(equalTo: guide.trailingAnchor, constant: -16),
            text.heightAnchor.constraint(equalToConstant: url ? 48 : 120),
        ])
        navigationItem.leftBarButtonItem = UIBarButtonItem(
            systemItem: .cancel, primaryAction: UIAction { [weak self] _ in self?.dismiss(animated: UIView.areAnimationsEnabled) })
        navigationItem.rightBarButtonItem = UIBarButtonItem(
            systemItem: .done, primaryAction: UIAction { [weak self] _ in self?.done() })
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        text.becomeFirstResponder()
    }

    func done() {
        commit(url ? text.text.trimmingCharacters(in: .whitespacesAndNewlines) : text.text)
        dismiss(animated: UIView.areAnimationsEnabled)
    }
}
