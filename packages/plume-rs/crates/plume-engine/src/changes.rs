use std::collections::HashMap;

use plume_model::{Fragment, Node, Result, Value};

/// What differs between two documents' top levels, by node identity: top-level nodes `from` to `to` of
/// the earlier one gave way to `nodes`. The ends are skipped, the middle is paired in order.
pub fn top_level_changes(before: &Fragment, after: &Fragment) -> Result<Option<Value>> {
    let Some((start, old_end, new_end)) = before.change_to(after) else { return Ok(None) };
    let mut at: HashMap<usize, Vec<usize>> = HashMap::new();
    for (i, node) in before.children_from(start).take(old_end - start).enumerate() {
        at.entry(node.id()).or_default().push(start + i);
    }
    let replacement = |from: usize, to: usize, nodes: Vec<Value>| {
        Value::object([("from", from.into()), ("to", to.into()), ("nodes", nodes.into())])
    };
    let mut replacements = Vec::new();
    // Where the earlier nodes that are not accounted for yet begin.
    let mut next = start;
    let mut pending = Vec::new();
    for node in after.children_from(start).take(new_end - start) {
        let kept = at.get(&node.id()).and_then(|all| all.iter().find(|index| **index >= next));
        let Some(kept) = kept else {
            pending.push(Node::to_json(node));
            continue;
        };
        if *kept > next || !pending.is_empty() {
            replacements.push(replacement(next, *kept, std::mem::take(&mut pending)));
        }
        next = kept + 1;
    }
    if next < old_end || !pending.is_empty() {
        replacements.push(replacement(next, old_end, pending));
    }
    let count = after.child_count().into();
    Ok(Some(Value::object([("replacements", replacements.into()), ("count", count)])))
}
