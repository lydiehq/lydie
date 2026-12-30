use plume_model::Result;

use crate::util::{lower, other};

/// Key names as in prosemirror-keymap ("Mod-b", "Shift-Enter"), one name for each key.
pub fn normalize_key(name: &[u16], mac: bool) -> Result<String> {
    let name = String::from_utf16_lossy(name);
    // A "-" that ends the name is the key.
    let split = match name.strip_suffix('-') {
        Some(modifiers) => modifiers.strip_suffix('-').map(|before| (before, "-")),
        None => name.rsplit_once('-'),
    };
    let (modifiers, key) = split.unwrap_or(("", &name));
    let mut key = if key == "Space" { " ".to_string() } else { key.to_string() };
    let units: Vec<u16> = key.encode_utf16().collect();
    if units.len() == 1 {
        key = String::from_utf16_lossy(&lower(&units));
    }
    let (mut alt, mut ctrl, mut meta, mut shift) = (false, false, false, false);
    let parts = modifiers.split('-').filter(|_| split.is_some());
    for modifier in parts {
        match modifier.to_ascii_lowercase().as_str() {
            "cmd" | "meta" | "m" => meta = true,
            "a" | "alt" => alt = true,
            "c" | "ctrl" | "control" => ctrl = true,
            "s" | "shift" => shift = true,
            "mod" if mac => meta = true,
            "mod" => ctrl = true,
            _ => {
                return Err(other(format!("plume: unknown modifier \"{modifier}\" in \"{name}\"")));
            }
        }
    }
    let on = |held: bool, name: &'static str| if held { name } else { "" };
    let modifiers = [on(alt, "Alt-"), on(ctrl, "Ctrl-"), on(meta, "Meta-"), on(shift, "Shift-")];
    Ok(modifiers.concat() + &key)
}
