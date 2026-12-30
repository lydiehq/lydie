use std::any::Any;
use std::collections::HashMap;
use std::ops::{Deref, DerefMut};
use std::sync::{Arc, Mutex, PoisonError};

use plume_model::{Error, Mark, MarkType, Marks, Node, Result, Slice, Str, Value};
use plume_transform::Transform;

use crate::selection::Selection;
use crate::state::EditorState;

/// What a transaction carries for a plugin.
#[derive(Clone)]
pub enum Meta {
    Value(Value),
    Transaction(Arc<Transaction>),
    Any(Arc<dyn Any + Send + Sync>),
}

impl<T: Into<Value>> From<T> for Meta {
    fn from(value: T) -> Meta {
        Meta::Value(value.into())
    }
}

/// A transform of a state's document that also has a selection, marks to type with, and what
/// plugins want to know.
pub struct Transaction {
    transform: Transform,
    /// When it was made, in milliseconds, by the state's clock.
    pub time: i64,
    /// The selection and the count of steps it is for. Looking at it maps it over the steps since,
    /// as in JavaScript: mapping step by step can end elsewhere than mapping over all at once.
    selection: Mutex<(Selection, usize)>,
    selection_set: bool,
    /// The marks and the count of steps they are for: any step after that forgets them.
    stored_marks: Option<Marks>,
    marks_for: usize,
    marks_set: bool,
    scrolled: bool,
    meta: HashMap<String, Meta>,
}

impl Deref for Transaction {
    type Target = Transform;
    fn deref(&self) -> &Transform {
        &self.transform
    }
}

impl DerefMut for Transaction {
    fn deref_mut(&mut self) -> &mut Transform {
        &mut self.transform
    }
}

impl Transaction {
    pub fn new(state: &EditorState) -> Transaction {
        Transaction {
            transform: Transform::new(state.doc().clone()),
            time: state.now(),
            selection: Mutex::new((state.selection().clone(), 0)),
            selection_set: false,
            stored_marks: state.stored_marks().cloned(),
            marks_for: 0,
            marks_set: false,
            scrolled: false,
            meta: HashMap::new(),
        }
    }

    pub fn selection(&self) -> Result<Selection> {
        let mut current = self.selection.lock().unwrap_or_else(PoisonError::into_inner);
        if current.1 < self.steps.len() {
            let mapping = self.mapping.slice_from(current.1);
            *current = (current.0.map(&self.doc, &mapping)?, self.steps.len());
        }
        Ok(current.0.clone())
    }

    pub fn set_selection(&mut self, selection: Selection) -> Result<()> {
        if !selection.from_pos().doc().ptr_eq(&self.doc) {
            return Err(Error::range(
                "Selection passed to setSelection must point at the current document",
            ));
        }
        let steps = self.steps.len();
        *self.selection.get_mut().unwrap_or_else(PoisonError::into_inner) = (selection, steps);
        self.selection_set = true;
        self.stored_marks = None;
        self.marks_set = false;
        Ok(())
    }

    /// Whether the selection was set, rather than only mapped.
    pub fn selection_set(&self) -> bool {
        self.selection_set
    }

    pub fn stored_marks(&self) -> Option<&Marks> {
        self.stored_marks.as_ref().filter(|_| self.marks_for == self.steps.len())
    }

    pub fn stored_marks_set(&self) -> bool {
        self.marks_set && self.marks_for == self.steps.len()
    }

    pub fn set_stored_marks(&mut self, marks: Option<Marks>) {
        self.stored_marks = marks;
        self.marks_for = self.steps.len();
        self.marks_set = true;
    }

    /// Make sure that what is typed next has these marks.
    pub fn ensure_marks(&mut self, marks: &Marks) -> Result<()> {
        let current = match self.stored_marks() {
            Some(stored) => stored.clone(),
            None => self.selection()?.from_pos().marks(),
        };
        if !current.same_set(marks) {
            self.set_stored_marks(Some(marks.clone()));
        }
        Ok(())
    }

    fn marks_at_head(&self) -> Result<Marks> {
        match self.stored_marks() {
            Some(stored) => Ok(stored.clone()),
            None => Ok(self.selection()?.head_pos().marks()),
        }
    }

