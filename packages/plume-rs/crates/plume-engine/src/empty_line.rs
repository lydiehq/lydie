use plume_model::{Fragment, Node, NodeType, Result};

/// What a container that two edits to a shared page left without any line is shown with: the empty line it
/// would have been made with. Only where a second one fits too, as two people may write theirs at once.
/// The caller leaves out tables and rows, which would get cells nobody made.
pub fn empty_line_of(node_type: NodeType) -> Result<Vec<Node>> {
    let start = node_type.content_match();
    let Some(fill) = start.fill_before(&Fragment::empty(), true, 0)? else { return Ok(Vec::new()) };
    let mut line = fill.first_child();
    while let Some(own) = line.filter(|line| !line.is_textblock()) {
        line = own.first_child();
    }
    let twice = start.match_all(&fill).and_then(|once| once.match_all(&fill));
    if line.is_none() || !twice.is_some_and(|twice| twice.valid_end()) {
        return Ok(Vec::new());
    }
    Ok(fill.children().cloned().collect())
}
