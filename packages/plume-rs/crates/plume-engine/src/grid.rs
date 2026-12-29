//! Tables drawn as grids: the table, its rows and its cells are containers, so a cell's paragraphs
//! are ordinary blocks. The keys are prosemirror-tables' and TipTap's table keymap's.

use std::any::Any;
use std::collections::HashSet;
use std::sync::Arc;

use plume_model::{
    Fragment, LeafText, Node, NodeType, Object, ResolvedPos, Result, Slice, Str, Value,
};
use plume_state::{
    Bookmark, CustomBookmark, CustomSelection, EditorState, Selection, SelectionRange, Transaction,
};
use plume_transform::{Mappable, Transform, can_split};

use crate::block_selection::{select_around, slice_of};
use crate::commands::Dispatch;
use crate::copy_of::copies_of;
use crate::lines::as_one_line;
use crate::names::{Cx, Names, NodeRole};
use crate::types::Containers;
use crate::util::{attr_named, lines, missing, nullish, to_number};

/// Where each cell is: `map[row * width + column]` is the offset of the cell covering that slot from
/// the table's start, -1 where a row is short.
struct Grid {
    width: usize,
    height: usize,
    map: Vec<i64>,
}

#[derive(Clone, Copy)]
struct Rect {
    left: i64,
    top: i64,
    right: i64,
    bottom: i64,
}

fn span(cell: &Node, name: &str) -> usize {
    let value = attr_named(cell.attrs(), name);
    let value = if nullish(value) { 1.0 } else { to_number(value) };
    if value.fract() == 0.0 && value > 0.0 { value as usize } else { 1 }
}

fn grid_of(table: &Node) -> Grid {
    let height = table.child_count();
    let mut slots: Vec<Vec<Option<i64>>> = vec![Vec::new(); height];
    let mut pos = 0;
    for (row, line) in table.children().enumerate() {
        let mut at = pos + 1;
        let mut column = 0;
        for cell in line.children() {
            while slots[row].get(column).is_some_and(Option::is_some) {
                column += 1;
            }
            let (across, down) = (span(cell, "colspan"), span(cell, "rowspan"));
            for slot in &mut slots[row..height.min(row.saturating_add(down))] {
                if slot.len() < column + across {
                    slot.resize(column + across, None);
                }
                // A place another cell has taken is that one's.
                slot[column..column + across].iter_mut().for_each(|own| {
                    own.get_or_insert(at);
                });
            }
            column += across;
            at += cell.node_size();
        }
        pos += line.node_size();
    }
    let width = slots.iter().map(Vec::len).max().unwrap_or(0);
    let mut map = Vec::with_capacity(width * height);
    for row in &slots {
        map.extend((0..width).map(|c| row.get(c).copied().flatten().unwrap_or(-1)));
    }
    Grid { width, height, map }
}

impl Grid {
    fn slot(&self, row: i64, column: i64) -> Option<i64> {
        let index = usize::try_from(row * self.width as i64 + column).ok()?;
        self.map.get(index).copied()
    }

    /// Of a cell that others cover whole, the empty one at -1, as JavaScript's arithmetic has it.
    fn rect_of(&self, cell: i64) -> Rect {
        let (width, height) = (self.width as i64, self.height as i64);
        let index = self.map.iter().position(|own| *own == cell);
        let (left, top) =
            index.map_or((-1, -1), |index| (index as i64 % width, index as i64 / width));
        let other = |row: i64, column: i64| self.slot(row, column) != Some(cell);
        let right = (left..width).find(|column| other(top, *column)).unwrap_or(width);
        let bottom = (top..height).find(|row| other(*row, left)).unwrap_or(height);
        Rect { left, top, right, bottom }
    }

    fn cells_in(&self, rect: Rect) -> Vec<i64> {
        let mut cells = Vec::new();
        for row in rect.top..rect.bottom {
            for column in rect.left..rect.right {
                let cell = self.slot(row, column).filter(|cell| *cell >= 0);
                cells.extend(cell.filter(|cell| !cells.contains(cell)));
            }
        }
        cells
    }

    fn cell_count(&self) -> usize {
        let (right, bottom) = (self.width as i64, self.height as i64);
        self.cells_in(Rect { left: 0, top: 0, right, bottom }).len()
    }
}

/// The cell to select to from `anchor`, for the most cells with none but `own` among them. All are the positions
/// of cells in one table.
pub fn head_of_own(doc: &Node, anchor: i64, own: &HashSet<i64>) -> Result<i64> {
    let place = doc.resolve(anchor)?;
    let start = place.start(-1)?;
    let grid = grid_of(place.node(-1)?);
    let Rect { left, top, right, bottom } = grid.rect_of(anchor - start);
    let (mut most, mut best) = (0, anchor);
    for down in [1, -1] {
        for across in [1, -1] {
            let first = if across > 0 { left } else { right - 1 };
            let edge = if down > 0 { top } else { bottom - 1 };
            let mut columns = grid.width as i64;
            let mut row = edge;
            while row >= 0 && row < grid.height as i64 {
                let cell_at = |index: i64| {
                    let column = first + index * across;
                    let inside = column >= 0 && column < grid.width as i64;
                    grid.slot(row, column).filter(|_| inside).map(|cell| start + cell)
                };
                let is_own = |index: &i64| cell_at(*index).is_some_and(|cell| own.contains(&cell));
                columns = (0..columns).take_while(is_own).count() as i64;
                if columns == 0 {
                    break;
                }
                let count = columns * ((row - edge).abs() + 1);
                if count > most {
                    (most, best) = (count, cell_at(columns - 1).unwrap_or(anchor));
                }
                row += down;
            }
        }
    }
    Ok(best)
}

/// The cell `pos` is in, resolved before it.
pub fn cell_around(names: &Names, pos: &ResolvedPos) -> Result<Option<ResolvedPos>> {
    for depth in (1..=pos.depth()).rev() {
        if names.is_cell(pos.node(depth)?) {
            return pos.doc().resolve(pos.before(depth)?).map(Some);
        }
    }
    Ok(None)
}

