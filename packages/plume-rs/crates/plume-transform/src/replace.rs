use plume_model::{
    ContentMatch, Error, ErrorKind, Fragment, Node, NodeType, ResolvedPos, Result, Slice, Value,
};

use crate::step::{ReplaceAroundStep, ReplaceStep, Step};
use crate::structure::insert_point;
use crate::transform::Transform;

fn missing_node() -> Error {
    Error::missing("a node")
}

fn missing_match() -> Error {
    Error::missing("a content match")
}

/// The step that fits a slice into a range, or none when nothing of it fits or changes anything.
pub fn replace_step(doc: &Node, from: i64, to: i64, slice: &Slice) -> Result<Option<Step>> {
    if from == to && slice.size() == 0 {
        return Ok(None);
    }
    let (start, end) = (doc.resolve(from)?, doc.resolve(to)?);
    if fits_trivially(&start, &end, slice)? {
        return Ok(Some(ReplaceStep::new(from, to, slice.clone()).into()));
    }
    Fitter::new(&start, &end, slice.clone())?.fit()
}

fn fits_trivially(from: &ResolvedPos, to: &ResolvedPos, slice: &Slice) -> Result<bool> {
    Ok(slice.open_start == 0
        && slice.open_end == 0
        && from.start(from.depth())? == to.start(to.depth())?
        && from.parent().can_replace(from.parent_index(), to.parent_index(), &slice.content)?)
}

struct Fittable {
    slice_depth: i64,
    frontier_depth: usize,
    parent: Option<Node>,
    inject: Option<Fragment>,
    wrap: Vec<NodeType>,
}

/// An open node at the end of what is placed. JavaScript keeps going with a missing match until
/// something reads it.
struct Frontier {
    node_type: NodeType,
    state: Option<ContentMatch>,
}

impl Frontier {
    fn state(&self) -> Result<ContentMatch> {
        self.state.ok_or_else(missing_match)
    }
}

/// Places the content of a slice into a gap, piece by piece. `frontier` is the stack of nodes
/// open at the end of `placed`; it begins at `from` and in the end has to meet `to`. `unplaced` is
/// what is left of the slice.
struct Fitter<'a> {
    from: &'a ResolvedPos,
    to: &'a ResolvedPos,
    unplaced: Slice,
    frontier: Vec<Frontier>,
    placed: Fragment,
}

struct CloseLevel {
    depth: usize,
    fit: Fragment,
    moved: ResolvedPos,
}