    pub fn add_stored_mark(&mut self, mark: &Mark) -> Result<()> {
        let marks = mark.add_to_set(&self.marks_at_head()?);
        self.ensure_marks(&marks)
    }

    pub fn remove_stored_mark(&mut self, mark: &Mark) -> Result<()> {
        let marks = mark.remove_from_set(&self.marks_at_head()?);
        self.ensure_marks(&marks)
    }

    pub fn remove_stored_mark_type(&mut self, mark_type: MarkType) -> Result<()> {
        let marks = mark_type.remove_from_set(&self.marks_at_head()?);
        self.ensure_marks(&marks)
    }

    pub fn replace_selection(&mut self, slice: &Slice) -> Result<()> {
        // The one empty slice JavaScript has stands for deleting the selection.
        let empty = slice.content.ptr_eq(&Slice::empty().content)
            && slice.open_start == 0
            && slice.open_end == 0;
        self.selection()?.replace(self, if empty { None } else { Some(slice) })
    }

    /// With `inherit_marks` the node gets the marks text typed here would have.
    pub fn replace_selection_with(&mut self, node: &Node, inherit_marks: bool) -> Result<()> {
        let selection = self.selection()?;
        if !inherit_marks {
            return selection.replace_with(self, node);
        }
        let marks = match self.stored_marks() {
            Some(stored) => stored.clone(),
            None if selection.is_empty() => selection.from_pos().marks(),
            None => {
                let across = selection.from_pos().marks_across(selection.to_pos());
                across.unwrap_or_else(Marks::none)
            }
        };
        selection.replace_with(self, &node.mark(marks))
    }

    pub fn delete_selection(&mut self) -> Result<()> {
        self.selection()?.replace(self, None)
    }

    /// Type text over the selection; no text deletes it.
    pub fn insert_text(&mut self, text: impl Into<Str>) -> Result<()> {
        let text = text.into();
        if text.is_empty() {
            return self.delete_selection();
        }
        let node = self.doc.node_type().schema().text(text, None)?;
        self.replace_selection_with(&node, true)
    }

    pub fn insert_text_at(&mut self, text: impl Into<Str>, from: i64, to: i64) -> Result<()> {
        let text = text.into();
        if text.is_empty() {
            return self.delete_range(from, to);
        }
        let marks = match self.stored_marks() {
            Some(stored) => Some(stored.clone()),
            None => {
                let start = self.doc.resolve(from)?;
                if to == from {
                    Some(start.marks())
                } else {
                    start.marks_across(&self.doc.resolve(to)?)
                }
            }
        };
        let end = from + text.len() as i64;
        let node = self.doc.node_type().schema().text(text, marks.as_deref())?;
        self.replace_range_with(from, to, node)?;
        let selection = self.selection()?;
        if !selection.is_empty() && selection.to() == end {
            self.set_selection(Selection::near(selection.to_pos(), 1)?)?;
        }
        Ok(())
    }

    /// By a plugin's key (`PluginKey::name`) or a name of one's own.
    pub fn set_meta(&mut self, key: &str, value: impl Into<Meta>) {
        self.put_meta(key, value.into());
    }

    pub fn put_meta(&mut self, key: &str, value: Meta) {
        self.meta.insert(key.into(), value);
    }

    pub fn meta(&self, key: &str) -> Option<&Meta> {
        self.meta.get(key)
    }

    /// A plain value; undefined for what is not there or is something else.
    pub fn meta_value(&self, key: &str) -> &Value {
        const UNDEFINED: &Value = &Value::Undefined;
        if let Some(Meta::Value(value)) = self.meta.get(key) { value } else { UNDEFINED }
    }

    /// The transaction a plugin appended this one to.
    pub fn appended_to(&self) -> Option<&Arc<Transaction>> {
        match self.meta.get("appendedTransaction") {
            Some(Meta::Transaction(root)) => Some(root),
            _ => None,
        }
    }

    /// Whether it carries nothing, so that it can be changed without surprising anyone.
    pub fn is_generic(&self) -> bool {
        self.meta.is_empty()
    }

    pub fn scroll_into_view(&mut self) {
        self.scrolled = true;
    }

    pub fn scrolled_into_view(&self) -> bool {
        self.scrolled
    }
}
