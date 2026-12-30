import UIKit

// Markers, quote bars, callout fills and the views of objects: views laid over the text for the blocks near the
// screen. UIKit owns the layout manager's delegate, so they cannot be drawn by layout fragments.
// They are placed from TextKit 2's layout fragments after the text view's own layout pass, and
// kept by container key, so a pass that finds nothing moved changes nothing.

// A link in the text for VoiceOver, which has no other way to one: the text view is one element, and its actions
// are about where the caret is.
final class LinkElement: UIAccessibilityElement {
    private weak var text: UIView?
    private let place: CGRect
    private let point: CGPoint
    private let open: () -> Void

    // `place` and `point` are in `text`, which scrolls.
    init(in text: UIView, label: String, place: CGRect, point: CGPoint, open: @escaping () -> Void) {
        (self.text, self.place, self.point, self.open) = (text, place, point, open)
        super.init(accessibilityContainer: text)
        accessibilityLabel = label
        accessibilityTraits = .link
    }
    private func onScreen(_ rect: CGRect) -> CGRect { text.map { UIAccessibility.convertToScreenCoordinates(rect, in: $0) } ?? .zero }
    override var accessibilityFrame: CGRect {
        get { onScreen(place) }
        set {}
    }
    override var accessibilityActivationPoint: CGPoint {
        get { onScreen(CGRect(origin: point, size: .zero)).origin }
        set {}
    }
    override func accessibilityActivate() -> Bool {
        open()
        return true
    }
}

// The web's checkbox (`CheckboxMark` in @lydie/ui): a rounded box with a hairline, filled under its check when ticked.
final class CheckboxButton: UIButton {
    var checked = false { didSet { setNeedsDisplay() } }

    override init(frame: CGRect) {
        super.init(frame: frame)
        isOpaque = false
        contentMode = .redraw
    }
    required init?(coder: NSCoder) { fatalError() }

    override var isHighlighted: Bool { didSet { alpha = isHighlighted ? 0.6 : 1 } }

    // A finger needs more than the box; less towards the text, where a tap sets the caret.
    override func point(inside point: CGPoint, with event: UIEvent?) -> Bool {
        bounds.inset(by: UIEdgeInsets(top: -7, left: -14, bottom: -7, right: -6)).contains(point)
    }

    override func draw(_ rect: CGRect) {
        let colors = PlumeColors.current
        let side = bounds.width
        let box = UIBezierPath(roundedRect: bounds.insetBy(dx: 0.5, dy: 0.5), cornerRadius: side / 4)
        guard checked else {
            colors.box.setFill()
            box.fill()
            colors.boxEdge.setStroke()
            box.stroke()
            return
        }
        colors.checked.setFill()
        box.fill()
        // The web's polyline, "2 9 7 14 16 4" in a square of 18 that is half the box.
        let unit = side / 36
        let at = { (x: CGFloat, y: CGFloat) in CGPoint(x: side / 4 + x * unit, y: side / 4 + y * unit) }
        let check = UIBezierPath()
        check.move(to: at(2, 9))
        check.addLine(to: at(7, 14))
        check.addLine(to: at(16, 4))
        check.lineWidth = 3.5 * unit
        check.lineCapStyle = .round
        check.lineJoinStyle = .round
        colors.box.setStroke()
        check.stroke()
    }
}

final class Decorations {
    private unowned let editor: PlumeEditor
    private var views: [String: UIView] = [:]
    private var covered = CGRect.null
    private var dirty = true
    private var reorder = false
    private var placed: [String: PlumeAttachment] = [:]
    private(set) var passes = 0

    init(editor: PlumeEditor) {
        self.editor = editor
    }

    func invalidate() {
        dirty = true
        editor.textView.setNeedsLayout()
    }

    func removeAll() {
        views.values.forEach { $0.removeFromSuperview() }
        views = [:]
        placed = [:]
        invalidate()
    }

    private struct Line {
        let index: Int
        var top: CGFloat
        var firstHeight: CGFloat
        var bottom: CGFloat
    }

    private struct Group {
        var top: CGFloat
        var bottom: CGFloat
        var first: Bool
        let x: CGFloat
        let right: CGFloat
        let container: Container
        let depth: Int
    }

