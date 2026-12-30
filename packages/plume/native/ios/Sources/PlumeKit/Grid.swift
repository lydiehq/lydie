import UIKit

// Tables drawn as grids (`tables: "grid"`). One UITextView lays paragraphs out one under the other
// and UIKit owns its layout manager, so cells cannot sit side by side in it. The cells' blocks stay
// in the main text view, flat and invisible, so offsets, patches and the session are the same as
// for any block; over the room their table keeps there lies a GridView, which scrolls sideways when
// the table is wider than the page. Its cells are drawn as static text (`CellLabel`), measured
// only when their block changes; the cell being edited gets the editor's one `CellTextView`, moved
// there, so going from cell to cell never moves the keyboard to another view.
// What it costs: a selection cannot run from a paragraph into a cell (the engine's cell selection
// covers whole cells), and a cell's inline objects are drawn as pictures.

final class CellTextView: UITextView {
    var key = ""
    // Whether its tint is clear, for selected cells (see `PlumeEditor.caretHidden`).
    var caretHidden = false
    // The block as the view shows it: a block that differs is drawn again.
    var shown: Block?
    weak var editor: PlumeEditor?
    private var taken = Set<UIPress>()

    // A Backspace with nothing before it asks no delegate; the engine decides what it does.
    override func deleteBackward() {
        if selectedRange.location == 0 && selectedRange.length == 0, let editor {
            editor.cellBackspaceAtStart(self)
            return
        }
        super.deleteBackward()
    }

    override func setMarkedText(_ markedText: String?, selectedRange: NSRange) {
        if let markedText, !markedText.isEmpty, markedTextRange == nil, editor?.cellComposes(self, markedText) == true { return }
        isMarking = true
        super.setMarkedText(markedText, selectedRange: selectedRange)
        isMarking = false
        editor?.cellDidChange(self)
    }
    // UIKit tells of the first letter before it says that it is marked.
    private(set) var isMarking = false

    override func pressesBegan(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        var rest = Set<UIPress>()
        for press in presses {
            if markedTextRange == nil, let key = press.key, let name = PlumeTextView.name(key),
                editor?.cellKey(name, in: self) == true
            {
                taken.insert(press)
            } else {
                rest.insert(press)
            }
        }
        if !rest.isEmpty { super.pressesBegan(rest, with: event) }
    }

    override func pressesEnded(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        let rest = presses.subtracting(taken)
        taken.subtract(presses)
        if !rest.isEmpty { super.pressesEnded(rest, with: event) }
    }

    override func pressesCancelled(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        let rest = presses.subtracting(taken)
        taken.subtract(presses)
        if !rest.isEmpty { super.pressesCancelled(rest, with: event) }
    }

    override func unmarkText() {
        super.unmarkText()
        editor?.cellCompositionCommitted(self)
    }

    override var undoManager: UndoManager? { editor?.textView.undoManager }

    override func paste(_ sender: Any?) { editor?.pasteFromPasteboard() }
    override func canPerformAction(_ action: Selector, withSender sender: Any?) -> Bool {
        if action == #selector(paste(_:)) { return isEditable && editor?.textView.canPaste == true }
        return super.canPerformAction(action, withSender: sender)
    }
    override func copy(_ sender: Any?) { editor?.copy(cut: false) }
    override func cut(_ sender: Any?) { editor?.copy(cut: true) }
}

// A cell's text when it is not being edited.
final class CellLabel: UIView {
    private(set) var block: Block?
    private(set) var text = NSAttributedString()
    private var measured: (width: CGFloat, height: CGFloat)?
    // A block that is an object, with the view that draws it.
    private(set) var object: (attachment: PlumeAttachment, view: UIView)?

    override init(frame: CGRect) {
        super.init(frame: frame)
        isOpaque = false
        backgroundColor = .clear
        contentMode = .redraw
        isUserInteractionEnabled = false
        isAccessibilityElement = true
    }

    required init?(coder: NSCoder) { fatalError("not decoded") }

