//! What opening a page takes, by an allocator that counts: `memory <file>`, the file holding what a
//! host sends `open` (a JSON array with the configuration's text). `harness/bench-plume.ts` runs it.

use std::alloc::{GlobalAlloc, Layout, System};
use std::sync::atomic::{AtomicUsize, Ordering::Relaxed};

static LIVE: AtomicUsize = AtomicUsize::new(0);
static PEAK: AtomicUsize = AtomicUsize::new(0);
static COUNT: AtomicUsize = AtomicUsize::new(0);

struct Counting;

// SAFETY: every call goes to the system's allocator as it came.
unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        let live = LIVE.fetch_add(layout.size(), Relaxed) + layout.size();
        PEAK.fetch_max(live, Relaxed);
        COUNT.fetch_add(1, Relaxed);
        // SAFETY: as the caller promised.
        unsafe { System.alloc(layout) }
    }

    unsafe fn dealloc(&self, at: *mut u8, layout: Layout) {
        LIVE.fetch_sub(layout.size(), Relaxed);
        COUNT.fetch_sub(1, Relaxed);
        // SAFETY: as the caller promised.
        unsafe { System.dealloc(at, layout) }
    }
}

#[global_allocator]
static COUNTING: Counting = Counting;

fn main() -> std::result::Result<(), Box<dyn std::error::Error>> {
    let input = std::fs::read(std::env::args().nth(1).ok_or("a file, please")?)?;
    let tell = |what: &str| {
        let (live, peak) = (LIVE.load(Relaxed) as f64 / 1e6, PEAK.load(Relaxed) as f64 / 1e6);
        println!(
            "{what}: {live:.1} MB live in {} pieces, {peak:.1} MB at most",
            COUNT.load(Relaxed)
        );
        PEAK.store(LIVE.load(Relaxed), Relaxed);
    };
    tell("the input");
    let opened = plume_ffi::call("open", &input);
    tell("the page open and its answer");
    let size = opened.len();
    drop(opened);
    tell(&format!("without the answer ({:.1} MB)", size as f64 / 1e6));
    plume_ffi::call("dispatch", br#"[1,{"type":"key","key":"Mod-a"}]"#);
    tell("the whole page selected");
    plume_ffi::call("close", b"[1]");
    tell("closed");
    Ok(())
}