    func layout() {
        let view = editor.textView
        guard !editor.blocks.isEmpty, view.bounds.height > 0, let manager = view.textLayoutManager,
            let content = manager.textContentManager as? NSTextContentStorage
        else { return }
        if !dirty && covered.contains(view.bounds.insetBy(dx: 0, dy: -100)) { return }
        dirty = false
        passes += 1
        let area = view.bounds.insetBy(dx: 0, dy: -300)
        covered = area
        let inset = view.textContainerInset
        let styles = editor.styles

        // From the viewport back to the top of the area. UITextView's closestPosition answers the
        // end of the document while its own layout pass is running.
        var begin = manager.textViewportLayoutController.viewportRange?.location ?? content.documentRange.location
        var top = CGFloat.infinity
        manager.enumerateTextLayoutFragments(from: begin, options: [.reverse, .ensuresLayout]) { fragment in
            begin = fragment.rangeInElement.location
            top = fragment.layoutFragmentFrame.minY + inset.top
            return top > area.minY
        }
        // With grids on the page TextKit's viewport range can start screens above what it shows
        // (their hidden cells throw its estimates off), and walking from there lays out every
        // block between. Then start at the fragment under the area's top. Not always: asking by
        // point lays out the document up to it, which makes later edits slower.
        if top < area.minY - 4 * view.bounds.height,
            let first = manager.textLayoutFragment(for: CGPoint(x: 0, y: max(0, area.minY - inset.top))),
            first.layoutFragmentFrame.minY + inset.top <= area.minY
        {
            begin = first.rangeInElement.location
        }

        var lines: [Line] = []
        var objects: [(PlumeAttachment, CGRect)] = []
        let storage = view.textStorage
        let documentStart = content.documentRange.location
        manager.enumerateTextLayoutFragments(from: begin, options: [.ensuresLayout]) { fragment in
            let frame = fragment.layoutFragmentFrame
            if frame.minY + inset.top > area.maxY { return false }
            let offset = content.offset(from: documentStart, to: fragment.rangeInElement.location)
            guard let index = editor.locate(offset)?.index else { return false }
            let block = editor.blocks[index]
            if block.gridCell == nil && (block.kind == "atom" || !block.atoms.isEmpty) {
                let start = editor.start(index)
                for at in block.kind == "atom" ? [0] : block.atoms.map(\.at) where start + at < storage.length {
                    guard let location = content.location(documentStart, offsetBy: start + at),
                        fragment.rangeInElement.contains(location),
                        let attachment = storage.attribute(.attachment, at: start + at, effectiveRange: nil) as? PlumeAttachment
                    else { continue }
                    let box = fragment.frameForTextAttachment(at: location)
                    guard !box.isEmpty else { continue }
                    objects.append((attachment, box.offsetBy(dx: frame.minX + inset.left, dy: frame.minY + inset.top)))
                }
            }
            let firstLine = fragment.textLineFragments.first?.typographicBounds ?? CGRect(x: 0, y: 0, width: 0, height: frame.height)
            let lastLine = fragment.textLineFragments.last?.typographicBounds ?? firstLine
            let top = frame.minY + firstLine.minY + inset.top
            let bottom = frame.minY + lastLine.maxY + inset.top
            if let last = lines.last, last.index == index {
                lines[lines.count - 1].bottom = bottom
            } else {
                lines.append(Line(index: index, top: top, firstHeight: firstLine.height, bottom: bottom))
            }
            return true
        }

        let left = inset.left + view.textContainer.lineFragmentPadding
        let right = view.bounds.width - inset.right - view.textContainer.lineFragmentPadding
        var used = Set<String>()
        var groups: [String: Group] = [:]
        var order: [String] = []

        for line in lines {
            let block = editor.blocks[line.index]
            for decoration in block.decorations where decoration.from == decoration.to {
                if decoration.group == "placeholder" { continue }
                let id = "c" + decoration.id
                guard !used.contains(id),
                    let at = view.position(from: view.beginningOfDocument, offset: editor.start(line.index) + decoration.from)
                else { continue }
                used.insert(id)
                place(caret: decoration, id: id, rect: view.caretRect(for: at))
            }
            guard !block.containers.isEmpty, block.gridCell == nil else { continue }
            let geometry = styles.geometry(block)
            var tail: CGFloat = 0
            for (depth, container) in block.containers.enumerated() {
                let style = container.style
                if style.bar == true || style.fill != nil {
                    let id = (style.fill != nil ? "f" : "b") + container.key
                    if groups[id] == nil {
                        order.append(id)
                        groups[id] = Group(
                            top: line.top, bottom: line.bottom, first: false, x: left + geometry.starts[depth],
                            right: right - tail, container: container, depth: depth)
                    }
                    groups[id]!.top = min(groups[id]!.top, line.top)
                    groups[id]!.bottom = max(groups[id]!.bottom, line.bottom)
                    if depth >= block.lead { groups[id]!.first = true }
                }
                if style.fill != nil { tail += styles.fillInset }
                guard let marker = style.marker, depth >= block.lead else { continue }
                let id = "m" + container.key
                used.insert(id)
                let edge = left + geometry.ends[depth]
                let frame =
                    marker.kind == "checkbox"
                    ? CGRect(
                        x: edge - styles.checkGap - styles.check, y: (line.top + (line.firstHeight - styles.check) / 2).rounded(),
                        width: styles.check, height: styles.check)
                    : CGRect(x: edge - styles.step, y: line.top, width: styles.step - 5, height: line.firstHeight)
                place(marker: marker, id: id, key: container.key, frame: frame)
            }
        }

        // Selected blocks: one tint over them, behind the text.
        if let selection = editor.selection, selection.blocks,
            let anchor = editor.blockIndex(selection.anchor.block), let head = editor.blockIndex(selection.head.block)
        {
            let covered = lines.filter { $0.index >= min(anchor, head) && $0.index <= max(anchor, head) }
            if let top = covered.map(\.top).min(), let bottom = covered.map(\.bottom).max() {
                used.insert("s")
                let tint = views["s"] ?? {
                    let tint = UIView()
                    tint.isUserInteractionEnabled = false
                    tint.layer.cornerRadius = 6
                    add(tint, id: "s")
                    reorder = true
                    return tint
                }()
                tint.backgroundColor = UIColor.tintColor.withAlphaComponent(0.18)
                tint.frame = CGRect(x: left - 6, y: top - 3, width: right - left + 12, height: bottom - top + 6)
            }
        }

        // Grid tables: their view over the room their first cell keeps, sized to the page.
        var tables: [String: Int] = [:]
        for line in lines {
            guard let table = editor.blocks[line.index].gridCell?.table.key, tables[table] == nil else { continue }
            var first = line.index
            while first > 0, editor.blocks[first - 1].gridCell?.table.key == table { first -= 1 }
            tables[table] = first
        }
        if let active = editor.activeCell, let index = editor.blockIndex(active), let table = editor.blocks[index].gridCell?.table.key,
            tables[table] == nil
        {
            var first = index
            while first > 0, editor.blocks[first - 1].gridCell?.table.key == table { first -= 1 }
            tables[table] = first
        }
        for (table, first) in tables {
            var indices: [Int] = []
            var index = first
            while index < editor.blocks.count, editor.blocks[index].gridCell?.table.key == table {
                indices.append(index)
                index += 1
            }
            let id = "g" + table
            used.insert(id)
            let grid = views[id] as? GridView ?? {
                let grid = GridView(table: table, editor: editor)
                add(grid, id: id)
                return grid
            }()
            let block = editor.blocks[first]
            let depth = block.containers.firstIndex { $0.key == table } ?? 0
            let x = left + styles.geometry(block).starts[depth]
            let height = grid.update(blocks: indices, width: right - x)
            editor.setGridHeight(height, table: table, first: first)
            if let top = textTop(of: first, manager: manager, content: content, inset: inset) {
                let frame = CGRect(x: x, y: top - height, width: right - x, height: height)
                if grid.frame != frame { grid.frame = frame }
            }
            gridWidths[table] = right - x
        }

        // An empty text has no layout fragment to place it by: then the first line's top.
        if editor.showsPlaceholder {
            let height = ceil(styles.body.lineHeight)
            let line = lines.first { $0.index == 0 } ?? Line(index: 0, top: inset.top, firstHeight: height, bottom: inset.top + height)
            place(
                placeholder: editor.placeholder, font: styles.body,
                frame: CGRect(x: left, y: line.top, width: right - left, height: line.firstHeight), &used)
        } else if editor.isEditing, let index = editor.selection.flatMap({ editor.blockIndex($0.head.block) }),
            let decoration = editor.blocks[index].decorations.first(where: { $0.group == "placeholder" }), editor.blocks[index].gridCell == nil,
            let at = view.position(from: view.beginningOfDocument, offset: editor.start(index))
        {
            let caret = view.caretRect(for: at)
            place(
                placeholder: decoration.attrs["text"]?.string, font: styles.font(styles.shape(editor.blocks[index], next: nil).font),
                frame: CGRect(x: caret.minX, y: caret.minY, width: right - caret.minX, height: caret.height), &used)
        }

        for (attachment, frame) in objects {
            let id = "o\(ObjectIdentifier(attachment).hashValue)"
            used.insert(id)
            let object = views[id] ?? {
                let object = attachment.view()
                add(object, id: id)
                return object
            }()
            placed[id] = attachment
            if object.frame != frame { object.frame = frame }
            let selected = attachment === editor.selectedObject && editor.isEditing
            object.layer.borderWidth = selected ? 2 : 0
            object.layer.borderColor = selected ? view.tintColor.cgColor : nil
            if selected && object.layer.cornerRadius == 0 { object.layer.cornerRadius = 4 }
        }

        let padding = styles.fillPadding
        for id in order {
            guard let group = groups[id] else { continue }
            used.insert(id)
            if group.first, let fold = group.container.style.fold {
                let isTitled = group.container.style.title != nil
                let title = styles.titleHeight(group.container)
                let button = "z" + group.container.key
                used.insert(button)
                // A titled one is folded by a tap anywhere on its title.
                place(
                    fold: fold, title: group.container.style.title, id: button, key: group.container.key,
                    frame: isTitled
                        ? CGRect(x: group.x, y: group.top - padding - title, width: group.right - group.x, height: title + padding)
                        : CGRect(x: group.right - styles.step - padding, y: group.top - padding, width: styles.step + padding, height: styles.body.lineHeight + 2 * padding))
            }
            if group.container.style.fill != nil {
                let title = group.first ? styles.titleHeight(group.container) : 0
                let frame = CGRect(
                    x: group.x, y: group.top - padding - title, width: group.right - group.x,
                    height: group.bottom - group.top + 2 * padding + title)
                place(fill: group.container, id: id, frame: frame, title: group.first ? group.container.style.title : nil, depth: group.depth)
            } else {
                let frame = CGRect(x: group.x + 4, y: group.top - 2, width: 3, height: group.bottom - group.top + 4)
                place(bar: id, frame: frame)
            }
        }

        for (id, stale) in views where !used.contains(id) {
            stale.removeFromSuperview()
            views[id] = nil
            placed[id] = nil
        }
        // Behind the text, and an outer callout behind the ones inside it.
        if reorder {
            reorder = false
            if let tint = views["s"] { view.sendSubviewToBack(tint) }
            for fill in views.filter({ $0.key.hasPrefix("f") }).map(\.value).sorted(by: { $0.tag > $1.tag }) {
                view.sendSubviewToBack(fill)
            }
        }
    }