    func show(_ block: Block, text: () -> NSAttributedString, object made: () -> PlumeAttachment) {
        guard block != self.block else { return }
        self.block = block
        object?.view.removeFromSuperview()
        object = nil
        if block.kind == "atom" {
            let attachment = made()
            let view = attachment.view()
            addSubview(view)
            object = (attachment, view)
            self.text = NSAttributedString()
        } else {
            self.text = text()
        }
        measured = nil
        isAccessibilityElement = object == nil
        accessibilityLabel = block.text
        setNeedsDisplay()
    }

    // The cell editor is on the object: a ring, as in the page.
    func ring(_ selected: Bool) {
        guard let view = object?.view else { return }
        view.layer.borderWidth = selected ? 2 : 0
        view.layer.borderColor = selected ? tintColor.cgColor : nil
    }

    // The height the text takes at `width`, as a text view with no insets lays it out.
    func height(at width: CGFloat, empty: () -> NSAttributedString) -> CGFloat {
        if let object {
            let size = object.attachment.size(width: width + 2)
            object.view.frame = CGRect(origin: .zero, size: size.size)
            return ceil(size.height)
        }
        if let measured, measured.width == width { return measured.height }
        let sample = text.length > 0 ? text : empty()
        let height = ceil(sample.boundingRect(
            with: CGSize(width: width, height: .greatestFiniteMagnitude),
            options: [.usesLineFragmentOrigin, .usesFontLeading], context: nil
        ).height)
        measured = (width, height)
        return height
    }

    override func draw(_ rect: CGRect) {
        text.draw(with: bounds, options: [.usesLineFragmentOrigin, .usesFontLeading], context: nil)
    }

    override func traitCollectionDidChange(_ previous: UITraitCollection?) {
        super.traitCollectionDidChange(previous)
        setNeedsDisplay()
    }
}

final class GridView: UIScrollView {
    let table: String
    private unowned let editor: PlumeEditor
    // The cells' text, by block key.
    private(set) var labels: [String: CellLabel] = [:]
    private var boxes: [String: UIView] = [:]
    // The marker beside a list item in a cell, by the key of the block it is beside.
    private var markers: [String: UILabel] = [:]
    // Each cell's box, by its container key: where it is, for tinting selected cells.
    private var places: [String: (row: Int, column: Int, rows: Int, columns: Int)] = [:]
    // What the grid was last laid out from: the same again lays out nothing.
    private var drawn: (blocks: [Block], width: CGFloat, bound: String?)?
    private(set) var height: CGFloat = 0
    // A block of the table, to find it again after the blocks around it change.
    private(set) var anyBlock = ""

