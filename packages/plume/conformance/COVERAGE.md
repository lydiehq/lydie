# What the recordings cover

Written by `bun run coverage`; a test fails when it is stale, or when something new in the
definition is in no recording. Each entry applied (it did not only decline) in the recordings
named: the first three, and how many there are.

137 of 141 entries are covered.

## Gaps

- built-ins: selectNodeBackward: applies beside a block that is `isolating`, and the standard schema has none
- built-ins: selectNodeForward: applies beside a block that is `isolating`, and the standard schema has none
- steps of chains: Backspace › selectNodeBackward: applies beside a block that is `isolating`, and the standard schema has none
- steps of chains: Delete › selectNodeForward: applies beside a block that is `isolating`, and the standard schema has none

## Commands

- `blockquote`: `standard--a-quote-and-list-levels-by-command-and-out-again`
- `bold`: `standard--marks-and-a-link-by-command-on-a-selection-and-with-only-a-caret`
- `bulletList`: `standard--block-types-by-command`, `standard--blocks-selected-in-a-list-stay-selected-when-it-is-made-another-kind-a`
- `code`: `standard--marks-and-a-link-by-command-on-a-selection-and-with-only-a-caret`, `standard--code-before-the-caret-stops-a-rule-code-after-it-does-not`
- `codeBlock`: `standard--headings-and-code-by-command-toggled-set-and-a-level-out-of-range`
- `heading`: `standard--headings-and-code-by-command-toggled-set-and-a-level-out-of-range`
- `highlight`: `standard--marks-toggled-by-key-on-a-selection-and-switched-on-before-typing`
- `horizontalRule`: `standard--block-types-by-command`
- `indent`: `standard--a-quote-and-list-levels-by-command-and-out-again`, `standard--tasks-nested-and-lifted-by-command-and-by-shift-tab`
- `insertImage`: `standard--an-image-by-command-and-none-without-an-address`
- `italic`: `standard--a-mark-toggled-on-a-partly-marked-selection-marks-all-of-it`
- `link`: `standard--marks-and-a-link-by-command-on-a-selection-and-with-only-a-caret`
- `orderedList`: `standard--block-types-by-command`, `standard--blocks-selected-in-a-list-stay-selected-when-it-is-made-another-kind-a`
- `outdent`: `standard--a-quote-and-list-levels-by-command-and-out-again`, `standard--tasks-nested-and-lifted-by-command-and-by-shift-tab`
- `paragraph`: `standard--headings-and-code-by-command-toggled-set-and-a-level-out-of-range`
- `redo`: `standard--undo-and-redo-by-key-and-command-across-an-input-rule`
- `selectAll`: `standard--the-whole-page-selected-by-command-and-typed-over`
- `setCodeBlock`: `standard--headings-and-code-by-command-toggled-set-and-a-level-out-of-range`
- `setHeading`: `standard--headings-and-code-by-command-toggled-set-and-a-level-out-of-range`
- `setParagraph`: `standard--headings-and-code-by-command-toggled-set-and-a-level-out-of-range`
- `strike`: `standard--marks-and-a-link-by-command-on-a-selection-and-with-only-a-caret`
- `taskList`: `standard--block-types-by-command`
- `undo`: `standard--undo-and-redo-by-key-and-command-across-an-input-rule`

## Built-ins

