# Known, and left for later

What is wrong and loses nobody's text, or happens in fewer than about 1 in 10,000 rooms and loses nothing. One line each: what a
person sees, how often, the saved room. What loses or corrupts text is not listed here, it is fixed before the next build. Rooms
are in `packages/plume-rs/room-cases` or, by name, in the engine rounds' `rooms-found`.

- Undo in the web editor does nothing, as Yjs throws in the middle of it. 1 in 13,461 rooms; `TypeError-undefined-is-not-an-object-evaluating-id-client--3826362582`.
- Selected cells become a caret in the first of them when someone adds a row or a column to a table with merged cells. 3 in 10 such tables; no room.
- Fewer cells stay selected than could, when the row or column the selection began in goes. 1 in 100 such changes; no room.
- After a paste beside a merged cell some columns are numbered wrong in the view until the page is opened again. No count; no room.
- A letter someone typed and took back within the moment another person moves or converts that line comes back. Every such letter; no room.
- When you press Return in a line, what someone types at that moment in the half that goes down stays at the end of the first half. Every such letter; no room.
- What someone makes bold at the moment another person moves or converts that line stays as it was. Every such change; no room.
- "Turn into" over a range that begins inside a word cuts an emoji in two. No menu gives such a range; `turned-into-from-inside-a-word`.
- In the web editor in Chrome, what an input method shows is there twice when someone else changes the line it composes in, or takes away the callout around it. Every such change; recordings in `packages/plume-web/e2e/ledger.json`. Waits for a trial on a real keyboard.
- Someone else's change leaves other blocks selected than were, on the phone. 1 in 86,670 rooms; `others-blocks-are-selected-than-were-640137212` and `-654439904`.
- An undo puts a line's words back in another order for everyone else, and for the one who undid when the page is opened again (yjs#857). About 1 in 10,000 rooms; `room-cases`.
- Two updates that came out of order wait for each other until the next one, in released web editors (yjs#851). Fewer than 1 in 17,000 rooms; `room-cases`.