/// Whether a block of the type may go in at `pos`: in a cell, only where the cell or something in it
/// takes one. ProseMirror would split the table around it to make room.
pub fn takes_block(names: &Names, pos: &ResolvedPos, node_type: NodeType) -> Result<bool> {
    if node_type.is_inline() {
        return Ok(true);
    }
    let Some(cell) = cell_around(names, pos)? else { return Ok(true) };
    for depth in (cell.depth() + 1..=pos.depth()).rev() {
        let state = pos.node(depth)?.content_match_at(pos.index(depth)?)?;
        if state.match_type(node_type).is_some() {
            return Ok(true);
        }
    }
    Ok(false)
}

/// Whether children of `parent` may be replaced so; anything but a cell makes room.
pub fn cell_allows(
    names: &Names,
    parent: &Node,
    from: usize,
    to: usize,
    content: &Fragment,
) -> Result<bool> {
    if names.is_cell(parent) { parent.can_replace(from, to, content) } else { Ok(true) }
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Axis {
    Horizontal,
    Vertical,
}

/// The cell beside `cell` (resolved before a cell) along an axis, or none at the table's edge.
fn next_cell(cell: &ResolvedPos, axis: Axis, dir: i64) -> Result<Option<ResolvedPos>> {
    let start = cell.start(-1)?;
    let grid = grid_of(cell.node(-1)?);
    let rect = grid.rect_of(cell.pos() - start);
    let next = if axis == Axis::Horizontal {
        if if dir < 0 { rect.left == 0 } else { rect.right == grid.width as i64 } {
            return Ok(None);
        }
        grid.slot(rect.top, if dir < 0 { rect.left - 1 } else { rect.right })
    } else {
        if if dir < 0 { rect.top == 0 } else { rect.bottom == grid.height as i64 } {
            return Ok(None);
        }
        grid.slot(if dir < 0 { rect.top - 1 } else { rect.bottom }, rect.left)
    };
    let next = next.ok_or_else(|| missing("a slot of the grid"))?;
    if next < 0 { Ok(None) } else { cell.doc().resolve(start + next).map(Some) }
}

fn ranges_of(anchor: &ResolvedPos, head: &ResolvedPos) -> Result<Vec<SelectionRange>> {
    let table = anchor.node(-1)?;
    let start = anchor.start(-1)?;
    let grid = grid_of(table);
    let a = grid.rect_of(anchor.pos() - start);
    let h = grid.rect_of(head.pos() - start);
    let rect = Rect {
        left: a.left.min(h.left),
        top: a.top.min(h.top),
        right: a.right.max(h.right),
        bottom: a.bottom.max(h.bottom),
    };
    let first = head.pos() - start;
    let mut cells = vec![first];
    cells.extend(grid.cells_in(rect).into_iter().filter(|cell| *cell != first));
    let doc = anchor.doc();
    let ranges = cells.into_iter().map(|cell| {
        let from = start + cell + 1;
        let node = table.node_at(cell)?.ok_or_else(|| missing("a cell"))?;
        Ok(SelectionRange {
            from: doc.resolve(from)?,
            to: doc.resolve(from + node.content().size())?,
        })
    });
    ranges.collect()
}

/// prosemirror-tables' CellSelection: the cells in the rectangle from the anchor's cell to the
/// head's, the head's first.
pub struct Cells {
    cx: Cx,
    pub anchor: ResolvedPos,
    pub head: ResolvedPos,
}

pub fn as_cells(selection: &Selection) -> Option<&Cells> {
    selection.as_custom()?.as_any().downcast_ref()
}

pub fn select_cells(cx: &Cx, anchor: ResolvedPos, head: ResolvedPos) -> Result<Selection> {
    let ranges = ranges_of(&anchor, &head)?;
    let SelectionRange { from, to } = ranges.first().cloned().ok_or_else(|| missing("a cell"))?;
    Ok(Selection::custom(from, to, ranges, Arc::new(Cells { cx: cx.clone(), anchor, head })))
}

/// Both cells resolved, when `a` and `b` are inside different cells of one table.
pub fn cells_across(cx: &Cx, doc: &Node, a: i64, b: i64) -> Result<Option<Selection>> {
    let a = cell_around(cx, &doc.resolve(a)?)?;
    let b = cell_around(cx, &doc.resolve(b)?)?;
    let (Some(a), Some(b)) = (a, b) else { return Ok(None) };
    if a.pos() == b.pos() || a.depth() != b.depth() || a.before(-1)? != b.before(-1)? {
        return Ok(None);
    }
    select_cells(cx, a, b).map(Some)
}

fn points_at_cell(names: &Names, pos: &ResolvedPos) -> Result<bool> {
    Ok(pos.node_after()?.is_some_and(|node| names.is_cell(&node)))
}

impl Cells {
    /// The selected cells, each with the position before it.
    fn each(&self, own: &Selection) -> Result<Vec<(Node, i64)>> {
        let cells = own.ranges().iter().map(|range| {
            let pos = range.from.pos() - 1;
            let cell = self.anchor.doc().node_at(pos)?.ok_or_else(|| missing("a cell"))?;
            Ok((cell, pos))
        });
        cells.collect()
    }

    fn is_whole_table(&self, own: &Selection) -> Result<bool> {
        Ok(own.ranges().len() == grid_of(self.anchor.node(-1)?).cell_count())
    }

    /// The selected cells, row by row, or the whole table when every cell is selected.
    fn copied(&self, own: &Selection) -> Result<Slice> {
        if self.is_whole_table(own)? {
            return Ok(Slice::new(self.anchor.node(-1)?.clone().into(), 1, 1));
        }
        let mut rows: Vec<(Node, Vec<Node>)> = Vec::new();
        for (cell, pos) in self.each(own)? {
            let row = self.anchor.doc().resolve(pos)?.parent().clone();
            match rows.iter_mut().find(|(own, _)| own.ptr_eq(&row)) {
                Some((_, cells)) => cells.push(cell),
                None => rows.push((row, vec![cell])),
            }
        }
        let rows = rows.into_iter().map(|(row, cells)| row.copy(Fragment::from(cells)));
        Ok(Slice::new(rows.collect::<Vec<_>>().into(), 1, 1))
    }

    /// Clears every cell and puts `content` in the head's.
    fn put(&self, own: &Selection, tr: &mut Transaction, content: &Slice) -> Result<()> {
        let map_from = tr.steps.len();
        for (i, SelectionRange { from, to }) in own.ranges().iter().enumerate() {
            let mapping = tr.mapping.slice_from(map_from);
            let empty = Slice::empty();
            let content = if i > 0 { &empty } else { content };
            tr.replace(mapping.map(from.pos(), 1), mapping.map(to.pos(), 1), content)?;
        }
        let end = tr.mapping.slice_from(map_from).map(own.to(), 1);
        if let Some(selection) = Selection::find_from(&tr.doc.resolve(end)?, -1, false)? {
            tr.set_selection(selection)?;
        }
        Ok(())
    }
}

impl CustomSelection for Cells {
    fn id(&self) -> &'static str {
        "plumeCells"
    }

    fn as_any(&self) -> &dyn Any {
        self
    }

    fn eq(&self, _own: &Selection, other: &Selection) -> bool {
        as_cells(other).is_some_and(|other| {
            (other.anchor.pos(), other.head.pos()) == (self.anchor.pos(), self.head.pos())
        })
    }

    fn map(&self, _own: &Selection, doc: &Node, mapping: &dyn Mappable) -> Result<Selection> {
        let anchor = doc.resolve(mapping.map(self.anchor.pos(), 1))?;
        let head = doc.resolve(mapping.map(self.head.pos(), 1))?;
        if points_at_cell(&self.cx, &anchor)?
            && points_at_cell(&self.cx, &head)?
            && anchor.depth() == head.depth()
            && anchor.before(-1)? == head.before(-1)?
        {
            return select_cells(&self.cx, anchor, head);
        }
        Selection::between(&anchor, &head, 0)
    }

    fn to_json(&self, _own: &Selection) -> Value {
        Value::object([
            ("type", self.id().into()),
            ("anchor", self.anchor.pos().into()),
            ("head", self.head.pos().into()),
        ])
    }

    fn placed_in(&self, _own: &Selection, doc: &Node) -> Result<Selection> {
        let (anchor, head) = (doc.resolve(self.anchor.pos())?, doc.resolve(self.head.pos())?);
        select_cells(&self.cx, anchor, head)
    }

    fn bookmark(&self, _own: &Selection) -> Result<Bookmark> {
        let (cx, anchor, head) = (self.cx.clone(), self.anchor.pos(), self.head.pos());
        Ok(Bookmark::Custom(Arc::new(CellBookmark { cx, anchor, head })))
    }

    fn content(&self, own: &Selection) -> Option<Result<Slice>> {
        Some(self.copied(own))
    }

    fn replace(
        &self,
        own: &Selection,
        tr: &mut Transaction,
        content: Option<&Slice>,
    ) -> Option<Result<()>> {
        Some(self.put(own, tr, content.unwrap_or(&Slice::empty())))
    }

    fn replace_with(
        &self,
        own: &Selection,
        tr: &mut Transaction,
        node: &Node,
    ) -> Option<Result<()>> {
        Some(self.put(own, tr, &slice_of(node.clone())))
    }
}