    // A list item turned into a task keeps its key, and the view of its bullet with it.
    private func marker<View: UIView>(_ id: String, make: () -> View) -> View {
        if let view = views[id] as? View { return view }
        views[id]?.removeFromSuperview()
        let view = make()
        add(view, id: id)
        return view
    }

    private func place(marker: Marker, id: String, key: String, frame: CGRect) {
        let styles = editor.styles
        if marker.kind == "checkbox" {
            let button: CheckboxButton = self.marker(id) {
                let button = CheckboxButton(frame: frame)
                button.addAction(UIAction { [weak editor] _ in editor?.toggle(container: key) }, for: .touchUpInside)
                return button
            }
            let checked = marker.checked == true
            if button.checked != checked { button.checked = checked }
            button.accessibilityLabel = checked ? "checked" : "not checked"
            button.accessibilityTraits = .button
            if button.frame != frame { button.frame = frame }
            return
        }
        let label: UILabel = self.marker(id) {
            let label = UILabel()
            label.textAlignment = .right
            label.textColor = PlumeColors.current.secondary
            label.adjustsFontSizeToFitWidth = true
            return label
        }
        let text = marker.kind == "number" ? "\(marker.value ?? 1)." : "•"
        if label.text != text { label.text = text }
        if label.font != styles.body { label.font = styles.body }
        label.accessibilityLabel = marker.kind == "number" ? text : "bullet"
        if label.frame != frame { label.frame = frame }
    }