impl<'a> Fitter<'a> {
    fn new(from: &'a ResolvedPos, to: &'a ResolvedPos, unplaced: Slice) -> Result<Fitter<'a>> {
        let mut frontier = Vec::new();
        for i in 0..=from.depth() {
            let node = from.node(i)?;
            let state = node.content_match_at(from.index_after(i)?)?;
            frontier.push(Frontier { node_type: node.node_type(), state: Some(state) });
        }
        let mut placed = Fragment::empty();
        for i in (1..=from.depth()).rev() {
            placed = from.node(i)?.copy(placed).into();
        }
        Ok(Fitter { from, to, unplaced, frontier, placed })
    }

    fn depth(&self) -> usize {
        self.frontier.len() - 1
    }

    fn fit(mut self) -> Result<Option<Step>> {
        while self.unplaced.size() != 0 {
            if self.unplaced.content.size() == 0 {
                // JavaScript never gets out of this loop: the size stays below zero.
                return Err(Error::new(ErrorKind::Other, "The slice is open but empty"));
            }
            match self.find_fittable()? {
                Some(fit) => self.place_nodes(fit)?,
                None => {
                    if !self.open_more() {
                        self.drop_node()?;
                    }
                }
            }
        }
        let move_inline = self.must_move_inline()?;
        let placed_size = self.placed.size() - self.depth() as i64 - self.from.depth();
        let from = self.from;
        let to = match move_inline {
            None => self.close(self.to)?,
            Some(pos) => self.close(&from.doc().resolve(pos)?)?,
        };
        let Some(to) = to else { return Ok(None) };

        let mut content = self.placed;
        let (mut open_start, mut open_end) = (from.depth(), to.depth());
        while open_start != 0 && open_end != 0 && content.child_count() == 1 {
            content = content.child(0)?.content().clone();
            open_start -= 1;
            open_end -= 1;
        }
        let slice = Slice::new(content, open_start, open_end);
        if let Some(move_inline) = move_inline {
            return Ok(Some(Step::ReplaceAround(ReplaceAroundStep {
                from: from.pos(),
                to: move_inline,
                gap_from: self.to.pos(),
                gap_to: self.to.end(self.to.depth())?,
                slice,
                insert: placed_size,
                structure: false,
            })));
        }
        if slice.size() != 0 || from.pos() != self.to.pos() {
            return Ok(Some(ReplaceStep::new(from.pos(), to.pos(), slice).into()));
        }
        Ok(None)
    }

    fn find_fittable(&self) -> Result<Option<Fittable>> {
        let mut start_depth = self.unplaced.open_start;
        let mut cur = &self.unplaced.content;
        let mut open_end = self.unplaced.open_end;
        for d in 0..start_depth {
            let node = cur.first_child().ok_or_else(missing_node)?;
            if cur.child_count() > 1 {
                open_end = 0;
            }
            if node.node_type().is_isolating() && open_end <= d {
                start_depth = d;
                break;
            }
            cur = node.content();
        }

        // Wrapping is only tried after finding a place without it failed everywhere.
        for pass in 1..=2 {
            let deepest = if pass == 1 { start_depth } else { self.unplaced.open_start };
            for slice_depth in (0..=deepest).rev() {
                let parent = if slice_depth != 0 {
                    let above = content_at(&self.unplaced.content, slice_depth - 1)?;
                    Some(above.first_child().ok_or_else(missing_node)?)
                } else {
                    None
                };
                let fragment = parent.map_or(&self.unplaced.content, Node::content);
                let first = fragment.first_child();
                for frontier_depth in (0..=self.depth()).rev() {
                    let level = &self.frontier[frontier_depth];
                    let found = |inject, wrap| {
                        let parent = parent.cloned();
                        Ok(Some(Fittable { slice_depth, frontier_depth, parent, inject, wrap }))
                    };
                    if pass == 1 {
                        if let Some(first) = first {
                            let state = level.state()?;
                            if state.match_type(first.node_type()).is_some() {
                                return found(None, Vec::new());
                            }
                            let inject = state.fill_before(&first.clone().into(), false, 0)?;
                            if inject.is_some() {
                                return found(inject, Vec::new());
                            }
                        } else if parent.is_some_and(|parent| {
                            level.node_type.compatible_content(parent.node_type())
                        }) {
                            return found(None, Vec::new());
                        }
                    } else if let Some(first) = first
                        && let Some(wrap) = level.state()?.find_wrapping(first.node_type())
                    {
                        return found(None, wrap);
                    }
                    if let Some(parent) = parent
                        && level.state()?.match_type(parent.node_type()).is_some()
                    {
                        break;
                    }
                }
            }
        }
        Ok(None)
    }

    fn open_more(&mut self) -> bool {
        let Slice { content, open_start, mut open_end } = self.unplaced.clone();
        if max_open(&content, Node::first_child, Fragment::first_child) <= open_start {
            return false;
        }
        if self.unplaced.size() > 1
            && max_open(&content, Node::last_child, Fragment::last_child) > open_end
        {
            open_end += 1;
        }
        self.unplaced = Slice::new(content, open_start + 1, open_end);
        true
    }

    fn drop_node(&mut self) -> Result<()> {
        let Slice { content, open_start, open_end } = &self.unplaced;
        let (open_start, open_end) = (*open_start, *open_end);
        let inner = content_at(content, open_start)?;
        self.unplaced = if inner.child_count() <= 1 && open_start > 0 {
            let open_at_end = content.size() - open_start <= open_start + inner.size();
            Slice::new(
                drop_from_fragment(content, open_start - 1, 1)?,
                open_start - 1,
                if open_at_end { open_start - 1 } else { open_end },
            )
        } else {
            Slice::new(drop_from_fragment(content, open_start, 1)?, open_start, open_end)
        };
        Ok(())
    }

    fn place_nodes(&mut self, fit: Fittable) -> Result<()> {
        let Fittable { slice_depth, frontier_depth, parent, inject, wrap } = fit;
        while self.depth() > frontier_depth {
            self.close_frontier_node()?;
        }
        for node_type in wrap {
            self.open_frontier_node(node_type, &Value::Null, None)?;
        }

        let slice = self.unplaced.clone();
        let fragment = parent.as_ref().map_or(&slice.content, Node::content);
        let open_start = slice.open_start - slice_depth;
        let mut taken = 0;
        let mut add: Vec<Node> = Vec::new();
        let Frontier { node_type, mut state } = self.frontier[frontier_depth];
        if let Some(inject) = &inject {
            add.extend_from_slice(inject.children());
            state = state.ok_or_else(missing_match)?.match_all(inject);
        }
        // How many nodes are open at the end of the fragment: 0 when only the parent is, less when
        // nothing is.
        let mut open_end_count =
            (fragment.size() + slice_depth) - (slice.content.size() - slice.open_end);
        while taken < fragment.child_count() {
            let next = fragment.child(taken)?;
            let Some(matches) = state.ok_or_else(missing_match)?.match_type(next.node_type())
            else {
                break;
            };
            taken += 1;
            if taken > 1 || open_start == 0 || next.content().size() != 0 {
                state = Some(matches);
                let marked = next.mark(node_type.allowed_marks(next.marks()));
                let at_end = taken == fragment.child_count();
                add.push(close_node_start(
                    marked,
                    if taken == 1 { open_start } else { 0 },
                    if at_end { open_end_count } else { -1 },
                )?);
            }
        }
        let to_end = taken == fragment.child_count();
        if !to_end {
            open_end_count = -1;
        }

        let last = add.last().cloned();
        self.placed = add_to_fragment(&self.placed, frontier_depth, &Fragment::from_nodes(add))?;
        self.frontier[frontier_depth].state = state;

        if to_end
            && open_end_count < 0
            && self.frontier.len() > 1
            && parent
                .as_ref()
                .is_some_and(|parent| parent.node_type() == self.frontier[self.depth()].node_type)
        {
            self.close_frontier_node()?;
        }

        let mut cur = last;
        for _ in 0..open_end_count {
            let Some(node) = cur else { break };
            let state = Some(node.content_match_at(node.child_count())?);
            self.frontier.push(Frontier { node_type: node.node_type(), state });
            cur = node.last_child().cloned();
        }

        self.unplaced = if !to_end {
            let rest = drop_from_fragment(&slice.content, slice_depth, taken)?;
            Slice::new(rest, slice_depth, slice.open_end)
        } else if slice_depth == 0 {
            Slice::empty()
        } else {
            Slice::new(
                drop_from_fragment(&slice.content, slice_depth - 1, 1)?,
                slice_depth - 1,
                if open_end_count < 0 { slice.open_end } else { slice_depth - 1 },
            )
        };
        Ok(())
    }

    /// Where the replaced range must end when the inline content after `to` has to move into the
    /// textblock at the frontier.
    fn must_move_inline(&self) -> Result<Option<i64>> {
        let to = self.to;
        if !to.parent().is_textblock() {
            return Ok(None);
        }
        let top = &self.frontier[self.depth()];
        if !top.node_type.is_textblock()
            || content_after_fits(to, to.depth(), top, false)?.is_none()
        {
            return Ok(None);
        }
        if to.depth() == self.depth() as i64
            && self.find_close_level(to)?.is_some_and(|level| level.depth == self.depth())
        {
            return Ok(None);
        }
        let mut depth = to.depth();
        let mut after = to.after(depth)?;
        while depth > 1 {
            depth -= 1;
            if after != to.end(depth)? {
                break;
            }
            after += 1;
        }
        Ok(Some(after))
    }

    fn find_close_level(&self, to: &ResolvedPos) -> Result<Option<CloseLevel>> {
        'scan: for i in (0..=(self.depth() as i64).min(to.depth())).rev() {
            let drop_inner = i < to.depth() && to.end(i + 1)? == to.pos() + (to.depth() - (i + 1));
            let level = &self.frontier[i as usize];
            let Some(fit) = content_after_fits(to, i, level, drop_inner)? else { continue };
            for d in (0..i).rev() {
                let matches = content_after_fits(to, d, &self.frontier[d as usize], true)?;
                if matches.is_none_or(|matches| matches.child_count() > 0) {
                    continue 'scan;
                }
            }
            let moved = if drop_inner { to.doc().resolve(to.after(i + 1)?)? } else { to.clone() };
            return Ok(Some(CloseLevel { depth: i as usize, fit, moved }));
        }
        Ok(None)
    }

    fn close(&mut self, to: &ResolvedPos) -> Result<Option<ResolvedPos>> {
        let Some(close) = self.find_close_level(to)? else { return Ok(None) };
        while self.depth() > close.depth {
            self.close_frontier_node()?;
        }
        if close.fit.child_count() > 0 {
            self.placed = add_to_fragment(&self.placed, close.depth, &close.fit)?;
        }
        let to = close.moved;
        for d in close.depth as i64 + 1..=to.depth() {
            let node = to.node(d)?;
            let start = node.node_type().content_match();
            let add = start.fill_before(node.content(), true, to.index(d)?)?;
            self.open_frontier_node(node.node_type(), &node.attrs().clone().into(), add)?;
        }
        Ok(Some(to))
    }

    fn open_frontier_node(
        &mut self,
        node_type: NodeType,
        attrs: &Value,
        content: Option<Fragment>,
    ) -> Result<()> {
        let depth = self.depth();
        let top = &mut self.frontier[depth];
        top.state = top.state()?.match_type(node_type);
        let node = node_type.create(attrs, content, None)?;
        self.placed = add_to_fragment(&self.placed, depth, &node.into())?;
        self.frontier.push(Frontier { node_type, state: Some(node_type.content_match()) });
        Ok(())
    }

    fn close_frontier_node(&mut self) -> Result<()> {
        let open = self.frontier.pop().ok_or_else(missing_node)?;
        let add = open.state()?.fill_to_end()?.ok_or_else(missing_node)?;
        if add.child_count() > 0 {
            self.placed = add_to_fragment(&self.placed, self.frontier.len(), &add)?;
        }
        Ok(())
    }
}

