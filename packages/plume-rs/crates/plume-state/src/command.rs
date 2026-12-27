use plume_model::Result;

use crate::state::EditorState;
use crate::transaction::Transaction;

/// What a command says. JavaScript's commands return a boolean and give the transaction to
/// `dispatch`; asked without one they only say whether they apply.
pub enum Outcome {
    Refused,
    /// It applies; the answer when it was only asked, or when there is nothing to dispatch.
    Applies,
    Done(Box<Transaction>),
}

impl Outcome {
    pub fn applies(&self) -> bool {
        !matches!(self, Outcome::Refused)
    }

    pub fn into_transaction(self) -> Option<Transaction> {
        if let Outcome::Done(tr) = self { Some(*tr) } else { None }
    }

    /// The same with the transaction changed.
    pub fn and(self, change: impl FnOnce(&mut Transaction) -> Result<()>) -> Result<Outcome> {
        match self {
            Outcome::Done(mut tr) => {
                change(&mut tr)?;
                Ok(Outcome::Done(tr))
            }
            other => Ok(other),
        }
    }
}

/// With `run` false a command is only asked.
pub type Command<'a> = dyn Fn(&EditorState, bool) -> Result<Outcome> + 'a;