    private func place(placeholder text: String?, font: UIFont, frame: CGRect, _ used: inout Set<String>) {
        used.insert("p")
        let label = views["p"] as? UILabel ?? {
            let label = UILabel()
            label.textColor = PlumeColors.current.tertiary
            label.isUserInteractionEnabled = false
            label.isAccessibilityElement = false
            add(label, id: "p")
            return label
        }()
        label.text = text
        label.font = font
        label.frame = frame
    }

    private func place(fold: String, title: String?, id: String, key: String, frame: CGRect) {
        let button = views[id] as? UIButton ?? {
            let button = UIButton(primaryAction: UIAction { [weak editor] _ in editor?.toggle(container: key) })
            button.contentHorizontalAlignment = .trailing
            button.tintColor = PlumeColors.current.secondary
            var configuration = UIButton.Configuration.plain()
            configuration.contentInsets = NSDirectionalEdgeInsets(top: 0, leading: 0, bottom: 0, trailing: editor.styles.fillPadding)
            button.configuration = configuration
            add(button, id: id)
            return button
        }()
        let isOpen = fold == "open"
        let size = UIImage.SymbolConfiguration(font: editor.styles.titleFont, scale: .small)
        button.configuration?.image = UIImage(systemName: isOpen ? "chevron.down" : "chevron.right", withConfiguration: size)
        button.accessibilityLabel = title ?? "Toggle"
        button.accessibilityValue = isOpen ? "expanded" : "collapsed"
        if button.frame != frame { button.frame = frame }
    }

