import ImageIO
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
    private let images: ImageLoader
    // The view that shows it holds it: scrolled away, it is only the store's to keep.
    private(set) weak var loaded: UIImage?
    // As it loaded: its space stays when the image is let go of.
    private(set) var loadedSize: CGSize?
    // The last try to load it ended without an image; the next view of it tries again.
    private(set) var failed = false
    // The view that shows it now.
    fileprivate var changed: (() -> Void)?
    private var asks = 0

    init(content: ObjectContent, font: UIFont, scale: CGFloat, label: String, link: LinkTarget?, images: ImageLoader) {
        self.content = content
        self.font = font
        self.scale = scale
        self.link = link
        self.images = images
        super.init(data: nil, ofType: nil)
        accessibilityLabel = label
        if case .image(let src, _, _) = content { take(images.cached(src)) }
    }

    required init?(coder: NSCoder) { fatalError("not decoded") }

    private func take(_ image: UIImage?) {
        guard let image else { return }
        loaded = image
        loadedSize = image.size
    }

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
            let isMono = if case .text(_, mono: true) = content { true } else { false }
            let label = PillView.measure(text, font: isMono ? mono : font, mono: isMono)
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
            if let size = loadedSize, size.width > 0 {
                let shown = min(wide, size.width)
                return CGRect(x: 0, y: 0, width: shown, height: (shown * size.height / size.width).rounded())
            }
            let height = aspect.map { wide / $0 } ?? (96 * scale).rounded()
            return CGRect(x: 0, y: 0, width: wide, height: height.rounded())
        }
    }

    private var mono: UIFont { .monospacedSystemFont(ofSize: font.pointSize * 0.9, weight: .regular) }

    func view() -> UIView {
        let view: UIView
        switch content {
        case .pill(let text, let tone): view = PillView(text: text, tone: tone, font: font, mono: false)
        case .text(let text, let isMono): view = PillView(text: text, tone: "neutral", font: isMono ? mono : font, mono: isMono)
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
            configuration.baseForegroundColor = PlumeColors.current.secondary
            button.configuration = configuration
            button.contentHorizontalAlignment = .leading
            button.accessibilityLabel = label
            return button
        }
        view.isUserInteractionEnabled = false
        view.isAccessibilityElement = true
        view.accessibilityLabel = accessibilityLabel
        if case .image = content { view.accessibilityTraits = .image } else if link != nil { view.accessibilityTraits = .link }
        return view
    }

    // Asked by every view made for it until it is loaded: when the page opens, and when the image
    // scrolls back. An answer may never come (the app was leaving), so a new view does not wait for
    // the last one's.
    fileprivate func ask(_ src: String) {
        if loaded == nil, let kept = images.cached(src) {
            take(kept)
            changed?()
        }
        guard loaded == nil else { return }
        asks += 1
        let number = asks
        images.load(src) { [weak self] result in
            guard let self, self.loaded == nil else { return }
            if case .image(let image) = result {
                let before = self.loadedSize
                self.take(image)
                self.failed = false
                self.changed?()
                if before != image.size { self.resized?() }
            } else if number == self.asks {
                if case .later = result { self.failed = false } else { self.failed = true }
                self.changed?()
            }
        }
    }
}

// MARK: Views

final class PillView: UIView {
    private let label = UILabel()

    static func measure(_ text: String, font: UIFont, mono: Bool = false) -> CGSize {
        let size = (text as NSString).size(withAttributes: [.font: mono ? font : font.withSize(font.pointSize * 0.92)])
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
        default: label.textColor = PlumeColors.current.secondary
        }
        backgroundColor = mono ? .clear : PlumeColors.current.fill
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
        line.backgroundColor = PlumeColors.current.line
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
        backgroundColor = PlumeColors.current.card
        layer.cornerRadius = 10
        layer.borderWidth = 1 / UIScreen.main.scale
        layer.borderColor = PlumeColors.current.line.cgColor
        icon.image = UIImage(systemName: name)
        icon.tintColor = PlumeColors.current.secondary
        icon.contentMode = .scaleAspectFit
        label.text = text
        label.font = Self.font(scale)
        label.textColor = PlumeColors.current.text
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
        layer.borderColor = PlumeColors.current.line.resolvedColor(with: traitCollection).cgColor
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