/// Undo brings the cells back selected, as prosemirror-tables' bookmark does.
struct CellBookmark {
    cx: Cx,
    anchor: i64,
    head: i64,
}

impl CustomBookmark for CellBookmark {
    fn map(&self, mapping: &dyn Mappable) -> Bookmark {
        let (anchor, head) = (mapping.map(self.anchor, 1), mapping.map(self.head, 1));
        Bookmark::Custom(Arc::new(CellBookmark { cx: self.cx.clone(), anchor, head }))
    }

    fn resolve(&self, doc: &Node) -> Result<Selection> {
        let (anchor, head) = (doc.resolve(self.anchor)?, doc.resolve(self.head)?);
        if points_at_cell(&self.cx, &anchor)?
            && points_at_cell(&self.cx, &head)?
            && anchor.before(-1)? == head.before(-1)?
        {
            return select_cells(&self.cx, anchor, head);
        }
        Selection::near(&head, 1)
    }
}

fn selection_cell(names: &Names, state: &EditorState) -> Result<Option<ResolvedPos>> {
    let selection = state.selection();
    if let Some(cells) = as_cells(selection) {
        let last = if cells.anchor.pos() > cells.head.pos() { &cells.anchor } else { &cells.head };
        return Ok(Some(last.clone()));
    }
    match cell_around(names, selection.head_pos())? {
        Some(cell) => Ok(Some(cell)),
        None => cell_around(names, selection.anchor_pos()),
    }
}

/// prosemirror-tables' findNextCell: in document order, past empty rows.
fn cell_after(cell: &ResolvedPos, dir: i64) -> Result<Option<i64>> {
    let table = cell.node(-1)?;
    if dir < 0 {
        if let Some(before) = cell.node_before()? {
            return Ok(Some(cell.pos() - before.node_size()));
        }
        let mut row_end = cell.before(cell.depth())?;
        for row in (0..cell.index(-1)?).rev() {
            let line = table.child(row)?;
            if let Some(last) = line.last_child() {
                return Ok(Some(row_end - 1 - last.node_size()));
            }
            row_end -= line.node_size();
        }
        return Ok(None);
    }
    if cell.parent_index() + 1 < cell.parent().child_count() {
        let own = cell.node_after()?.ok_or_else(|| missing("a cell"))?;
        return Ok(Some(cell.pos() + own.node_size()));
    }
    let mut row_start = cell.after(cell.depth())?;
    for line in table.content().children_from(cell.index_after(-1)?) {
        if line.child_count() > 0 {
            return Ok(Some(row_start + 1));
        }
        row_start += line.node_size();
    }
    Ok(None)
}