- `createParagraphNear`: `standard--a-divider-return-on-it-makes-a-line-backspace-after-it-and-delete-befo`
- `deleteBlocks`: `standard--blocks-selected-by-keys-grown-shrunk-moved-along-left-with-return-remo`, `standard--blocks-selected-while-someone-else-types-in-them-and-adds-one`, `standard--mod-backspace-and-mod-delete-after-escape-delete-the-block-and-undo-br` and 1 more
- `deleteEmptyBlock`: `standard--delete-at-the-end-of-an-item-in-an-empty-item-and-in-an-empty-line`
- `deleteSelection`: `standard--a-divider-return-on-it-makes-a-line-backspace-after-it-and-delete-befo`, `standard--backspace-and-delete-with-text-selected-in-one-block-and-across-two`, `standard--changes-from-elsewhere-between-the-ends-of-a-selection-over-blocks`
- `enterBlocks`: `standard--blocks-selected-by-keys-grown-shrunk-moved-along-left-with-return-remo`, `standard--a-composition-ends-where-it-is-when-blocks-are-selected-or-the-caret-g`, `standard--blocks-selected-in-a-list-stay-selected-when-it-is-made-another-kind-a` and 3 more
- `event toggleAttribute`: `standard--a-task-s-checkbox-tapped-ticks-it-tapped-again-clears-it`
- `exitCode`: `standard--shift-return-in-a-code-block-leaves-it`
- `extendBlocks`: `standard--blocks-selected-by-keys-grown-shrunk-moved-along-left-with-return-remo`, `standard--blocks-selected-while-someone-else-types-in-them-and-adds-one`, `standard--mod-backspace-and-mod-delete-after-escape-delete-the-block-and-undo-br`
- `insertBlock`: `standard--block-types-by-command`
- `insertNode`: `standard--an-image-by-command-and-none-without-an-address`
- `joinBackward`: `standard--return-in-the-middle-of-an-item-splits-it-backspace-joins-it-back`, `standard--backspace-in-an-empty-item-and-at-the-start-of-the-first-item`, `standard--a-divider-return-on-it-makes-a-line-backspace-after-it-and-delete-befo`
- `joinForward`: `standard--shift-return-delete-at-a-block-s-end-select-all-and-type`, `standard--delete-at-the-end-of-an-item-in-an-empty-item-and-in-an-empty-line`
- `liftEmptyBlock`: `standard--a-bullet-list-from-return-to-the-next-item-return-twice-to-leave-it`, `standard--a-numbered-list-from-1-and-one-that-goes-on-from-2`, `standard--tasks-from-and` and 4 more
- `liftItem`: `standard--tab-nests-an-item-shift-tab-lifts-it-also-in-tasks`, `standard--a-quote-and-list-levels-by-command-and-out-again`, `standard--tasks-nested-and-lifted-by-command-and-by-shift-tab` and 1 more
- `lineBreak`: `standard--shift-return-delete-at-a-block-s-end-select-all-and-type`
- `moveBlockSelection`: `standard--blocks-selected-by-keys-grown-shrunk-moved-along-left-with-return-remo`, `standard--up-and-down-after-escape-the-block-beside-is-selected-and-none-past-th`
- `newlineInCode`: `standard--a-quote-from-and-a-code-block-from-ts-where-return-is-a-newline`, `standard--an-input-method-in-a-code-block-and-at-its-end-and-return-after-it`
- `redo`: `standard--undo-and-redo-by-key-and-command-across-an-input-rule`, `standard--undo-by-pauses-what-is-typed-within-half-a-second-is-one-step`, `standard--undo-remembers-a-hundred-steps-and-a-few-more` and 4 more
- `rule mark`: `standard--bold-italic-code-strike-and-highlight-typed-in-markdown`, `standard--backspace-right-after-an-input-rule-takes-it-back-and-only-then`, `standard--code-before-the-caret-stops-a-rule-code-after-it-does-not` and 5 more
- `rule textblock`: `standard--headings-from-and-and-stays-text`, `standard--a-quote-from-and-a-code-block-from-ts-where-return-is-a-newline`, `standard--undo-right-after-a-rule-takes-back-only-the-rule` and 5 more
- `rule wrap`: `standard--a-bullet-list-from-return-to-the-next-item-return-twice-to-leave-it`, `standard--a-numbered-list-from-1-and-one-that-goes-on-from-2`, `standard--tasks-from-and` and 7 more
- `selectAll`: `standard--shift-return-delete-at-a-block-s-end-select-all-and-type`, `standard--the-whole-page-selected-by-command-and-typed-over`
- `selectBlock`: `standard--blocks-selected-by-keys-grown-shrunk-moved-along-left-with-return-remo`, `standard--blocks-selected-while-someone-else-types-in-them-and-adds-one`, `standard--a-composition-ends-where-it-is-when-blocks-are-selected-or-the-caret-g` and 4 more
- `selectNodeBackward`: none
- `selectNodeForward`: none
- `setBlock`: `standard--block-types-by-key-option-shortcuts-and-shift-digits`, `standard--headings-and-code-by-command-toggled-set-and-a-level-out-of-range`
- `setBlockClearing`: `standard--headings-and-code-by-command-toggled-set-and-a-level-out-of-range`
- `setLink`: `standard--marks-and-a-link-by-command-on-a-selection-and-with-only-a-caret`
- `sinkItem`: `standard--tab-nests-an-item-shift-tab-lifts-it-also-in-tasks`, `standard--a-quote-and-list-levels-by-command-and-out-again`, `standard--tasks-nested-and-lifted-by-command-and-by-shift-tab` and 1 more
- `splitBlock`: `standard--headings-from-and-and-stays-text`, `standard--a-quote-from-and-a-code-block-from-ts-where-return-is-a-newline`, `standard--backspace-in-an-empty-item-and-at-the-start-of-the-first-item` and 16 more
- `splitItem`: `standard--a-bullet-list-from-return-to-the-next-item-return-twice-to-leave-it`, `standard--a-numbered-list-from-1-and-one-that-goes-on-from-2`, `standard--tasks-from-and` and 8 more
- `toggleBlock`: `standard--block-types-by-key-option-shortcuts-and-shift-digits`, `standard--headings-and-code-by-command-toggled-set-and-a-level-out-of-range`, `standard--option-with-3-to-6`
- `toggleList`: `standard--block-types-by-key-option-shortcuts-and-shift-digits`, `standard--block-types-by-command`, `standard--blocks-selected-in-a-list-stay-selected-when-it-is-made-another-kind-a`
- `toggleMark`: `standard--marks-toggled-by-key-on-a-selection-and-switched-on-before-typing`, `standard--a-mark-toggled-on-a-partly-marked-selection-marks-all-of-it`, `standard--marks-and-a-link-by-command-on-a-selection-and-with-only-a-caret` and 2 more
- `toggleWrap`: `standard--block-types-by-key-option-shortcuts-and-shift-digits`, `standard--a-quote-and-list-levels-by-command-and-out-again`
- `undo`: `standard--undo-and-redo-by-key-and-command-across-an-input-rule`, `standard--undo-right-after-a-rule-takes-back-only-the-rule`, `standard--undo-by-pauses-what-is-typed-within-half-a-second-is-one-step` and 19 more

