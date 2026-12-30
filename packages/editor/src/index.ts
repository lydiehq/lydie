// Headless (no React, no DOM needed to build a schema)
export {
  collaborationLoaded,
  createLydieExtensions,
  loadCollaboration,
  LYDIE_MARK_NAMES,
  LYDIE_NODE_NAMES,
} from "./extensions";
export type { LydieExtensionsOptions, LydieMarkName, LydieNodeName } from "./extensions";
export { getLydieSchema } from "./schema";
export { htmlToMarkdown, parseHtml } from "./html";
export { mathToMathMl } from "./math-mathml";
export { describeSchema } from "./schema-description";
export type { NodeDescription } from "./schema-description";
export { contentLineStart } from "./content-layout";

export { Callout, calloutLabel, parseFold } from "./extensions/callout";
export { changedRanges, changedTextblocks } from "./extensions/changed-ranges";
export type { CalloutAttrs, CalloutFold } from "./extensions/callout";
export { columnShares, resizeColumns, sideHit } from "./extensions/column-layout";
export {
  IMAGE_ALIGNS,
  imageWidthOf,
  joinImageAlt,
  readImageAlias,
  splitImageAlt,
  withImageWidth,
  writeImageAlias,
} from "@lydie/markdown/image-size";
export type { ImageAlign, ImageOptions } from "@lydie/markdown/image-size";
export type { Box, LayoutBlock, Side, SideHit } from "./extensions/column-layout";
export { columnsStacked, setColumnsStacked, STACK_BELOW_REM } from "./extensions/column-resize";
export {
  canDropBeside,
  Column,
  ColumnList,
  dropBeside,
  MAX_COLUMNS,
  moveBlocks,
} from "./extensions/columns";
export type { BlockRange, ColumnAttrs, SideTarget } from "./extensions/columns";
export { blocksBetween } from "@lydie/plume";
export { onButtonPress, onTextClick } from "@lydie/plume-web";
export { isImageTarget } from "@lydie/plume-lydie";
export { BlockSelect, BlockSelection } from "./extensions/block-selection";
export { lowlight } from "./extensions/code-highlight";
export { CodeBlock, Image, Link, OrderedList } from "./extensions/core-overrides";
export { isDiagramLanguage, mountDiagram } from "./diagram";
export type { DiagramOutcome } from "./diagram";
export { Directive, directiveLabel } from "./extensions/directive";
export type { DirectiveAttrs } from "./extensions/directive";
export { Embed } from "./extensions/embed";
export type { EmbedAttrs } from "./extensions/embed";
export { FootnoteDefinition, FootnoteReference } from "./extensions/footnote";
export type { FootnoteAttrs } from "./extensions/footnote";
export { KeyboardShortcuts } from "./extensions/keyboard-shortcuts";
export type { KeyboardShortcutsOptions } from "./extensions/keyboard-shortcuts";
export { MathBlock, MathInline } from "./extensions/math";
export { NotionShortcuts } from "./extensions/notion-shortcuts";
export type { NotionShortcutsOptions } from "./extensions/notion-shortcuts";
export { editorFormat, editorPreset, Plume, plumeCommand } from "./extensions/plume";
export { RawBlock, RawInline } from "./extensions/raw";
export { Toggle } from "./extensions/toggle";
export { startUndoStep } from "./extensions/undo-step";
export {
  canTurnInto,
  canTurnRangeInto,
  isToggle,
  TOGGLE_KIND,
  TURN_INTO_OPTIONS,
  turnInto,
  turnIntoTargets,
  turnIntoTypeOf,
} from "./extensions/turn-into";
export type { TurnIntoOption, TurnIntoType } from "./extensions/turn-into";
export type { RawAttrs } from "./extensions/raw";
export {
  filterSlashItems,
  SlashCommands,
  slashCommandsPluginKey,
} from "./extensions/slash-commands";
export type {
  SlashCommandItem,
  SlashCommandsOptions,
  SuggestionRender,
} from "./extensions/slash-commands";
export { parseWikiLink, WikiLink, wikiLinkLabel } from "./extensions/wiki-link";
export type { WikiLinkAttrs, WikiLinkOptions } from "./extensions/wiki-link";
export {
  linkContent,
  pageSuggestionPluginKey,
  suggestionToAttrs,
  trackPosition,
  WikiLinkSuggestions,
  wikiLinkSuggestionPluginKey,
} from "./extensions/wiki-link-suggestion";
export type {
  CreateSubPage,
  SearchDocuments,
  WikiLinkSuggestion,
  WikiLinkSuggestionOptions,
} from "./extensions/wiki-link-suggestion";
export {
  canEditTable,
  columnAlign,
  editTable,
  selectTableLine,
  tableSize,
} from "./extensions/table-tools";
export type { TableAlign, TableAxis, TableEdit, TableTarget } from "./extensions/table-tools";
export {
  blockTypeActions,
  getActiveBlockType,
  getBlockTypeLabel,
  markActions,
  setLinkHref,
} from "./formatting";
export type { FormattingAction } from "./formatting";
export { defaultSlashItems } from "./slash-items";

// React
export { LydieEditor } from "./react/LydieEditor";
export { blockMenuFor } from "./react/block-menu";
export { imageAlignOf, setImageAlign } from "./extensions/image-align";
export type { DragHandleBlock, LydieEditorProps } from "./react/LydieEditor";
export type {
  BlockMenuAction,
  BlockMenuItem,
  BlockMenuProps,
  CodeBlockToolbarProps,
  EmbedRenderProps,
  HandleHint,
  HandleHintProps,
  TableHandleAction,
  TableHandleProps,
} from "./react/context";
export { createSuggestionStore } from "./react/suggestion-store";
export { SuggestionPopup } from "./react/SuggestionPopup";

// Building blocks for plugin extensions: plugins reach TipTap and ProseMirror only through here.
export { Extension, getMarkRange } from "@tiptap/core";
export { EditorState, NodeSelection, Plugin, PluginKey, TextSelection } from "@tiptap/pm/state";
export type { Transaction } from "@tiptap/pm/state";
export { Decoration, DecorationSet } from "@tiptap/pm/view";
export type { EditorView } from "@tiptap/pm/view";
export { Mapping, Step, StepMap } from "@tiptap/pm/transform";
export { Fragment, Slice } from "@tiptap/pm/model";
export { dropPoint } from "@tiptap/pm/transform";
export type { Node as ProseMirrorNode } from "@tiptap/pm/model";
export { default as Suggestion } from "@tiptap/suggestion";
export type { SuggestionOptions, SuggestionProps } from "@tiptap/suggestion";
export type { SuggestionMenuProps, SuggestionState } from "./react/suggestion-store";
export type { AnyExtension, Editor, JSONContent } from "@tiptap/core";
export { useEditorState } from "@tiptap/react";