/// A text selection with one end in a grid's cell and the other outside that table takes the whole
/// table. The end in the table goes to the nearest text outside every table, away from the other
/// end. With no such text before the document's edge, the blocks from the other end's to the last
/// table are selected as blocks. None when neither end needs it.
pub fn over_tables(cx: &Cx, doc: &Node, anchor: i64, head: i64) -> Result<Option<Selection>> {
    let forward = anchor <= head;
    // The nearest text beyond the table around the cell, in `dir`; none at the document's edge.
    let beyond = |cell: &ResolvedPos, dir: i64| -> Result<Option<ResolvedPos>> {
        let edge_of = |cell: &ResolvedPos| if dir > 0 { cell.after(-1) } else { cell.before(-1) };
        let mut edge = edge_of(cell)?;
        loop {
            let found = Selection::find_from(&doc.resolve(edge)?, dir, true)?;
            let Some(found) = found else { return Ok(None) };
            let Some(next) = cell_around(cx, found.head_pos())? else {
                return Ok(Some(found.head_pos().clone()));
            };
            edge = edge_of(&next)?;
        }
    };
    // For each end where it goes, and where in a block selection when it met the document's edge:
    // just inside the first or last top-level block.
    let outside =
        |pos: i64, other: i64, last: bool| -> Result<(Option<ResolvedPos>, Option<i64>)> {
            let Some(cell) = cell_around(cx, &doc.resolve(pos)?)? else { return Ok((None, None)) };
            if other >= cell.before(-1)? && other <= cell.after(-1)? {
                return Ok((None, None));
            }
            let found = beyond(&cell, if last { 1 } else { -1 })?;
            let edge = if last { doc.content().size() - 1 } else { 1 };
            let edge = found.is_none().then_some(edge);
            Ok((found, edge))
        };
    let (new_anchor, anchor_edge) = outside(anchor, head, !forward)?;
    let (new_head, head_edge) = outside(head, anchor, forward)?;
    if anchor_edge.is_some() || head_edge.is_some() {
        return select_around(cx, doc, anchor_edge.unwrap_or(anchor), head_edge.unwrap_or(head));
    }
    if new_anchor.is_none() && new_head.is_none() {
        return Ok(None);
    }
    let or = |found: Option<ResolvedPos>, pos| found.map_or_else(|| doc.resolve(pos), Ok);
    Ok(Some(Selection::text(or(new_anchor, anchor)?, or(new_head, head)?)))
}

fn selecting(state: &EditorState, dispatch: Dispatch, selection: Selection) -> Result<bool> {
    if let Some(dispatch) = dispatch {
        let mut tr = state.tr();
        tr.set_selection(selection)?;
        dispatch(tr)?;
    }
    Ok(true)
}

/// Tab and Shift-Tab: the next or previous cell's content, selected.
pub fn go_to_cell(cx: &Cx, dir: i64, state: &EditorState, dispatch: Dispatch) -> Result<bool> {
    let Some(cell) = selection_cell(cx, state)? else { return Ok(false) };
    let Some(next) = cell_after(&cell, dir)? else { return Ok(false) };
    if dispatch.is_none() {
        return Ok(true);
    }
    let start = state.doc().resolve(next)?;
    let size = start.node_after()?.ok_or_else(|| missing("a cell"))?.node_size();
    let end = state.doc().resolve(next + size)?;
    selecting(state, dispatch, Selection::between(&start, &end, 0)?)
}

fn empty_of(node_type: NodeType) -> Result<Option<Node>> {
    node_type.create_and_fill(&Value::Null, None, None)
}

/// prosemirror-tables' addRow at the end: each column takes the type of the cell above, except below
/// a header row.
fn row_at_end(
    names: &Names,
    state: &EditorState,
    cell: &ResolvedPos,
) -> Result<Option<Transaction>> {
    let table = cell.node(-1)?;
    let grid = grid_of(table);
    let Some(last) = table.last_child().filter(|_| grid.width > 0) else { return Ok(None) };
    let header = last.child_count() > 0 && last.children().all(|cell| names.is_header_cell(cell));
    let plain = cell_type(names, if header { None } else { Some(last) });
    let mut cells = Vec::new();
    for column in 0..grid.width {
        let at = grid.map[(grid.height - 1) * grid.width + column];
        let above = if at < 0 { None } else { table.node_at(at)? };
        let own = above.filter(|_| !header).map(|above| above.node_type()).or(plain);
        if let Some(cell) = own.map(empty_of).transpose()?.flatten() {
            cells.push(cell);
        }
    }
    let mut tr = state.tr();
    let row = last.node_type().create(&Value::Null, Some(cells.into()), None)?;
    tr.insert(cell.end(-1)?, row)?;
    Ok(Some(tr))
}

fn cell_type(names: &Names, row: Option<&Node>) -> Option<NodeType> {
    let first = row.and_then(Node::first_child);
    if let Some(cell) = first.filter(|cell| !names.is_header_cell(cell)) {
        return Some(cell.node_type());
    }
    let own = names.node(NodeRole::TableCell);
    names.schema.nodes().iter().copied().find(|node_type| {
        table_role(*node_type).is_some_and(|role| role.is("cell")) || Some(*node_type) == own
    })
}

fn table_role(node_type: NodeType) -> Option<&'static Str> {
    node_type.spec().get("tableRole").as_str()
}

/// Return with cells selected: the caret at the end of the last one's text, which is never cleared.
pub fn enter_cells(state: &EditorState, dispatch: Dispatch) -> Result<bool> {
    let selection = state.selection();
    if as_cells(selection).is_none() {
        return Ok(false);
    }
    let ranges = selection.ranges();
    let last = ranges.iter().reduce(|a, b| if b.to.pos() > a.to.pos() { b } else { a });
    let last = last.ok_or_else(|| missing("a cell"))?;
    let caret = Selection::find_from(&last.to, -1, true)?;
    match caret.filter(|caret| caret.from() >= last.from.pos()) {
        Some(caret) => selecting(state, dispatch, caret),
        None => Ok(true),
    }
}

/// TipTap's Tab in a table: the next cell, or a new row from the last one. With every cell selected, the
/// first.
pub fn tab_in_table(cx: &Cx, state: &EditorState, mut dispatch: Dispatch) -> Result<bool> {
    let selection = state.selection();
    if let Some(cells) = as_cells(selection)
        && cells.is_whole_table(selection)?
    {
        let first = state.doc().resolve(cells.anchor.start(-1)?)?;
        return selecting(state, dispatch, Selection::near(&first, 1)?);
    }
    if go_to_cell(cx, 1, state, crate::commands::again(&mut dispatch))? {
        return Ok(true);
    }
    let Some(cell) = selection_cell(cx, state)? else { return Ok(false) };
    let Some(mut tr) = row_at_end(cx, state, &cell)? else { return Ok(false) };
    if let Some(dispatch) = dispatch {
        let place = tr.doc.resolve(tr.mapping.map(cell.pos(), 1))?;
        if let Some(next) = cell_after(&place, 1)? {
            let caret = Selection::near(&tr.doc.resolve(next + 1)?, 1)?;
            tr.set_selection(caret)?;
        }
        dispatch(tr)?;
    }
    Ok(true)
}

