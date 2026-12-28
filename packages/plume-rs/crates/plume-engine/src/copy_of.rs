use plume_model::{Fragment, Node, Result, Value};

/// The node again as one of its own, and all in it: with one node in two places a Yjs binding takes one
/// for the other. `Node::copy` gives the same one when the content is.
pub fn copy_of(node: &Node) -> Result<Node> {
    if node.is_text() {
        return Ok(node.clone());
    }
    let attrs = Value::Object(node.attrs().clone());
    node.node_type().create(&attrs, Some(copies_of(node.content())?), Some(node.marks()))
}

pub fn copies_of(content: &Fragment) -> Result<Fragment> {
    Ok(Fragment::from_nodes(content.children().map(copy_of).collect::<Result<Vec<_>>>()?))
}
