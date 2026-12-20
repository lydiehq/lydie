import UIKit

// Tables drawn as grids (`tables: "grid"`). One UITextView lays paragraphs out one under the other
// and UIKit owns its layout manager, so cells cannot sit side by side in it. The cells' blocks stay
// in the main text view, flat and invisible, so offsets, patches and the session are the same as
// for any block; over the room their table keeps there lies a GridView, which scrolls sideways when
// the table is wider than the page, with one CellTextView per cell block. A cell's text view types
// natively and reports to the editor like the main one; keys and selection go through the engine.
// What it costs: a selection cannot run from a paragraph into a cell (the engine's cell selection
// covers whole cells), and a cell's inline objects are drawn as pictures.

final class CellTextView: UITextView {
    var key = ""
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

    override var undoManager: UndoManager? { editor?.textView.undoManager }

    override func paste(_ sender: Any?) { editor?.pasteFromPasteboard() }
    override func copy(_ sender: Any?) { editor?.copy(cut: false) }
    override func cut(_ sender: Any?) { editor?.copy(cut: true) }
}

final class GridView: UIScrollView, UITextViewDelegate {
    let table: String
    private unowned let editor: PlumeEditor
    private(set) var views: [String: CellTextView] = [:]
    private var boxes: [String: UIView] = [:]
    // Each cell's box, by its container key: where it is, for tinting selected cells.
    private var places: [String: (row: Int, column: Int, rows: Int, columns: Int)] = [:]
    private(set) var height: CGFloat = 0

    init(table: String, editor: PlumeEditor) {
        self.table = table
        self.editor = editor
        super.init(frame: .zero)
        showsVerticalScrollIndicator = false
        alwaysBounceVertical = false
        clipsToBounds = true
    }

    required init?(coder: NSCoder) { fatalError("not decoded") }

    private struct Placed {
        let key: String
        let cell: Cell
        var blocks: [Int]
        var row = 0
        var column = 0
    }

    // Lays the table's blocks out as its grid at `width`, reusing the views of blocks it had, and
    // answers the height it takes.
    @discardableResult
    func update(blocks indices: [Int], width: CGFloat) -> CGFloat {
        let blocks = editor.blocks
        let styles = editor.styles
        guard let first = indices.first, let grid = blocks[first].gridCell?.table.style.grid else { return 0 }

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

        // Each block's text view at its cell's width, then each row as tall as its tallest cell.
        let padding = (6 * styles.scale).rounded()
        var used = Set<String>()
        var tall: [String: CGFloat] = [:]
        var rows = 0
        for placed in cells {
            let span = max(1, placed.cell.colspan)
            let inner = (lefts.indices.contains(placed.column + span - 1) ? lefts[placed.column + span - 1] + (widths[placed.column + span - 1] ?? 0) : total)
                - lefts[placed.column] - 2 * padding
            var y = padding
            for index in placed.blocks {
                let block = blocks[index]
                used.insert(block.key)
                let view = views[block.key] ?? makeView(block.key)
                if view.shown != block && view.markedTextRange == nil { show(block, in: view, cell: placed.cell) }
                let fits = view.sizeThatFits(CGSize(width: inner, height: .greatestFiniteMagnitude)).height
                view.frame = CGRect(x: padding, y: y, width: inner, height: ceil(fits))
                y += ceil(fits)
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
            box.frame = CGRect(x: lefts[placed.column], y: tops[placed.row], width: right - lefts[placed.column], height: bottom - tops[placed.row])
            box.layer.borderColor = UIColor.separator.resolvedColor(with: traitCollection).cgColor
            box.backgroundColor = placed.cell.header ? .tertiarySystemFill : .clear
            places[placed.key] = (placed.row, placed.column, bottomRow - placed.row + 1, last - placed.column + 1)
            for index in placed.blocks {
                guard let view = views[blocks[index].key] else { continue }
                if view.superview !== box { box.addSubview(view) }
            }
        }
        for (key, view) in views where !used.contains(key) {
            view.removeFromSuperview()
            views[key] = nil
        }
        for (key, box) in boxes where !boxesUsed.contains(key) {
            box.removeFromSuperview()
            boxes[key] = nil
        }
        contentSize = CGSize(width: total, height: heights.reduce(0, +))
        height = contentSize.height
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
        for (key, box) in boxes {
            guard let place = places[key] else { continue }
            let selected = area.map { $0.rows.contains(place.row) && $0.columns.contains(place.column) } ?? false
            box.layer.backgroundColor = selected ? UIColor.tintColor.withAlphaComponent(0.18).cgColor : nil
        }
        for view in views.values { view.tintColor = area == nil ? nil : .clear }
    }

    private func makeView(_ key: String) -> CellTextView {
        let view = CellTextView(frame: .zero, textContainer: nil)
        view.key = key
        view.editor = editor
        view.delegate = self
        view.isScrollEnabled = false
        view.backgroundColor = .clear
        view.textContainerInset = .zero
        view.textContainer.lineFragmentPadding = 0
        view.inputAccessoryView = editor.textView.inputAccessoryView
        view.isEditable = editor.textView.isEditable
        views[key] = view
        return view
    }

    private func show(_ block: Block, in view: CellTextView, cell: Cell) {
        let selected = view.isFirstResponder ? view.selectedRange : nil
        view.attributedText = editor.cellText(block, cell: cell)
        view.shown = block
        if let selected, NSMaxRange(selected) <= view.textStorage.length { view.selectedRange = selected }
    }

    // MARK: The cells' text views report to the editor

    func textView(_ textView: UITextView, shouldChangeTextIn range: NSRange, replacementText text: String) -> Bool {
        guard let view = textView as? CellTextView else { return true }
        return editor.cellShouldChange(view, range, text)
    }

    func textViewDidChange(_ textView: UITextView) {
        guard let view = textView as? CellTextView else { return }
        editor.cellDidChange(view)
    }

    func textViewDidChangeSelection(_ textView: UITextView) {
        guard let view = textView as? CellTextView, view.isFirstResponder else { return }
        editor.cellSelectionChanged(view)
    }

    func textViewDidBeginEditing(_ textView: UITextView) {
        guard let view = textView as? CellTextView else { return }
        editor.cellBeganEditing(view)
    }

    override func traitCollectionDidChange(_ previous: UITraitCollection?) {
        super.traitCollectionDidChange(previous)
        for box in boxes.values { box.layer.borderColor = UIColor.separator.resolvedColor(with: traitCollection).cgColor }
    }
}