/// Backspace and Delete on selected cells: all of them takes the table, some of them are emptied.
pub fn delete_cells(state: &EditorState, dispatch: Dispatch) -> Result<bool> {
    let selection = state.selection();
    let Some(cells) = as_cells(selection) else { return Ok(false) };
    let Some(dispatch) = dispatch else { return Ok(true) };
    let mut tr = state.tr();
    if cells.is_whole_table(selection)? {
        tr.delete(cells.anchor.before(-1)?, cells.anchor.after(-1)?)?;
        dispatch(tr)?;
        return Ok(true);
    }
    for (cell, pos) in cells.each(selection)? {
        let Some(empty) = empty_of(cell.node_type())? else { continue };
        if cell.content() == empty.content() {
            continue;
        }
        let from = tr.mapping.map(pos + 1, 1);
        let to = tr.mapping.map(pos + cell.node_size() - 1, 1);
        tr.replace(from, to, &slice_of(empty.content().clone()))?;
    }
    if tr.doc_changed() {
        dispatch(tr)?;
    }
    Ok(true)
}

/// Return in a cell that holds one paragraph (Markdown's) breaks the line instead.
pub fn line_break_in_cell(names: &Names, state: &EditorState, dispatch: Dispatch) -> Result<bool> {
    let selection = state.selection();
    let from = selection.from_pos();
    if cell_around(names, from)?.is_none()
        || !from.same_parent(selection.to_pos())
        || from.parent().node_type().spec().get("code").truthy()
        || can_split(state.doc(), from.pos(), 1, None)?
    {
        return Ok(false);
    }
    let Some(line_break) = names.node(NodeRole::LineBreak) else { return Ok(false) };
    if let Some(dispatch) = dispatch {
        let mut tr = state.tr();
        tr.replace_selection_with(&line_break.create(&Value::Null, None, None)?, true)?;
        dispatch(tr)?;
    }
    Ok(true)
}

/// Whether the caret is at the cell's edge in this direction: its first or last block, and across,
/// the block's start or end.
fn at_cell_edge(
    names: &Names,
    state: &EditorState,
    axis: Axis,
    dir: i64,
) -> Result<Option<ResolvedPos>> {
    let selection = state.selection();
    if !selection.is_text() {
        return Ok(None);
    }
    let head = selection.head_pos();
    for depth in (0..head.depth()).rev() {
        let parent = head.node(depth)?;
        let (index, edge) = if dir < 0 {
            (head.index(depth)?, 0)
        } else {
            (head.index_after(depth)?, parent.child_count())
        };
        if index != edge {
            return Ok(None);
        }
        if names.is_cell(parent) {
            let end = if dir < 0 { 0 } else { head.parent().content().size() };
            if axis == Axis::Horizontal && head.parent_offset() != end {
                return Ok(None);
            }
            return head.doc().resolve(head.before(depth)?).map(Some);
        }
    }
    Ok(None)
}

/// With cells selected, the caret goes beside the head cell; up and down from a cell's first or last
/// line, into the cell above or below, or out of the table.
pub fn arrow_in_table(
    names: &Names,
    axis: Axis,
    dir: i64,
    state: &EditorState,
    dispatch: Dispatch,
) -> Result<bool> {
    let selection = state.selection();
    if let Some(cells) = as_cells(selection) {
        if dispatch.is_none() {
            return Ok(true);
        }
        return selecting(state, dispatch, Selection::near(&cells.head, dir)?);
    }
    if axis == Axis::Horizontal || !selection.is_empty() {
        return Ok(false);
    }
    let Some(cell) = at_cell_edge(names, state, axis, dir)? else { return Ok(false) };
    let near = match next_cell(&cell, axis, dir)? {
        Some(next) => Selection::near(&next, 1)?,
        None if dir < 0 => Selection::near(&state.doc().resolve(cell.before(-1)?)?, -1)?,
        None => Selection::near(&state.doc().resolve(cell.after(-1)?)?, 1)?,
    };
    selecting(state, dispatch, near)
}

/// Shift with an arrow at a cell's edge selects cells, and grows the selection by a cell.
pub fn shift_arrow_in_table(
    cx: &Cx,
    axis: Axis,
    dir: i64,
    state: &EditorState,
    dispatch: Dispatch,
) -> Result<bool> {
    let selected = as_cells(state.selection());
    let (anchor, head) = match selected {
        Some(cells) => (cells.anchor.clone(), cells.head.clone()),
        None => {
            let Some(cell) = at_cell_edge(cx, state, axis, dir)? else { return Ok(false) };
            // Made for what it throws where there is no table around the cell.
            select_cells(cx, cell.clone(), cell.clone())?;
            (cell.clone(), cell)
        }
    };
    // With nowhere to grow the key is taken all the same: a view left to itself would move its caret out.
    let Some(head) = next_cell(&head, axis, dir)? else { return Ok(selected.is_some()) };
    if dispatch.is_none() {
        return Ok(true);
    }
    selecting(state, dispatch, select_cells(cx, anchor, head)?)
}

/// Pasted cells, row by row. Spans are left out: Markdown tables have none.
struct Pasted {
    width: usize,
    height: usize,
    rows: Vec<Fragment>,
}

struct TableTypes {
    row: Option<NodeType>,
    cell: Option<NodeType>,
    header: Option<NodeType>,
}

fn types_of(names: &Names) -> TableTypes {
    let find = |name: &str, role: NodeRole| {
        let mut all = names.schema.nodes().iter().copied();
        let own = all.find(|node_type| table_role(*node_type).is_some_and(|role| role.is(name)));
        own.or(names.node(role))
    };
    TableTypes {
        row: find("row", NodeRole::TableRow),
        cell: find("cell", NodeRole::TableCell),
        header: find("header_cell", NodeRole::TableHeader),
    }
}

fn fit_slice(node_type: NodeType, slice: &Slice) -> Result<Node> {
    let node = empty_of(node_type)?.ok_or_else(|| missing("a node"))?;
    let size = node.content().size();
    let mut tr = Transform::new(node);
    tr.replace(0, size, slice)?;
    Ok(tr.doc)
}