fn drop_from_fragment(fragment: &Fragment, depth: i64, count: usize) -> Result<Fragment> {
    if depth == 0 {
        return Ok(fragment.cut_by_index(count, fragment.child_count()));
    }
    let first = fragment.first_child().ok_or_else(missing_node)?;
    let inner = drop_from_fragment(first.content(), depth - 1, count)?;
    fragment.replace_child(0, first.copy(inner))
}

fn add_to_fragment(fragment: &Fragment, depth: usize, content: &Fragment) -> Result<Fragment> {
    if depth == 0 {
        return Ok(fragment.append(content));
    }
    let last = fragment.last_child().ok_or_else(missing_node)?;
    let inner = add_to_fragment(last.content(), depth - 1, content)?;
    fragment.replace_child(fragment.child_count() - 1, last.copy(inner))
}

fn content_at(mut fragment: &Fragment, depth: i64) -> Result<&Fragment> {
    for _ in 0..depth {
        fragment = fragment.first_child().ok_or_else(missing_node)?.content();
    }
    Ok(fragment)
}

fn close_node_start(node: Node, open_start: i64, open_end: i64) -> Result<Node> {
    if open_start <= 0 {
        return Ok(node);
    }
    let mut frag = node.content().clone();
    if open_start > 1 {
        let first = frag.first_child().ok_or_else(missing_node)?.clone();
        let inner_end = if frag.child_count() == 1 { open_end - 1 } else { 0 };
        frag = frag.replace_child(0, close_node_start(first, open_start - 1, inner_end)?)?;
    }
    let start = node.node_type().content_match();
    frag = start.fill_before(&frag, false, 0)?.ok_or_else(missing_node)?.append(&frag);
    if open_end <= 0 {
        let state = start.match_all(&frag).ok_or_else(missing_match)?;
        frag = frag.append(&state.fill_to_end()?.ok_or_else(missing_node)?);
    }
    Ok(node.copy(frag))
}

