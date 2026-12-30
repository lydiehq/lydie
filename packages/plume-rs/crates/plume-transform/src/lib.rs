//! A port of prosemirror-transform 1.12.8. Copyright (C) 2015-2017 by Marijn Haverbeke and
//! others, MIT (`LICENSE-prosemirror`). It must do exactly what the JavaScript does, so the code
//! follows it function by function.

mod map;
mod mark;
mod replace;
mod step;
mod structure;
mod transform;

pub use map::{MapResult, Mappable, Mapping, StepMap};
pub use replace::replace_step;
pub use step::{ReplaceAroundStep, ReplaceStep, Step, StepResult};
pub use structure::{
    Wrapper, can_join, can_split, drop_point, find_wrapping, find_wrapping_around, insert_point,
    join_point, lift_target,
};
pub use transform::{BlockAttrs, MarkSelector, Transform};