fn pasted_cells(names: &Names, slice: &Slice) -> Result<Option<Pasted>> {
    if slice.size() == 0 {
        return Ok(None);
    }
    let Slice { mut content, mut open_start, mut open_end } = slice.clone();
    while content.child_count() == 1
        && ((open_start > 0 && open_end > 0) || names.is_table(content.child(0)?))
    {
        open_start -= 1;
        open_end -= 1;
        content = content.child(0)?.content().clone();
    }
    let Some(first) = content.first_child() else { return Ok(None) };
    let types = types_of(names);
    let Some(row) = types.row else { return Ok(None) };
    let mut rows = Vec::new();
    if names.is_row(first) {
        for (i, line) in content.children().enumerate() {
            let left = if i > 0 { 0 } else { (open_start - 1).max(0) };
            let right = if i + 1 < content.child_count() { 0 } else { (open_end - 1).max(0) };
            let cells = line.content().clone();
            rows.push(if left != 0 || right != 0 {
                fit_slice(row, &Slice::new(cells, left, right))?.content().clone()
            } else {
                cells
            });
        }
    } else if names.is_cell(first) {
        rows.push(if open_start != 0 || open_end != 0 {
            fit_slice(row, &Slice::new(content.clone(), open_start, open_end))?.content().clone()
        } else {
            content.clone()
        });
    } else {
        return Ok(None);
    }
    // Short rows take empty cells, so the cells make a rectangle.
    let width_of = |cells: &Fragment| cells.children().map(|cell| span(cell, "colspan")).sum();
    let widths: Vec<usize> = rows.iter().map(width_of).collect();
    let width = widths.iter().copied().max().unwrap_or(0);
    if width == 0 {
        return Ok(None);
    }
    if let Some(cell) = types.cell {
        for (cells, own) in rows.iter_mut().zip(&widths).filter(|(_, own)| **own < width) {
            let empty = || empty_of(cell)?.ok_or_else(|| missing("an empty cell"));
            let empty = (*own..width).map(|_| empty()).collect::<Result<Vec<Node>>>()?;
            *cells = cells.append(&empty.into());
        }
    }
    Ok(Some(Pasted { width, height: rows.len(), rows }))
}

/// The cells repeated or cut to fill `width` by `height`.
fn clip_cells(cells: Pasted, width: usize, height: usize) -> Result<Pasted> {
    let mut rows = cells.rows;
    if cells.width != width {
        for cells in &mut rows {
            let mut out = Vec::new();
            let mut column = 0;
            while column < width {
                let count = cells.child_count();
                if count == 0 {
                    return Err(missing("a cell"));
                }
                let cell = cells.child(out.len() % count)?.clone();
                column += span(&cell, "colspan");
                out.push(cell);
            }
            *cells = out.into();
        }
    }
    if cells.height != height {
        rows = (0..height).map(|row| rows[row % cells.height].clone()).collect();
    }
    let rows = rows.iter().map(copies_of).collect::<Result<_>>()?;
    Ok(Pasted { width, height, rows })
}

/// prosemirror-tables' TableMap.positionAt: where the cell at `row`, `column` starts, or the end of
/// the row when it has none there.
fn position_at(table: &Node, row: usize, column: usize) -> Result<i64> {
    let grid = grid_of(table);
    let row_start: i64 = table.children().take(row).map(Node::node_size).sum();
    let row_end = row_start + table.child(row)?.node_size();
    let mut at = column + row * grid.width;
    let row_end_index = (row + 1) * grid.width;
    while at < row_end_index && grid.map[at] < row_start {
        at += 1;
    }
    if at == row_end_index {
        return Ok(row_end - 1);
    }
    grid.map.get(at).copied().ok_or_else(|| missing("a slot of the grid"))
}

/// prosemirror-tables' fixTables, which the web runs on every table: short rows get empty cells, so
/// that every place in the grid has one.
fn square_table(names: &Names, tr: &mut Transaction, table_pos: i64) -> Result<()> {
    let table = tr.doc.node_at(table_pos)?.ok_or_else(|| missing("a table"))?;
    let grid = grid_of(&table);
    let types = types_of(names);
    let Some(cell) = types.cell else { return Ok(()) };
    let mut inserts = Vec::new();
    let mut row_end = table_pos + 1;
    for (row, places) in table.children().zip(grid.map.chunks(grid.width.max(1))) {
        row_end += row.node_size();
        let short = places.iter().filter(|at| **at < 0);
        let header = row.first_child().is_some_and(|first| names.is_header_cell(first));
        let own = types.header.filter(|_| header).unwrap_or(cell);
        let cells = short.map(|_| empty_of(own)?.ok_or_else(|| missing("an empty cell")));
        let cells = cells.collect::<Result<Vec<Node>>>()?;
        if !cells.is_empty() {
            inserts.push((row_end - 1, cells));
        }
    }
    inserts.into_iter().rev().try_for_each(|(at, cells)| tr.insert(at, cells))
}

/// prosemirror-tables' growTable: empty columns and rows until the table is `width` by `height`.
fn grow_table(
    names: &Names,
    tr: &mut Transaction,
    table_pos: i64,
    width: usize,
    height: usize,
) -> Result<()> {
    let table_at = |doc: &Node| doc.node_at(table_pos)?.ok_or_else(|| missing("a table"));
    let table = table_at(&tr.doc)?;
    let grid = grid_of(&table);
    let types = types_of(names);
    let (Some(cell), Some(row)) = (types.cell, types.row) else { return Ok(()) };
    let empty = |header: bool| {
        let own = if header { types.header.unwrap_or(cell) } else { cell };
        empty_of(own)?.ok_or_else(|| missing("an empty cell"))
    };
    if width > grid.width {
        let mut row_end = table_pos + 1;
        let mut inserts = Vec::new();
        for line in table.children() {
            row_end += line.node_size();
            let header = line.last_child().is_some_and(|last| names.is_header_cell(last));
            let cells = (grid.width..width).map(|_| empty(header));
            inserts.push((row_end - 1, cells.collect::<Result<Vec<Node>>>()?));
        }
        for (at, cells) in inserts.into_iter().rev() {
            tr.insert(at, cells)?;
        }
    }
    if height > grid.height {
        let grown = table_at(&tr.doc)?;
        let last = grid.height.checked_sub(1).ok_or_else(|| missing("a last row"))? * grid.width;
        let cells = || -> Result<Vec<Node>> {
            let below = (0..grid.width.max(width)).map(|index| {
                let above = match index < grid.width {
                    true => grown.node_at(grid.map[last + index])?,
                    false => None,
                };
                empty(above.is_some_and(|above| names.is_header_cell(&above)))
            });
            below.collect()
        };
        let mut rows = Vec::new();
        for _ in grid.height..height {
            rows.push(row.create(&Value::Null, Some(cells()?.into()), None)?);
        }
        tr.insert(table_pos + grown.node_size() - 1, rows)?;
    }
    Ok(())
}

