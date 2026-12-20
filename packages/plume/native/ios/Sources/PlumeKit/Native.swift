import Foundation

// What the view holds after the text view changed a block's text itself: the engine's
// `editNatively` (src/patch.ts), which it predicts the view by, so plain typing needs no patch.
// Inserted text takes `marks` when given (typed where the view just deleted text: the deleted
// text's), else the formatting of the character before it. Text typed at a decoration's edge
// stays outside it; a caret stays before it.
func editNatively(_ block: Block, from: Int, to: Int, text: String, marks: [MarkValue]? = nil) -> Block {
    let length = (text as NSString).length
    let end = from + length
    let delta = end - to
    var runs: [MarkRun] = []
    if let marks {
        for run in block.runs where run.from < from { push(&runs, run.from, min(run.to, from), run.marks) }
        if !marks.isEmpty { push(&runs, from, end, marks) }
        for run in block.runs where run.to > to { push(&runs, max(run.from, to) + delta, run.to + delta, run.marks) }
    } else {
        for run in block.runs {
            let start = run.from < from ? run.from : run.from >= to ? run.from + delta : end
            let stop = run.to < from ? run.to : run.to > to ? run.to + delta : end
            push(&runs, start, stop, run.marks)
        }
    }
    var edited = block
    edited.text = (block.text as NSString).replacingCharacters(in: NSRange(location: from, length: to - from), with: text)
    edited.runs = runs
    edited.atoms = block.atoms.compactMap { atom in
        if atom.at < from { return atom }
        guard atom.at >= to else { return nil }
        var moved = atom
        moved.at += delta
        return moved
    }
    func map(_ at: Int, _ assoc: Int) -> Int {
        let deleted = at <= from ? at : at >= to ? at - (to - from) : from
        if deleted < from { return deleted }
        if deleted > from { return deleted + length }
        return assoc < 0 ? from : from + length
    }
    edited.decorations = block.decorations.compactMap { piece in
        var moved = piece
        if piece.from == piece.to {
            moved.from = map(piece.from, -1)
            moved.to = moved.from
            return moved
        }
        moved.from = map(piece.from, 1)
        moved.to = map(piece.to, -1)
        return moved.to > moved.from ? moved : nil
    }
    return edited
}

// The marks of the character at `offset`.
func marksAt(_ block: Block, _ offset: Int) -> [MarkValue] {
    block.runs.first { $0.from <= offset && offset < $0.to }?.marks ?? []
}

private func push(_ runs: inout [MarkRun], _ from: Int, _ to: Int, _ marks: [MarkValue]) {
    guard to > from else { return }
    if let last = runs.last, last.to == from, last.marks == marks {
        runs[runs.count - 1] = MarkRun(from: last.from, to: to, marks: last.marks)
    } else {
        runs.append(MarkRun(from: from, to: to, marks: marks))
    }
}