## Steps of chains

- `Backspace › deleteBlocks`: `standard--blocks-selected-by-keys-grown-shrunk-moved-along-left-with-return-remo`, `standard--blocks-selected-while-someone-else-types-in-them-and-adds-one`, `standard--shift-tab-on-blocks-of-two-depths-leaves-whole-blocks-selected`
- `Backspace › deleteSelection`: `standard--backspace-and-delete-with-text-selected-in-one-block-and-across-two`, `standard--changes-from-elsewhere-between-the-ends-of-a-selection-over-blocks`
- `Backspace › joinBackward`: `standard--return-in-the-middle-of-an-item-splits-it-backspace-joins-it-back`, `standard--backspace-in-an-empty-item-and-at-the-start-of-the-first-item`, `standard--a-divider-return-on-it-makes-a-line-backspace-after-it-and-delete-befo`
- `Backspace › selectNodeBackward`: none
- `Delete › deleteBlocks`: `standard--blocks-selected-by-keys-grown-shrunk-moved-along-left-with-return-remo`
- `Delete › deleteEmptyBlock`: `standard--delete-at-the-end-of-an-item-in-an-empty-item-and-in-an-empty-line`
- `Delete › deleteSelection`: `standard--a-divider-return-on-it-makes-a-line-backspace-after-it-and-delete-befo`, `standard--backspace-and-delete-with-text-selected-in-one-block-and-across-two`
- `Delete › joinForward`: `standard--shift-return-delete-at-a-block-s-end-select-all-and-type`, `standard--delete-at-the-end-of-an-item-in-an-empty-item-and-in-an-empty-line`
- `Delete › selectNodeForward`: none
- `Enter › createParagraphNear`: `standard--a-divider-return-on-it-makes-a-line-backspace-after-it-and-delete-befo`
- `Enter › enterBlocks`: `standard--blocks-selected-by-keys-grown-shrunk-moved-along-left-with-return-remo`, `standard--a-composition-ends-where-it-is-when-blocks-are-selected-or-the-caret-g`, `standard--blocks-selected-in-a-list-stay-selected-when-it-is-made-another-kind-a` and 2 more
- `Enter › liftEmptyBlock`: `standard--a-bullet-list-from-return-to-the-next-item-return-twice-to-leave-it`, `standard--a-numbered-list-from-1-and-one-that-goes-on-from-2`, `standard--tasks-from-and` and 4 more
- `Enter › newlineInCode`: `standard--a-quote-from-and-a-code-block-from-ts-where-return-is-a-newline`, `standard--an-input-method-in-a-code-block-and-at-its-end-and-return-after-it`
- `Enter › splitBlock`: `standard--headings-from-and-and-stays-text`, `standard--a-quote-from-and-a-code-block-from-ts-where-return-is-a-newline`, `standard--backspace-in-an-empty-item-and-at-the-start-of-the-first-item` and 16 more
- `Enter › splitItem (1)`: `standard--a-bullet-list-from-return-to-the-next-item-return-twice-to-leave-it`, `standard--a-numbered-list-from-1-and-one-that-goes-on-from-2`, `standard--return-in-the-middle-of-an-item-splits-it-backspace-joins-it-back` and 5 more
- `Enter › splitItem (2)`: `standard--tasks-from-and`, `standard--return-at-the-start-in-the-middle-and-at-the-end-of-a-ticked-task-the`, `standard--return-at-the-start-in-the-middle-and-at-the-end-of-a-task-that-is-not`
- `Shift-Enter › enterBlocks`: `standard--shift-return-after-escape-the-caret-at-the-block-s-end-and-nothing-is`
- `Shift-Enter › exitCode`: `standard--shift-return-in-a-code-block-leaves-it`
- `Shift-Enter › lineBreak`: `standard--shift-return-delete-at-a-block-s-end-select-all-and-type`
- `Shift-Tab › liftItem (1)`: `standard--tab-nests-an-item-shift-tab-lifts-it-also-in-tasks`, `standard--shift-tab-on-blocks-of-two-depths-leaves-whole-blocks-selected`
- `Shift-Tab › liftItem (2)`: `standard--tasks-nested-and-lifted-by-command-and-by-shift-tab`
- `Tab › sinkItem (1)`: `standard--tab-nests-an-item-shift-tab-lifts-it-also-in-tasks`, `standard--undo-bold-and-tab-while-an-input-method-composes`
- `Tab › sinkItem (2)`: `standard--tab-nests-an-item-shift-tab-lifts-it-also-in-tasks`
- `indent › sinkItem (1)`: `standard--a-quote-and-list-levels-by-command-and-out-again`
- `indent › sinkItem (2)`: `standard--tasks-nested-and-lifted-by-command-and-by-shift-tab`
- `outdent › liftItem (1)`: `standard--a-quote-and-list-levels-by-command-and-out-again`
- `outdent › liftItem (2)`: `standard--tasks-nested-and-lifted-by-command-and-by-shift-tab`