fn insert_cells(
    cx: &Cx,
    state: &EditorState,
    table_pos: i64,
    top: usize,
    left: usize,
    cells: &Pasted,
) -> Result<Transaction> {
    let (right, bottom) = (left + cells.width, top + cells.height);
    let mut tr = state.tr();
    square_table(cx, &mut tr, table_pos)?;
    grow_table(cx, &mut tr, table_pos, right, bottom)?;
    let table_at = |doc: &Node| doc.node_at(table_pos)?.ok_or_else(|| missing("a table"));
    let table = table_at(&tr.doc)?;
    let start = table_pos + 1;
    let replaced = tr.mapping.maps().len();
    for row in top..bottom {
        let mapping = tr.mapping.slice_from(replaced);
        let from = mapping.map(start + position_at(&table, row, left)?, 1);
        let to = mapping.map(start + position_at(&table, row, right)?, 1);
        tr.replace(from, to, &slice_of(cells.rows[row - top].clone()))?;
    }
    let after = table_at(&tr.doc)?;
    let anchor = tr.doc.resolve(start + position_at(&after, top, left)?)?;
    let head = tr.doc.resolve(start + position_at(&after, bottom - 1, right - 1)?)?;
    // Beside a cell over several rows or columns the pasted ones may have ended up elsewhere.
    let are_cells = points_at_cell(cx, &anchor)? && points_at_cell(cx, &head)?;
    let selection =
        if are_cells { select_cells(cx, anchor, head)? } else { Selection::near(&anchor, 1)? };
    tr.set_selection(selection)?;
    Ok(tr)
}

/// JavaScript throws where the row or column is -1.
fn slot(at: i64) -> Result<usize> {
    usize::try_from(at).map_err(|_| missing("a slot of the grid"))
}

fn rows_without_cells(names: &Names, slice: &Slice) -> bool {
    fn has_cell(names: &Names, node: &Node) -> bool {
        names.is_cell(node) || node.children().any(|child| has_cell(names, child))
    }
    let first = slice.content.first_child();
    first.is_some_and(|first| names.is_table(first) || names.is_row(first))
        && !slice.content.children().any(|node| has_cell(names, node))
}

pub struct Clip<'a> {
    pub text: Option<&'a Str>,
    pub fragment: Option<&'a Slice>,
    /// It was copied in a ProseMirror editor.
    pub own: bool,
}

/// The grid's paste: none where it leaves the paste to the preset.
pub fn paste_into_table(cx: &Cx, state: &EditorState, clip: &Clip) -> Result<Option<Transaction>> {
    let selection = state.selection();
    let Some(cell) = selection_cell(cx, state)? else { return Ok(None) };
    let paragraph = cx.node(NodeRole::Paragraph);
    let text = clip.text.filter(|text| !text.is_empty());
    let mut line = match (clip.fragment, text, paragraph) {
        (Some(slice), ..) => slice.clone(),
        (None, Some(text), Some(paragraph)) => {
            let mut made = Vec::new();
            for line in lines(text, true) {
                let words = match line {
                    [] => None,
                    line => Some(cx.schema.text(line, None)?.into()),
                };
                made.push(paragraph.create(&Value::Null, words, None)?);
            }
            Slice::new(Fragment::from_nodes(made), 1, 1)
        }
        _ => return Ok(None),
    };
    let mut cells = pasted_cells(cx, &line)?;
    // Rows without a cell hold nothing to paste, and would close this table around them.
    if cells.is_none() && rows_without_cells(cx, &line) {
        return Ok(Some(state.tr()));
    }
    let table_pos = cell.before(-1)?;
    let grid = grid_of(cell.node(-1)?);
    if let Some(selected) = as_cells(selection) {
        if cells.is_none()
            && let (Some(cell), Some(paragraph)) = (types_of(cx).cell, paragraph)
        {
            // Markdown's cells hold one paragraph.
            let first = cell.content_match().match_type(paragraph);
            let holds_two = first.is_some_and(|next| next.match_type(paragraph).is_some());
            if !holds_two && line.content.child_count() > 1 {
                let joined = as_one_line(cx, &line.content)?;
                line = Slice::new(paragraph.create(&Value::Null, Some(joined), None)?.into(), 1, 1);
            }
            let Ok(cell) = fit_slice(cell, &line) else { return Ok(None) };
            cells = Some(Pasted { width: 1, height: 1, rows: vec![cell.into()] });
        }
        let Some(cells) = cells else { return Ok(None) };
        let start = selected.anchor.start(-1)?;
        let a = grid.rect_of(selected.anchor.pos() - start);
        let h = grid.rect_of(selected.head.pos() - start);
        let (left, top) = (a.left.min(h.left), a.top.min(h.top));
        let (width, height) = (a.right.max(h.right) - left, a.bottom.max(h.bottom) - top);
        let clipped = clip_cells(cells, slot(width)?, slot(height)?)?;
        return insert_cells(cx, state, table_pos, slot(top)?, slot(left)?, &clipped).map(Some);
    }
    let Some(cells) = cells else { return paste_on_one_line(cx, state, clip) };
    let rect = grid.rect_of(cell.pos() - cell.start(-1)?);
    insert_cells(cx, state, table_pos, slot(rect.top)?, slot(rect.left)?, &cells).map(Some)
}

