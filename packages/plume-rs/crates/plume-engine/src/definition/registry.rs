//! Everything a definition may name, each with its parameters in the order they are read.
//! `packages/plume/SPEC.md` says what each does.

use crate::names::NodeRole;

/// What a parameter is. "Attributes" and "Value" may read the command's arguments, in a rule the
/// match.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Node,
    Mark,
    Attribute,
    Boolean,
    Integer,
    Text,
    Attributes,
    Value,
    Words(&'static [&'static str]),
}

pub struct Param {
    pub name: &'static str,
    pub optional: bool,
    pub kind: Kind,
}

pub struct Entry {
    pub name: &'static str,
    pub params: &'static [Param],
    /// Roles without which it could never apply: a definition that has the step fills them.
    pub needs: &'static [NodeRole],
}

const UP_DOWN: Kind = Kind::Words(&["up", "down"]);
const ARROWS: Kind = Kind::Words(&["up", "down", "left", "right"]);

macro_rules! entries {
    ($($name:ident $({ $($param:ident $($optional:literal)?: $kind:expr),* })? $(needs $($role:ident)+)?;)*) => {
        &[$(Entry {
            name: stringify!($name),
            params: &[$($(Param {
                name: stringify!($param),
                optional: entries!(@optional $($optional)?),
                kind: $kind,
            }),*)?],
            needs: &[$($(NodeRole::$role),+)?],
        }),*]
    };
    (@optional) => { false };
    (@optional $optional:literal) => { true };
}

pub static STEPS: &[Entry] = entries! {
    take;
    undo;
    redo;
    selectAll;
    selectBlockText;
    selectBlock;
    extendBlocks { direction: UP_DOWN };
    extendBlocksTo;
    moveBlockSelection { direction: UP_DOWN };
    enterBlocks;
    deleteBlocks;
    deleteSelection;
    deleteEmptyBlock;
    joinBackward;
    joinForward;
    selectNodeBackward;
    selectNodeForward;
    newlineInCode;
    exitCode;
    createParagraphNear;
    liftEmptyBlock;
    splitBlock;
    lineBreak;
    toggleMark { mark: Kind::Mark };
    setLink { mark: Kind::Mark, href: Kind::Value };
    editLink { mark: Kind::Mark };
    setBlock { node: Kind::Node, attributes "?": Kind::Attributes };
    setBlockClearing { node: Kind::Node, attributes "?": Kind::Attributes };
    toggleBlock { node: Kind::Node, attributes "?": Kind::Attributes };
    switchBlock { node: Kind::Node, attributes "?": Kind::Attributes };
    toggleList { list: Kind::Node, item: Kind::Node };
    switchList { list: Kind::Node, item: Kind::Node };
    toggleWrap { node: Kind::Node };
    switchWrap { node: Kind::Node };
    toggleWrapWith { node: Kind::Node, attributes "?": Kind::Attributes };
    wrapIn { node: Kind::Node, attributes "?": Kind::Attributes };
    liftFrom { node: Kind::Node };
    insertNode { node: Kind::Node, attributes "?": Kind::Attributes, text "?": Kind::Value };
    insertBlock { node: Kind::Node };
    insertBlockAtLine { node: Kind::Node };
    insertTable needs Table TableRow TableCell;
    insertColumns { count: Kind::Value, max: Kind::Integer } needs ColumnList Column Paragraph;
    insertReference { node: Kind::Node, whole "?": Kind::Boolean };
    insertReferences { node: Kind::Node };
    splitItem { item: Kind::Node, attributes "?": Kind::Attributes };
    sinkItem { item: Kind::Node };
    liftItem { item: Kind::Node };
    listBackspace;
    listDelete;
    hoistBranchingList;
    indent;
    outdent;
    indentBlocks;
    outdentBlocks;
    codeBlockExit;
    codeBlockBackspace;
    codeBlockArrowUp;
    codeBlockArrowDown;
    quoteBackspace;
    clearFirstBlock;
    lineBelow { atEnd "?": Kind::Boolean };
    lineAt;
    toggleEnter;
    toggleBackspace;
    backspaceAfterFold;
    deleteAtFoldEdge;
    indentIntoToggle;
    outdentFromToggle;
    arrowPastFolds { direction: ARROWS };
    setFold;
    toggleFold;
    toggleAllFolds;
    toggleToggle;
    turnInto { type: Kind::Value };
    turnIntoText;
    duplicateBlock;
    moveBlock { direction: Kind::Value };
    toggleAttribute { node: Kind::Node, attribute: Kind::Attribute };
    openNode { node: Kind::Node, where: Kind::Words(&["selected", "beside"]) };
    lineIntoPage { request: Kind::Text };
    insertPage { request: Kind::Text, title: Kind::Value };
    respond;
    nextCell;
    previousCell;
    lineBreakInCell;
    enterCells;
    deleteCells;
    arrowInTable { direction: ARROWS };
    selectCells { direction: ARROWS };
};

pub static RULES: &[Entry] = entries! {
    textblock { node: Kind::Node, attributes "?": Kind::Attributes };
    wrap { node: Kind::Node, attributes "?": Kind::Attributes, continues "?": Kind::Attribute };
    mark { mark: Kind::Mark };
    replace {
        node: Kind::Node,
        attributes "?": Kind::Attributes,
        range "?": Kind::Integer,
        text "?": Kind::Integer,
        reference "?": Kind::Integer
    };
    replaceBlock { node: Kind::Node, reference: Kind::Integer };
    rule { node: Kind::Node };
    convert { node: Kind::Node, from: Kind::Node, attributes "?": Kind::Attributes };
    link { mark: Kind::Mark, not "?": Kind::Mark };
    autolink { mark: Kind::Mark, not "?": Kind::Mark };
};

pub static EVENTS: &[Entry] = entries! {
    toggleAttribute { attribute: Kind::Attribute };
    toggleFold;
    unfold;
    editCell;
};

pub const VIEWS: &[&str] = &["table", "fileEmbed"];
pub const TEXTS: &[&str] = &["referenceLabel", "referenceSource", "imageAlt", "fileEmbedLabel"];
pub const ALWAYS: &[&str] =
    &["trailingParagraph", "caretOutOfFolds", "pendingPages", "unusedLineBelow"];
pub const PASTE: &[&str] = &["cells", "headingIntoLine", "linkOverSelection", "markWritten"];

pub fn find(table: &'static [Entry], name: &plume_model::Value) -> Option<&'static Entry> {
    let name = name.as_str()?;
    table.iter().find(|entry| name.is(entry.name))
}