/// What to add at a frontier level so that the content after `to` at this depth can follow, or
/// none when it can not.
fn content_after_fits(
    to: &ResolvedPos,
    depth: i64,
    level: &Frontier,
    open: bool,
) -> Result<Option<Fragment>> {
    let node = to.node(depth)?;
    let index = if open { to.index_after(depth)? } else { to.index(depth)? };
    if index == node.child_count() && !level.node_type.compatible_content(node.node_type()) {
        return Ok(None);
    }
    let fit = level.state()?.fill_before(node.content(), true, index)?;
    let rest = node.children().get(index..).unwrap_or_default();
    Ok(fit.filter(|_| rest.iter().all(|child| level.node_type.allows_marks(child.marks()))))
}

fn defines_content(node_type: NodeType) -> bool {
    node_type.is_defining() || node_type.is_defining_for_content()
}

fn max_open(
    fragment: &Fragment,
    next: fn(&Node) -> Option<&Node>,
    start: fn(&Fragment) -> Option<&Node>,
) -> i64 {
    let mut count = 0;
    let mut node = start(fragment);
    while let Some(at) = node
        && !at.is_atom()
    {
        count += 1;
        node = next(at);
    }
    count
}

pub(crate) fn replace_range(
    tr: &mut Transform,
    mut from: i64,
    mut to: i64,
    slice: &Slice,
) -> Result<()> {
    if slice.size() == 0 {
        return delete_range(tr, from, to);
    }
    let (start, end) = (tr.doc.resolve(from)?, tr.doc.resolve(to)?);
    if fits_trivially(&start, &end, slice)? {
        return tr.step(ReplaceStep::new(from, to, slice.clone()));
    }

    let mut target_depths = covered_depths(&start, &end)?;
    // The whole document can not be replaced.
    if target_depths.last() == Some(&0) {
        target_depths.pop();
    }
    // A negative depth -D stands for the range from before(D) to `to`, not the whole node.
    let mut preferred_target = -(start.depth() + 1);
    target_depths.insert(0, preferred_target);
    let mut pos = start.pos() - 1;
    for d in (1..=start.depth()).rev() {
        let node_type = start.node(d)?.node_type();
        if node_type.is_defining() || node_type.is_defining_as_context() || node_type.is_isolating()
        {
            break;
        }
        if target_depths.contains(&d) {
            preferred_target = d;
        } else if start.before(d)? == pos {
            target_depths.insert(1, -d);
        }
        pos -= 1;
    }
    let preferred_index =
        target_depths.iter().position(|depth| *depth == preferred_target).unwrap_or_default();

    let mut left_nodes: Vec<Option<Node>> = Vec::new();
    let mut content = &slice.content;
    for i in 0..=slice.open_start.max(0) {
        let node = content.first_child();
        left_nodes.push(node.cloned());
        if i == slice.open_start {
            break;
        }
        content = node.ok_or_else(missing_node)?.content();
    }

    // Take in the defining textblocks right above, past one textblock that is not defining.
    let mut preferred_depth = slice.open_start;
    for d in (0..preferred_depth).rev() {
        let left_node = left_nodes[d as usize].as_ref().ok_or_else(missing_node)?;
        let defines = defines_content(left_node.node_type());
        if defines && !left_node.same_markup(start.node(preferred_target.abs() - 1)?) {
            preferred_depth = d;
        } else if defines || !left_node.node_type().is_textblock() {
            break;
        }
    }

    for j in (0..=slice.open_start).rev() {
        let open_depth = (j + preferred_depth + 1) % (slice.open_start + 1);
        let Some(insert) = &left_nodes[open_depth as usize] else { continue };
        for i in 0..target_depths.len() {
            let target_depth = target_depths[(i + preferred_index) % target_depths.len()];
            let expand = target_depth >= 0;
            let target_depth = target_depth.abs();
            let parent = start.node(target_depth - 1)?;
            let index = start.index(target_depth - 1)?;
            let marks = Some(&insert.marks()[..]);
            if parent.can_replace_with(index, index, insert.node_type(), marks)? {
                let content =
                    close_fragment(&slice.content, 0, slice.open_start, open_depth, None)?;
                return tr.replace(
                    start.before(target_depth)?,
                    if expand { end.after(target_depth)? } else { to },
                    &Slice::new(content, open_depth, slice.open_end),
                );
            }
        }
    }

    let start_steps = tr.steps.len();
    for depth in target_depths.into_iter().rev() {
        tr.replace(from, to, slice)?;
        if tr.steps.len() > start_steps {
            break;
        }
        if depth < 0 {
            continue;
        }
        from = start.before(depth)?;
        to = end.after(depth)?;
    }
    Ok(())
}