/// Several lines pasted into a cell that holds one paragraph (Markdown's) stay in it, with line
/// breaks: ProseMirror would close the table around them. None where the cell takes more.
fn paste_on_one_line(cx: &Cx, state: &EditorState, clip: &Clip) -> Result<Option<Transaction>> {
    let selection = state.selection();
    let (from, to) = (selection.from_pos(), selection.to_pos());
    if !from.same_parent(to)
        || !from.parent().is_textblock()
        || can_split(state.doc(), from.pos(), 1, None)?
    {
        return Ok(None);
    }
    let Some(paragraph) = cx.node(NodeRole::Paragraph) else { return Ok(None) };
    let blocks = match clip.fragment {
        Some(slice) => slice.content.clone(),
        None => {
            let marks = from.marks();
            let text = clip.text.map_or(&[][..], |text| text);
            let filled = lines(text, true).into_iter().filter(|line| !line.is_empty());
            let filled = filled.map(|line| {
                let line = cx.schema.text(line, Some(&marks))?;
                paragraph.create(&Value::Null, Some(line.into()), None)
            });
            filled.collect::<Result<Vec<Node>>>()?.into()
        }
    };
    let only = if blocks.child_count() == 1 { blocks.first_child() } else { None };
    if blocks.child_count() == 0
        || only.is_some_and(|only| only.is_inline() || only.node_type() == paragraph)
    {
        return Ok(None);
    }
    let line = as_one_line(cx, &blocks)?;
    if line.size() == 0 || !from.parent().node_type().valid_content(&line) {
        return Ok(None);
    }
    let end = from.pos() + line.size();
    let mut tr = state.tr();
    tr.replace_with(from.pos(), to.pos(), line)?;
    let caret = Selection::text_at(&tr.doc, end, end)?;
    tr.set_selection(caret)?;
    Ok(Some(tr))
}

fn width_of(cell: &Node) -> Value {
    let Some(widths) = attr_named(cell.attrs(), "colwidth").as_array() else { return Value::Null };
    let mut sum = 0.0;
    for width in widths {
        let Value::Number(width) = width else { return Value::Null };
        sum += width;
    }
    if widths.is_empty() { Value::Null } else { sum.into() }
}

pub fn grid_style(_names: &Names, table: &Node) -> Result<Object> {
    let grid = grid_of(table);
    let mut widths = Vec::new();
    for (column, pos) in grid.map.iter().take(grid.width).enumerate() {
        let cell = if *pos < 0 { None } else { table.node_at(*pos)? };
        let first = grid.map.iter().position(|own| own == pos).unwrap_or(column);
        let own = cell.as_ref().and_then(|cell| attr_named(cell.attrs(), "colwidth").as_array());
        let width = own.and_then(|widths| widths.get(column - first));
        widths.push(width.filter(|width| matches!(width, Value::Number(_))).cloned().into());
    }
    let grid = Value::object([("columns", grid.width.into()), ("widths", widths.into())]);
    Ok(Object::from_entries(vec![("grid".into(), grid)]))
}

pub fn cell_style(
    names: &Names,
    node: &Node,
    parent: &Node,
    index: usize,
    outer: &Containers,
) -> Object {
    let column: usize = parent.children().take(index).map(|cell| span(cell, "colspan")).sum();
    let row = outer.last().map_or(&Value::Undefined, |row| row.style.get("row"));
    let align = attr_named(node.attrs(), "align");
    let known = |align: &&Value| {
        align.as_str().is_some_and(|a| ["left", "center", "right"].iter().any(|own| a.is(own)))
    };
    let cell = Value::object([
        ("row", if row.is_undefined() { 0.into() } else { row.clone() }),
        ("column", column.into()),
        ("rowspan", span(node, "rowspan").into()),
        ("colspan", span(node, "colspan").into()),
        ("header", names.is_header_cell(node).into()),
        ("align", Some(align).filter(known).cloned().into()),
        ("width", width_of(node)),
    ]);
    Object::from_entries(vec![("cell".into(), cell)])
}

/// A cell's text as `edit_cell` takes it back: a line for each paragraph and line break.
pub fn cell_text(names: &Names, cell: &Node) -> Result<Str> {
    let line = [u16::from(b'\n')];
    let leaf = |leaf: &Node| {
        if names.is(leaf, NodeRole::LineBreak) { line.to_vec() } else { Vec::new() }
    };
    let size = cell.content().size();
    Ok(cell.text_between(0, size, Some(&line), LeafText::From(&leaf))?.into())
}

/// The cell at `row` and `column` of the table at `pos`, holding `text` as its content allows: inline
/// content or one paragraph, with hard breaks between lines, or a paragraph a line where the cell had
/// several.
pub fn edit_cell(
    names: &Names,
    table: &Node,
    pos: i64,
    payload: &Value,
    state: &EditorState,
    dispatch: Dispatch,
) -> Result<bool> {
    let whole = |name: &str| match payload.get(name) {
        Value::Number(number) if number.fract() == 0.0 => {
            Some(usize::try_from(*number as i64).ok())
        }
        _ => None,
    };
    let (Some(row), Some(column), Some(text)) =
        (whole("row"), whole("column"), payload.get("text").as_str())
    else {
        return Ok(false);
    };
    let line = row.and_then(|row| table.maybe_child(row));
    let cell = line.zip(column).and_then(|(line, column)| line.maybe_child(column));
    let (Some(line), Some(cell)) = (line, cell) else { return Ok(false) };
    let before = |node: &Node, index: usize| -> i64 {
        node.children().take(index).map(Node::node_size).sum()
    };
    let at = pos + 2 + before(table, row.unwrap_or(0)) + before(line, column.unwrap_or(0));
    let schema = state.schema();
    let parts = lines(text, false);
    let mut inline = Vec::new();
    for (i, part) in parts.iter().enumerate() {
        if i > 0 {
            inline.push(match names.node(NodeRole::LineBreak) {
                Some(line_break) => line_break.create(&Value::Null, None, None)?,
                None => schema.text(" ", None)?,
            });
        }
        if !part.is_empty() {
            inline.push(schema.text(*part, None)?);
        }
    }
    let cell_type = cell.node_type();
    let content: Fragment = if cell_type.inline_content() {
        inline.into()
    } else {
        let block = cell_type.content_match().default_type().filter(|block| block.is_textblock());
        let Some(block) = block else { return Ok(false) };
        if !cell.children().all(|child| child.node_type() == block) {
            return Ok(false);
        }
        if cell.child_count() > 1 {
            let lines = parts.iter().map(|part| {
                let text =
                    if part.is_empty() { None } else { Some(schema.text(*part, None)?.into()) };
                block.create(&Value::Null, text, None)
            });
            lines.collect::<Result<Vec<Node>>>()?.into()
        } else {
            block.create(&Value::Null, Some(inline.into()), None)?.into()
        }
    };
    if !cell_type.valid_content(&content) {
        return Ok(false);
    }
    if let Some(dispatch) = dispatch {
        let mut tr = state.tr();
        tr.replace_with(at + 1, at + cell.node_size() - 1, content)?;
        dispatch(tr)?;
    }
    Ok(true)
}