    init(table: String, editor: PlumeEditor) {
        self.table = table
        self.editor = editor
        super.init(frame: .zero)
        showsVerticalScrollIndicator = false
        alwaysBounceVertical = false
        clipsToBounds = true
        addGestureRecognizer(UITapGestureRecognizer(target: self, action: #selector(tapped(_:))))
    }

    required init?(coder: NSCoder) { fatalError("not decoded") }

    private struct Placed {
        let key: String
        let cell: Cell
        var blocks: [Int]
        var row = 0
        var column = 0
    }

    // A tap on a cell puts the cell editor there, its caret where the tap was.
    @objc private func tapped(_ tap: UITapGestureRecognizer) {
        guard editor.textView.isEditable else { return }
        for (key, marker) in markers where marker.bounds.insetBy(dx: -6, dy: -4).contains(tap.location(in: marker)) {
            guard let index = editor.blockIndex(key),
                let task = editor.blocks[index].containers.last(where: { $0.style.marker?.kind == "checkbox" })
            else { continue }
            return editor.toggle(container: task.key)
        }
        for (key, label) in labels where !label.isHidden {
            guard let box = label.superview, box.bounds.contains(tap.location(in: box)) else { continue }
            let point = tap.location(in: label)
            guard point.y >= -6, point.y <= label.bounds.height + 6 || box.subviews.filter({ $0 is CellLabel }).last === label
            else { continue }
            editor.enterCell(key, at: tap.location(in: self))
            return
        }
    }

    // Lays the table's blocks out as its grid at `width`, and answers the height it takes. Nothing
    // is done when its blocks, the width and the cell being edited are what they were.
    @discardableResult
    func update(blocks indices: [Int], width: CGFloat, force: Bool = false) -> CGFloat {
        let blocks = editor.blocks
        let current = indices.map { blocks[$0] }
        let editing = editor.boundCell.flatMap { key in current.contains { $0.key == key } ? key : nil }
        if !force, let drawn, drawn.width == width, drawn.bound == editing, drawn.blocks == current { return height }
        drawn = (current, width, editing)
        let styles = editor.styles
        guard let first = indices.first, let grid = blocks[first].gridCell?.table.style.grid else { return 0 }
        anyBlock = blocks[first].key

        // The cells, in the order their blocks come: row by row, left to right.
        var cells: [Placed] = []
        for index in indices {
            guard let found = blocks[index].gridCell else { continue }
            let key = blocks[index].containers[found.depth].key
            if cells.last?.key == key { cells[cells.count - 1].blocks.append(index) } else {
                cells.append(Placed(key: key, cell: found.cell, blocks: [index]))
            }
        }
        // Cells arrive left to right: each takes the next column its row has free; one spanning
        // rows from above pushes it on.
        var taken = Set<[Int]>()
        var columns = grid.columns
        var cursor = (row: -1, column: 0)
        for position in cells.indices {
            let cell = cells[position].cell
            if cursor.row != cell.row { cursor = (cell.row, 0) }
            while taken.contains([cell.row, cursor.column]) { cursor.column += 1 }
            cells[position].row = cell.row
            cells[position].column = cursor.column
            for row in cell.row..<(cell.row + max(1, cell.rowspan)) {
                for spanned in cursor.column..<(cursor.column + max(1, cell.colspan)) { taken.insert([row, spanned]) }
            }
            cursor.column += max(1, cell.colspan)
            columns = max(columns, cursor.column)
        }

        // Columns with a width keep it; the rest share what is left, never narrower than a word.
        let narrowest = (96 * styles.scale).rounded()
        var widths = (0..<columns).map { column in grid.widths.indices.contains(column) ? grid.widths[column] : nil }
        let fixed = widths.compactMap { $0 }.reduce(0, +)
        let free = widths.filter { $0 == nil }.count
        let share = free > 0 ? max(narrowest, floor((width - fixed) / CGFloat(free))) : 0
        widths = widths.map { $0 ?? share }
        let lefts = widths.indices.map { column in widths[..<column].compactMap { $0 }.reduce(0, +) }
        let total = widths.compactMap { $0 }.reduce(0, +)

        // Each block's text at its cell's width, then each row as tall as its tallest cell.
        let padding = (6 * styles.scale).rounded()
        let gap = (4 * styles.scale).rounded()
        var marked = Set<String>()
        var used = Set<String>()
        var frames: [String: CGRect] = [:]
        var tall: [String: CGFloat] = [:]
        var rows = 0
        let cellEditor = editing.map { _ in editor.cellEditor }
        for placed in cells {
            let span = max(1, placed.cell.colspan)
            let inner = (lefts.indices.contains(placed.column + span - 1) ? lefts[placed.column + span - 1] + (widths[placed.column + span - 1] ?? 0) : total)
                - lefts[placed.column] - 2 * padding
            var y = padding
            for index in placed.blocks {
                let block = blocks[index]
                used.insert(block.key)
                let label = labels[block.key] ?? makeLabel(block.key)
                label.show(block, text: { editor.cellText(block, cell: placed.cell) }, object: { editor.cellObject(block) })
                label.ring(block.key == editing)
                // What the block is in inside its cell (a list, a quote) indents it.
                let depth = block.gridCell?.depth ?? 0
                let geometry = styles.geometry(block)
                let indent = min(geometry.indent - geometry.ends[depth], max(0, inner - 40))
                let wide = inner - indent
                var fits = label.height(at: wide) { editor.cellText(block, cell: placed.cell, sample: true) }
                if block.key == editing, label.object == nil, let cellEditor {
                    fits = max(fits, ceil(cellEditor.sizeThatFits(CGSize(width: wide, height: .greatestFiniteMagnitude)).height))
                }
                if index != placed.blocks.first { y += gap }
                frames[block.key] = CGRect(x: padding + indent, y: y, width: wide, height: fits)
                if let at = block.containers.indices.last(where: { $0 > depth && $0 >= block.lead && block.containers[$0].style.marker != nil }),
                    let marker = block.containers[at].style.marker
                {
                    marked.insert(block.key)
                    let beside = markers[block.key] ?? UILabel()
                    markers[block.key] = beside
                    beside.font = styles.body
                    beside.textColor = PlumeColors.current.secondary
                    beside.textAlignment = .right
                    beside.adjustsFontSizeToFitWidth = true
                    switch marker.kind {
                    case "number": beside.text = "\(marker.value ?? 1)."
                    case "checkbox": beside.text = marker.checked == true ? "\u{2611}\u{FE0E}" : "\u{2610}"
                    default: beside.text = "\u{2022}"
                    }
                    beside.accessibilityLabel = marker.kind == "checkbox" ? (marker.checked == true ? "checked" : "not checked") : beside.text
                    beside.frame = CGRect(
                        x: padding + geometry.ends[at] - geometry.ends[depth] - styles.step, y: y,
                        width: styles.step - 5, height: ceil(styles.body.lineHeight))
                }
                y += fits
            }
            tall[placed.key] = y + padding
            rows = max(rows, placed.row + max(1, placed.cell.rowspan))
        }
        var heights = Array(repeating: CGFloat(0), count: rows)
        for placed in cells where placed.cell.rowspan <= 1 {
            heights[placed.row] = max(heights[placed.row], tall[placed.key] ?? 0)
        }
        let tops = heights.indices.map { row in heights[..<row].reduce(0, +) }

        var boxesUsed = Set<String>()
        places = [:]
        for placed in cells {
            boxesUsed.insert(placed.key)
            let box = boxes[placed.key] ?? {
                let box = UIView()
                box.layer.borderWidth = 1 / UIScreen.main.scale
                addSubview(box)
                boxes[placed.key] = box
                return box
            }()
            let span = max(1, placed.cell.colspan)
            let last = min(placed.column + span, widths.count) - 1
            let right = lefts[last] + (widths[last] ?? 0)
            let bottomRow = min(placed.row + max(1, placed.cell.rowspan), rows) - 1
            let bottom = tops[bottomRow] + heights[bottomRow]
            let frame = CGRect(x: lefts[placed.column], y: tops[placed.row], width: right - lefts[placed.column], height: bottom - tops[placed.row])
            if box.frame != frame { box.frame = frame }
            box.layer.borderColor = PlumeColors.current.line.resolvedColor(with: traitCollection).cgColor
            box.backgroundColor = placed.cell.header ? PlumeColors.current.header : .clear
            places[placed.key] = (placed.row, placed.column, bottomRow - placed.row + 1, last - placed.column + 1)
            for index in placed.blocks {
                let key = blocks[index].key
                guard let label = labels[key], let frame = frames[key] else { continue }
                if label.superview !== box { box.addSubview(label) }
                if label.frame != frame { label.frame = frame }
                label.isHidden = key == editing && label.object == nil
                if let marker = markers[key], marked.contains(key), marker.superview !== box { box.addSubview(marker) }
                if key == editing, let cellEditor {
                    if cellEditor.superview !== box { box.addSubview(cellEditor) }
                    if cellEditor.frame != frame { cellEditor.frame = frame }
                }
            }
        }
        for (key, label) in labels where !used.contains(key) {
            label.removeFromSuperview()
            labels[key] = nil
        }
        for (key, marker) in markers where !marked.contains(key) {
            marker.removeFromSuperview()
            markers[key] = nil
        }
        for (key, box) in boxes where !boxesUsed.contains(key) {
            box.removeFromSuperview()
            boxes[key] = nil
        }
        let size = CGSize(width: total, height: heights.reduce(0, +))
        if contentSize != size { contentSize = size }
        height = size.height
        tint()
        return height
    }

    var tintedCells: Int { boxes.values.filter { $0.layer.backgroundColor != nil }.count }

    // The cells of a `cells` selection, tinted; no caret while it lasts.
    func tint() {
        let blocks = editor.blocks
        var area: (rows: ClosedRange<Int>, columns: ClosedRange<Int>)?
        if let selection = editor.selection, selection.cells,
            let a = editor.blockIndex(selection.anchor.block), let h = editor.blockIndex(selection.head.block),
            let from = blocks[a].gridCell, let to = blocks[h].gridCell, from.table.key == table,
            let start = places[blocks[a].containers[from.depth].key], let end = places[blocks[h].containers[to.depth].key]
        {
            area = (
                min(start.row, end.row)...max(start.row + start.rows - 1, end.row + end.rows - 1),
                min(start.column, end.column)...max(start.column + start.columns - 1, end.column + end.columns - 1)
            )
        }
        // A text selection running through the whole table selects all of it.
        var whole = false
        if area == nil, let selection = editor.selection, !selection.cells, !selection.blocks,
            let a = editor.blockIndex(selection.anchor.block), let h = editor.blockIndex(selection.head.block),
            let firstKey = drawn?.blocks.first?.key, let lastKey = drawn?.blocks.last?.key,
            let first = editor.blockIndex(firstKey), let last = editor.blockIndex(lastKey)
        {
            whole = min(a, h) < first && max(a, h) > last
        }
        for (key, box) in boxes {
            guard let place = places[key] else { continue }
            let selected = whole || (area.map { $0.rows.contains(place.row) && $0.columns.contains(place.column) } ?? false)
            let color = selected ? UIColor.tintColor.withAlphaComponent(0.18).cgColor : nil
            if box.layer.backgroundColor != color { box.layer.backgroundColor = color }
        }
        if let editing = drawn?.bound, let label = labels[editing] {
            let clear = area != nil || label.object != nil
            let cell = editor.cellEditor
            if cell.caretHidden != clear {
                cell.caretHidden = clear
                cell.tintColor = clear ? .clear : nil
            }
        }
    }

    private func makeLabel(_ key: String) -> CellLabel {
        let label = CellLabel()
        labels[key] = label
        return label
    }

    override func traitCollectionDidChange(_ previous: UITraitCollection?) {
        super.traitCollectionDidChange(previous)
        for box in boxes.values { box.layer.borderColor = PlumeColors.current.line.resolvedColor(with: traitCollection).cgColor }
    }
}

// The cell editor's delegate: what it does goes to the editor as a cell's edits.
final class CellEditorDelegate: NSObject, UITextViewDelegate {
    unowned let editor: PlumeEditor

    init(editor: PlumeEditor) { self.editor = editor }

    func textView(_ textView: UITextView, shouldChangeTextIn range: NSRange, replacementText text: String) -> Bool {
        guard let view = textView as? CellTextView, !view.key.isEmpty else { return true }
        return editor.cellShouldChange(view, range, text)
    }

    func textView(_: UITextView, editMenuForTextIn range: NSRange, suggestedActions: [UIMenuElement]) -> UIMenu? { editor.editMenu(range, suggestedActions) }
    func textViewDidChange(_ textView: UITextView) {
        guard let view = textView as? CellTextView, !view.key.isEmpty else { return }
        editor.cellDidChange(view)
    }

    func textViewDidChangeSelection(_ textView: UITextView) {
        guard let view = textView as? CellTextView, view.isFirstResponder, !view.key.isEmpty else { return }
        editor.cellSelectionChanged(view)
    }

    func textViewDidBeginEditing(_ textView: UITextView) {
        guard let view = textView as? CellTextView, !view.key.isEmpty else { return }
        editor.cellBeganEditing(view)
    }
}