## Keys

- `ArrowDown`: `standard--blocks-selected-by-keys-grown-shrunk-moved-along-left-with-return-remo`, `standard--up-and-down-after-escape-the-block-beside-is-selected-and-none-past-th`
- `ArrowUp`: `standard--blocks-selected-by-keys-grown-shrunk-moved-along-left-with-return-remo`, `standard--up-and-down-after-escape-the-block-beside-is-selected-and-none-past-th`
- `Backspace`: `standard--return-in-the-middle-of-an-item-splits-it-backspace-joins-it-back`, `standard--backspace-in-an-empty-item-and-at-the-start-of-the-first-item`, `standard--blocks-selected-by-keys-grown-shrunk-moved-along-left-with-return-remo` and 5 more
- `Delete`: `standard--shift-return-delete-at-a-block-s-end-select-all-and-type`, `standard--delete-at-the-end-of-an-item-in-an-empty-item-and-in-an-empty-line`, `standard--blocks-selected-by-keys-grown-shrunk-moved-along-left-with-return-remo` and 2 more
- `Enter`: `standard--a-bullet-list-from-return-to-the-next-item-return-twice-to-leave-it`, `standard--a-numbered-list-from-1-and-one-that-goes-on-from-2`, `standard--tasks-from-and` and 34 more
- `Escape`: `standard--blocks-selected-by-keys-grown-shrunk-moved-along-left-with-return-remo`, `standard--blocks-selected-while-someone-else-types-in-them-and-adds-one`, `standard--a-composition-ends-where-it-is-when-blocks-are-selected-or-the-caret-g` and 4 more
- `Mod-Alt-0`: `standard--block-types-by-key-option-shortcuts-and-shift-digits`
- `Mod-Alt-1`: `standard--block-types-by-key-option-shortcuts-and-shift-digits`
- `Mod-Alt-2`: `standard--block-types-by-key-option-shortcuts-and-shift-digits`
- `Mod-Alt-3`: `standard--option-with-3-to-6`
- `Mod-Alt-4`: `standard--option-with-3-to-6`
- `Mod-Alt-5`: `standard--option-with-3-to-6`
- `Mod-Alt-6`: `standard--option-with-3-to-6`
- `Mod-Alt-c`: `standard--block-types-by-key-option-shortcuts-and-shift-digits`
- `Mod-Backspace`: `standard--mod-backspace-and-mod-delete-after-escape-delete-the-block-and-undo-br`
- `Mod-Delete`: `standard--mod-backspace-and-mod-delete-after-escape-delete-the-block-and-undo-br`
- `Mod-Shift-7`: `standard--block-types-by-key-option-shortcuts-and-shift-digits`
- `Mod-Shift-8`: `standard--block-types-by-key-option-shortcuts-and-shift-digits`
- `Mod-Shift-9`: `standard--block-types-by-key-option-shortcuts-and-shift-digits`
- `Mod-Shift-b`: `standard--block-types-by-key-option-shortcuts-and-shift-digits`
- `Mod-Shift-h`: `standard--marks-toggled-by-key-on-a-selection-and-switched-on-before-typing`
- `Mod-Shift-s`: `standard--marks-toggled-by-key-on-a-selection-and-switched-on-before-typing`
- `Mod-Shift-z`: `standard--undo-and-redo-by-key-and-command-across-an-input-rule`, `standard--undo-by-pauses-what-is-typed-within-half-a-second-is-one-step`, `standard--undo-remembers-a-hundred-steps-and-a-few-more` and 4 more
- `Mod-a`: `standard--shift-return-delete-at-a-block-s-end-select-all-and-type`
- `Mod-b`: `standard--marks-toggled-by-key-on-a-selection-and-switched-on-before-typing`, `standard--a-mark-toggled-on-a-partly-marked-selection-marks-all-of-it`, `standard--undo-bold-and-tab-while-an-input-method-composes`
- `Mod-e`: `standard--marks-toggled-by-key-on-a-selection-and-switched-on-before-typing`
- `Mod-i`: `standard--marks-toggled-by-key-on-a-selection-and-switched-on-before-typing`
- `Mod-y`: `standard--undo-and-redo-by-key-and-command-across-an-input-rule`
- `Mod-z`: `standard--undo-and-redo-by-key-and-command-across-an-input-rule`, `standard--undo-right-after-a-rule-takes-back-only-the-rule`, `standard--undo-by-pauses-what-is-typed-within-half-a-second-is-one-step` and 19 more
- `Shift-ArrowDown`: `standard--blocks-selected-by-keys-grown-shrunk-moved-along-left-with-return-remo`, `standard--blocks-selected-while-someone-else-types-in-them-and-adds-one`, `standard--mod-backspace-and-mod-delete-after-escape-delete-the-block-and-undo-br`
- `Shift-ArrowUp`: `standard--blocks-selected-by-keys-grown-shrunk-moved-along-left-with-return-remo`
- `Shift-Enter`: `standard--shift-return-delete-at-a-block-s-end-select-all-and-type`, `standard--shift-return-in-a-code-block-leaves-it`, `standard--shift-return-after-escape-the-caret-at-the-block-s-end-and-nothing-is`
- `Shift-Tab`: `standard--tab-nests-an-item-shift-tab-lifts-it-also-in-tasks`, `standard--tasks-nested-and-lifted-by-command-and-by-shift-tab`, `standard--shift-tab-on-blocks-of-two-depths-leaves-whole-blocks-selected`
- `Tab`: `standard--tab-nests-an-item-shift-tab-lifts-it-also-in-tasks`, `standard--undo-bold-and-tab-while-an-input-method-composes`