    // For VoiceOver, which finds nothing in what is only drawn.
    func cells() -> [UIAccessibilityElement] {
        let columns = max(1, rows.map(\.count).max() ?? 1)
        let width = (bounds.width - 1) / CGFloat(columns)
        var y: CGFloat = 0
        return zip(rows, Self.heights(rows, width: bounds.width - 1, scale: scale)).enumerated().flatMap { index, row in
            defer { y += row.1 }
            return row.0.enumerated().map { column, text in
                let cell = UIAccessibilityElement(accessibilityContainer: self)
                cell.accessibilityLabel = text.isEmpty ? "Empty" : text
                cell.accessibilityHint = "Row \(index + 1), column \(column + 1)"
                cell.accessibilityTraits = index == 0 ? .header : .staticText
                cell.accessibilityFrameInContainerSpace = CGRect(x: CGFloat(column) * width, y: y, width: width, height: row.1)
                return cell
            }
        }
    }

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
                PlumeColors.current.header.setFill()
                UIBezierPath(rect: CGRect(x: 0, y: 0, width: bounds.width, height: height + 0.5)).fill()
            }
            let font = Self.font(scale, header: index == 0)
            for (column, text) in row.enumerated() {
                (text as NSString).draw(
                    with: CGRect(x: CGFloat(column) * width + padding + 0.5, y: y + padding, width: width - 2 * padding, height: height - 2 * padding),
                    options: [.usesLineFragmentOrigin, .truncatesLastVisibleLine],
                    attributes: [.font: font, .foregroundColor: PlumeColors.current.text], context: nil)
            }
            y += height
            if index < rows.count - 1 {
                PlumeColors.current.line.setFill()
                UIRectFill(CGRect(x: 0, y: y, width: bounds.width, height: 1 / UIScreen.main.scale))
            }
        }
        PlumeColors.current.line.setFill()
        for column in 1..<max(columns, 1) {
            UIRectFill(CGRect(x: CGFloat(column) * width, y: 0, width: 1 / UIScreen.main.scale, height: bounds.height))
        }
        PlumeColors.current.line.setStroke()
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
        placeholder.textColor = PlumeColors.current.secondary
        placeholder.font = .preferredFont(forTextStyle: .footnote)
        placeholder.textAlignment = .center
        placeholder.numberOfLines = 2
        symbol.tintColor = PlumeColors.current.tertiary
        symbol.contentMode = .scaleAspectFit
        for view in [image, symbol, placeholder] { addSubview(view) }
        attachment.changed = { [weak self, weak attachment] in
            guard let self, let attachment else { return }
            if let loaded = attachment.loaded { self.show(loaded) } else { self.showPlaceholder(failed: attachment.failed) }
        }
        attachment.changed?()
        attachment.ask(src)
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
        backgroundColor = PlumeColors.current.fill
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        image.frame = bounds
        let side: CGFloat = min(28, bounds.height / 3)
        symbol.frame = CGRect(x: (bounds.width - side) / 2, y: bounds.midY - side - 2, width: side, height: side)
        placeholder.frame = CGRect(x: 8, y: bounds.midY + 2, width: bounds.width - 16, height: min(40, bounds.height / 2 - 4))
    }
}

// Where an image is loaded from, as the host answers for its `src`.
public enum ImageSource {
    case url(URL)
    // No such file, or an address that is no image's.
    case missing
    // Not now (offline, still being uploaded).
    case later
}

enum ImageResult {
    case image(UIImage)
    case missing
    case later
    case unreachable
}

// One editor's images: asks its host where each is, then loads it.
final class ImageLoader {
    // The page they are in: a file's name means another file on another page.
    var scope = ""
    // `fresh`: the last address did not load (a signed one ends), so one made before will not do.
    var resolve: (_ src: String, _ fresh: Bool, _ done: @escaping (ImageSource) -> Void) -> Void = { src, _, done in
        done(PlumeEditor.url(src).map(ImageSource.url) ?? .missing)
    }

    private func key(_ src: String) -> String { "\(scope)\n\(src)" }

    func cached(_ src: String) -> UIImage? { ImageStore.shared.cached(key(src)) }

    func load(_ src: String, fresh: Bool = false, done: @escaping (ImageResult) -> Void) {
        let key = key(src)
        resolve(src, fresh) { [weak self] source in
            switch source {
            case .missing: done(.missing)
            case .later: done(.later)
            case .url(let url):
                ImageStore.shared.load(key: key, url: url) { result in
                    if case .unreachable = result, !fresh, let self { return self.load(src, fresh: true, done: done) }
                    done(result)
                }
            }
        }
    }
}

// Images loaded, by page and source, shared by every attachment that shows them. Failures are not
// kept.
final class ImageStore {
    static let shared = ImageStore()
    private let cache: NSCache<NSString, UIImage> = {
        let cache = NSCache<NSString, UIImage>()
        cache.totalCostLimit = 64 << 20
        return cache
    }()
    private static let screenWidth = UIScreen.main.nativeBounds.width