    // Someone else's caret: a thin line in their colour with their name above it.
    private func place(caret decoration: Decoration, id: String, rect: CGRect) {
        let color = Styles.color(decoration, alpha: 1)
        let name = decoration.attrs["name"]?.string ?? decoration.attrs["label"]?.string
        let caret = views[id] ?? {
            let caret = UIView()
            caret.isUserInteractionEnabled = false
            let line = UIView()
            let label = UILabel()
            label.font = .systemFont(ofSize: 11, weight: .semibold)
            label.textColor = .white
            label.textAlignment = .center
            label.layer.cornerRadius = 4
            label.layer.masksToBounds = true
            caret.addSubview(line)
            caret.addSubview(label)
            add(caret, id: id)
            return caret
        }()
        guard let line = caret.subviews.first, let label = caret.subviews.last as? UILabel else { return }
        line.backgroundColor = color
        label.backgroundColor = color
        label.text = name
        label.isHidden = name == nil
        caret.accessibilityLabel = name.map { "\($0)'s cursor" } ?? "cursor"
        let width = name.map { ceil(($0 as NSString).size(withAttributes: [.font: label.font!]).width) + 8 } ?? 0
        caret.frame = CGRect(x: rect.minX - 1, y: rect.minY - 14, width: max(2, width), height: rect.height + 14)
        line.frame = CGRect(x: 0, y: 14, width: 2, height: rect.height)
        label.frame = CGRect(x: 0, y: 0, width: width, height: 14)
    }

    private func place(bar id: String, frame: CGRect) {
        let bar = views[id] ?? {
            let bar = UIView()
            bar.backgroundColor = PlumeColors.current.bar
            bar.layer.cornerRadius = 1.5
            bar.isUserInteractionEnabled = false
            add(bar, id: id)
            return bar
        }()
        if bar.frame != frame { bar.frame = frame }
    }