## Rules

- `blockquote`: `standard--a-quote-from-and-a-code-block-from-ts-where-return-is-a-newline`
- `bold`: `standard--bold-italic-code-strike-and-highlight-typed-in-markdown`, `standard--backspace-right-after-an-input-rule-takes-it-back-and-only-then`, `standard--code-before-the-caret-stops-a-rule-code-after-it-does-not` and 5 more
- `bulletList`: `standard--a-bullet-list-from-return-to-the-next-item-return-twice-to-leave-it`, `standard--undo-and-redo-by-key-and-command-across-an-input-rule`, `standard--backspace-right-after-an-input-rule-takes-it-back-and-only-then` and 3 more
- `code`: `standard--bold-italic-code-strike-and-highlight-typed-in-markdown`
- `codeBlock`: `standard--a-quote-from-and-a-code-block-from-ts-where-return-is-a-newline`
- `heading`: `standard--headings-from-and-and-stays-text`, `standard--undo-right-after-a-rule-takes-back-only-the-rule`, `standard--an-input-rule-waits-for-a-composition-to-end` and 4 more
- `highlight`: `standard--bold-italic-code-strike-and-highlight-typed-in-markdown`
- `italic`: `standard--bold-italic-code-strike-and-highlight-typed-in-markdown`
- `orderedList`: `standard--a-numbered-list-from-1-and-one-that-goes-on-from-2`, `standard--backspace-takes-back-a-numbered-list-s-rule-and-leaves-what-was-typed`
- `strike`: `standard--bold-italic-code-strike-and-highlight-typed-in-markdown`
- `taskList`: `standard--tasks-from-and`