    // No wider than the screen: a photo of 12 megapixels is 48 MB as it is.
    private static func decoded(_ data: Data) -> UIImage? {
        guard let source = CGImageSourceCreateWithData(data as CFData, [kCGImageSourceShouldCache: false] as CFDictionary),
            let known = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
            let width = known[kCGImagePropertyPixelWidth] as? CGFloat, let height = known[kCGImagePropertyPixelHeight] as? CGFloat
        else { return UIImage(data: data)?.preparingForDisplay() }
        // From 5 on it lies on its side.
        let shown = (known[kCGImagePropertyOrientation] as? Int ?? 1) >= 5 ? height : width
        guard shown > screenWidth else { return UIImage(data: data)?.preparingForDisplay() }
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceShouldCacheImmediately: true,
            kCGImageSourceThumbnailMaxPixelSize: (max(width, height) * screenWidth / shown).rounded(),
        ]
        return CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary).map { UIImage(cgImage: $0) }
    }
    private var waiting: [String: [(ImageResult) -> Void]] = [:]
    // Raised by `clear`: what was being loaded for the account before is not kept.
    private var generation = 0
    // Its own, so a page's images neither send nor leave the app's cookies.
    private lazy var session: URLSession = {
        let configuration = URLSessionConfiguration.default
        configuration.httpCookieStorage = nil
        configuration.urlCache = URLCache(memoryCapacity: 4 << 20, diskCapacity: 100 << 20, directory: Self.directory)
        return URLSession(configuration: configuration)
    }()
    private static let directory = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first?
        .appendingPathComponent("plume-images")

    func cached(_ key: String) -> UIImage? { cache.object(forKey: key as NSString) }

    func load(key: String, url: URL, done: @escaping (ImageResult) -> Void) {
        if let image = cached(key) { return done(.image(image)) }
        let load = "\(generation)\n\(key)\n\(url.absoluteString)"
        if waiting[load] != nil {
            waiting[load]?.append(done)
            return
        }
        waiting[load] = [done]
        let started = generation
        let finish: (Data?) -> Void = { data in
            let image = data.flatMap(Self.decoded)
            DispatchQueue.main.async { [self] in
                if let image, started == generation { cache.setObject(image, forKey: key as NSString, cost: (image.cgImage?.bytesPerRow ?? 0) * (image.cgImage?.height ?? 0)) }
                let result: ImageResult = data == nil ? .unreachable : image.map(ImageResult.image) ?? .missing
                for callback in waiting.removeValue(forKey: load) ?? [] { callback(result) }
            }
        }
        if url.isFileURL || url.scheme?.lowercased() == "data" {
            DispatchQueue.global(qos: .userInitiated).async { finish(try? Data(contentsOf: url)) }
        } else {
            session.dataTask(with: url) { data, response, _ in
                let ok = (response as? HTTPURLResponse).map { (200..<300).contains($0.statusCode) } ?? false
                finish(ok ? data : nil)
            }.resume()
        }
    }

    func clear() {
        generation += 1
        cache.removeAllObjects()
        session.getAllTasks { tasks in tasks.forEach { $0.cancel() } }
        session.configuration.urlCache?.removeAllCachedResponses()
    }
}

// The sheet a tapped table cell opens: its text, plain, in a text view of its own. With `url`,
// the sheet Mod-k opens for a link's address: one line, a web address keyboard.
final class CellEditor: UIViewController {
    let text = UITextView()
    // Why the text was not taken, or nil.
    private let commit: (String) -> String?
    private let url: Bool

    init(title: String, text value: String, url: Bool = false, commit: @escaping (String) -> String?) {
        self.commit = commit
        self.url = url
        super.init(nibName: nil, bundle: nil)
        self.title = title
        text.text = value
    }

    required init?(coder: NSCoder) { fatalError("not decoded") }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = PlumeColors.current.sheet
        text.font = .preferredFont(forTextStyle: .body)
        text.adjustsFontForContentSizeCategory = true
        text.backgroundColor = PlumeColors.current.fill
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
        if let refused = commit(url ? text.text.trimmingCharacters(in: .whitespacesAndNewlines) : text.text) {
            // The sheet stays, with what was typed.
            let alert = UIAlertController(title: nil, message: refused, preferredStyle: .alert)
            alert.addAction(UIAlertAction(title: "OK", style: .default))
            return present(alert, animated: UIView.areAnimationsEnabled)
        }
        dismiss(animated: UIView.areAnimationsEnabled)
    }
}