fn close_fragment(
    fragment: &Fragment,
    depth: i64,
    old_open: i64,
    new_open: i64,
    parent: Option<&Node>,
) -> Result<Fragment> {
    let mut fragment = fragment.clone();
    if depth < old_open {
        let first = fragment.first_child().ok_or_else(missing_node)?.clone();
        let inner = close_fragment(first.content(), depth + 1, old_open, new_open, Some(&first))?;
        fragment = fragment.replace_child(0, first.copy(inner))?;
    }
    if depth > new_open {
        let state = parent.ok_or_else(missing_node)?.content_match_at(0)?;
        let fill = state.fill_before(&fragment, false, 0)?.ok_or_else(missing_node)?;
        let start = fill.append(&fragment);
        let end = state.match_all(&start).ok_or_else(missing_match)?;
        fragment = start.append(&end.fill_to_end()?.ok_or_else(missing_node)?);
    }
    Ok(fragment)
}

pub(crate) fn replace_range_with(
    tr: &mut Transform,
    mut from: i64,
    mut to: i64,
    node: Node,
) -> Result<()> {
    if !node.is_inline() && from == to && tr.doc.resolve(from)?.parent().content().size() != 0 {
        let point = insert_point(&tr.doc, from, node.node_type())?;
        if let Some(point) = point {
            (from, to) = (point, point);
        }
    }
    replace_range(tr, from, to, &Slice::new(node.into(), 0, 0))
}