## Events

- `taskItem toggle`: `standard--a-task-s-checkbox-tapped-ticks-it-tapped-again-clears-it`

## Blocks

- `blockquote`: `standard--a-quote-from-and-a-code-block-from-ts-where-return-is-a-newline`, `standard--block-types-by-key-option-shortcuts-and-shift-digits`, `standard--a-quote-and-list-levels-by-command-and-out-again` and 5 more
- `bulletList`: `standard--a-bullet-list-from-return-to-the-next-item-return-twice-to-leave-it`, `standard--return-in-the-middle-of-an-item-splits-it-backspace-joins-it-back`, `standard--backspace-in-an-empty-item-and-at-the-start-of-the-first-item` and 34 more
- `heading`: `standard--headings-from-and-and-stays-text`, `standard--block-types-by-key-option-shortcuts-and-shift-digits`, `standard--typing-over-a-selection-across-blocks` and 14 more
- `horizontalRule`: `standard--block-types-by-command`, `standard--a-divider-return-on-it-makes-a-line-backspace-after-it-and-delete-befo`, `standard--return-over-the-last-items-of-a-list-with-no-line-after-them-leaves-a` and 2 more
- `image`: `standard--an-image-by-command-and-none-without-an-address`, `standard--pasted-attributes-that-say-nothing-have-the-schema-s-default`
- `listItem`: `standard--a-bullet-list-from-return-to-the-next-item-return-twice-to-leave-it`, `standard--a-numbered-list-from-1-and-one-that-goes-on-from-2`, `standard--return-in-the-middle-of-an-item-splits-it-backspace-joins-it-back` and 37 more
- `orderedList`: `standard--a-numbered-list-from-1-and-one-that-goes-on-from-2`, `standard--block-types-by-key-option-shortcuts-and-shift-digits`, `standard--block-types-by-command` and 3 more
- `taskItem`: `standard--tasks-from-and`, `standard--tab-nests-an-item-shift-tab-lifts-it-also-in-tasks`, `standard--block-types-by-key-option-shortcuts-and-shift-digits` and 8 more
- `taskList`: `standard--tasks-from-and`, `standard--tab-nests-an-item-shift-tab-lifts-it-also-in-tasks`, `standard--block-types-by-key-option-shortcuts-and-shift-digits` and 8 more