    private static func tint(_ fill: String) -> UIColor {
        switch fill {
        case "info": return .systemBlue
        case "warning": return .systemOrange
        case "danger": return .systemRed
        case "success": return .systemGreen
        default: return .systemGray
        }
    }

    private func place(fill container: Container, id: String, frame: CGRect, title: String?, depth: Int) {
        let fill = container.style.fill ?? "neutral"
        let box = views[id] ?? {
            let box = UIView()
            box.layer.cornerRadius = 10
            box.isUserInteractionEnabled = false
            box.addSubview(UILabel())
            add(box, id: id)
            reorder = true
            return box
        }()
        box.tag = depth
        let tint = Self.tint(fill)
        box.backgroundColor = tint.withAlphaComponent(fill == "neutral" ? 0.12 : 0.13)
        if box.frame != frame { box.frame = frame }
        if let label = box.subviews.first as? UILabel {
            label.isHidden = title == nil
            label.text = title
            label.font = editor.styles.titleFont
            label.textColor = fill == "neutral" ? PlumeColors.current.secondary : tint
            let padding = editor.styles.fillPadding
            label.frame = CGRect(
                x: editor.styles.fillInset, y: padding, width: frame.width - 2 * editor.styles.fillInset,
                height: ceil(editor.styles.titleFont.lineHeight))
        }
    }

    private func add(_ view: UIView, id: String) {
        editor.textView.addSubview(view)
        views[id] = view
    }

    // The object drawn under a point of the text view, and its view.
    func object(at point: CGPoint) -> (PlumeAttachment, UIView)? {
        for (id, attachment) in placed {
            if let view = views[id], view.frame.contains(point) { return (attachment, view) }
        }
        return nil
    }

    // Where a block's first line of text begins, in the text view.
    private func textTop(of index: Int, manager: NSTextLayoutManager, content: NSTextContentStorage, inset: UIEdgeInsets) -> CGFloat? {
        guard let location = content.location(content.documentRange.location, offsetBy: editor.start(index)),
            let fragment = manager.textLayoutFragment(for: location)
        else { return nil }
        manager.ensureLayout(for: fragment.rangeInElement)
        let line = fragment.textLineFragments.first?.typographicBounds ?? .zero
        return fragment.layoutFragmentFrame.minY + line.minY + inset.top
    }

    func grid(for table: String) -> GridView? { views["g" + table] as? GridView }

    private var gridWidths: [String: CGFloat] = [:]

    // The drawn grids laid out again now: the cell editor moved to or from one of their cells.
    func refreshGrids() {
        for grid in grids {
            guard let any = editor.blockIndex(grid.anyBlock), let width = gridWidths[grid.table] else { continue }
            let indices = editor.gridIndices(of: any)
            guard !indices.isEmpty else { continue }
            let height = grid.update(blocks: indices, width: width, force: true)
            if height != grid.frame.height {
                editor.setGridHeight(height, table: grid.table, first: indices[0])
                grid.frame.size.height = height
            }
        }
    }

    // What a cell's grid shows for a block: the cell editor's text, or the label's.
    func cellText(_ key: String) -> String? {
        if editor.boundCell == key { return editor.cellEditor.textStorage.string }
        for grid in grids { if let label = grid.labels[key] { return label.block?.text } }
        return nil
    }

    // What VoiceOver finds beside the text, from the top: a text view is one element, and hides what lies in it.
    var accessible: [Any] {
        views.values.filter { !$0.isHidden }.sorted { ($0.frame.minY, $0.frame.minX) < ($1.frame.minY, $1.frame.minX) }.flatMap { view -> [Any] in
            switch view {
            case let table as TableView: table.cells()
            case let grid as GridView:
                grid.labels.values.filter { !$0.isHidden }.map { ($0, $0.convert($0.bounds.origin, to: grid)) }
                    .sorted { ($0.1.y, $0.1.x) < ($1.1.y, $1.1.x) }.map { $0.0.object?.view ?? $0.0 }
            case is UIButton, is ImageObjectView: [view]
            default: []
            }
        }
    }

    var grids: [GridView] { views.values.compactMap { $0 as? GridView } }

    // For tests and accessibility checks: the views drawn now, by kind.
    func drawn() -> [String: UIView] { views }
}