pub(crate) fn delete_range(tr: &mut Transform, mut from: i64, mut to: i64) -> Result<()> {
    let (mut start, mut end) = (tr.doc.resolve(from)?, tr.doc.resolve(to)?);

    // From the start of one textblock to the start of another: move out of both.
    if start.parent().is_textblock()
        && end.parent().is_textblock()
        && start.start(start.depth())? != end.start(end.depth())?
        && start.parent_offset() == 0
        && end.parent_offset() == 0
    {
        let shared = start.shared_depth(to);
        let isolated = |pos: &ResolvedPos| {
            let mut depths = shared + 1..=pos.depth();
            depths.any(|d| pos.node(d).is_ok_and(|node| node.node_type().is_isolating()))
        };
        if !isolated(&start) && !isolated(&end) {
            let mut d = start.depth();
            while d > 0 && from == start.start(d)? {
                from = start.before(d)?;
                d -= 1;
            }
            let mut d = end.depth();
            while d > 0 && to == end.start(d)? {
                to = end.before(d)?;
                d -= 1;
            }
            start = tr.doc.resolve(from)?;
            end = tr.doc.resolve(to)?;
        }
    }

    let covered = covered_depths(&start, &end)?;
    for (i, depth) in covered.iter().copied().enumerate() {
        let last = i == covered.len() - 1;
        if (last && depth == 0) || start.node(depth)?.node_type().content_match().valid_end() {
            return tr.delete(start.start(depth)?, end.end(depth)?);
        }
        if depth > 0
            && (last
                || start.node(depth - 1)?.can_replace(
                    start.index(depth - 1)?,
                    end.index_after(depth - 1)?,
                    &Fragment::empty(),
                )?)
        {
            return tr.delete(start.before(depth)?, end.after(depth)?);
        }
    }
    for d in 1..=start.depth().min(end.depth()) {
        if from - start.start(d)? == start.depth() - d
            && to > start.end(d)?
            && end.end(d)? - to != end.depth() - d
            && start.start(d - 1)? == end.start(d - 1)?
            && start.node(d - 1)?.can_replace(
                start.index(d - 1)?,
                end.index(d - 1)?,
                &Fragment::empty(),
            )?
        {
            return tr.delete(start.before(d)?, to);
        }
    }
    tr.delete(from, to)
}

/// The depths at which the range spans the whole content of a node.
fn covered_depths(from: &ResolvedPos, to: &ResolvedPos) -> Result<Vec<i64>> {
    let mut result = Vec::new();
    for d in (0..=from.depth().min(to.depth())).rev() {
        let start = from.start(d)?;
        if start < from.pos() - (from.depth() - d)
            || to.end(d)? > to.pos() + (to.depth() - d)
            || from.node(d)?.node_type().is_isolating()
            || to.node(d)?.node_type().is_isolating()
        {
            break;
        }
        if start == to.start(d)?
            || (d == from.depth()
                && d == to.depth()
                && from.parent().inline_content()
                && to.parent().inline_content()
                && d != 0
                && to.start(d - 1)? == start - 1)
        {
            result.push(d);
        }
    }
    Ok(result)
}
