//! The pasteboard's HTML, for a host without a DOM (`packages/plume/src/html`).

mod lists;
pub mod own;
mod parse;
mod read;
mod write;

use plume_model::{Error, Node, Result};

/// Nesting that is walked where it is asked for; what is deeper gets a stack of its own.
const SHALLOW: usize = 48;

fn with_room<T: Send>(depth: usize, walk: impl FnOnce() -> Result<T> + Send) -> Result<T> {
    if depth <= SHALLOW {
        return walk();
    }
    std::thread::scope(|scope| {
        let walker = std::thread::Builder::new().stack_size(64 << 20).spawn_scoped(scope, walk);
        let walker = walker.map_err(|_| Error::range("No room for nesting this deep"))?;
        walker.join().unwrap_or_else(|panic| std::panic::resume_unwind(panic))
    })
}

fn depth_of(node: &Node) -> usize {
    1 + node.children().map(depth_of).max().unwrap_or(0)
}

pub use read::read_html;
pub use write::write_html;
