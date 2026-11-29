# Add to Chat: tag panels, looks and roster entries as chat context

## Intent

The user makes small fixes ("her collar is the wrong color in this panel", "make the rooftop railing taller") through the
main chat. Today the agent only sees a roster summary and the last 3 panels, so it has to guess which panel or look the
user means, and may change the wrong one. The user wants to point at the exact thing from where they are looking at it.

## Goals

- A **+ Add to Chat** button on the things themselves:
  - the selected panel's toolbar on the strip;
  - every look tile: a character's variation, an item's usage, a location's state;
  - the detail view of a character, an item and a location (the whole entry).
- A click adds a chip ("Panel 7", "Mira · school uniform", "Rooftop · night") above the main chat box. The same thing
  twice adds nothing; each chip has an ✕.
- On send, the agent gets the full current details of each tagged thing (what the `get_*` tools return for it), with
  the instruction that tagged things are what the user means: change those and nothing else.
- The chips stay on the user's message in the thread. A tagged thing deleted later is reported to the agent as gone, and the
  history keeps the name it had.

## Non-goals

- No @ picker inside the chat box.
- The panel side chat is unchanged (it already knows its panel).
- Pictures are not attached automatically. The agent views them with its viewing tools when it needs to, which also
  works when Claude Code runs the chat.

## Anti-goals

- The agent editing something the user did not tag, when the user tagged something.
- Chips that silently point at the wrong look (ids, not names, identify a tag).

## Constraints

- Characters, items and locations are twins (AGENTS.md): the button, chip, context text and tests exist once per kind and
  stay alike.
- `agent:send` changes go through `IpcContract`, `channelSet` and `parseInput`.
- User-visible text ("Add to Chat", chip labels) is asserted verbatim in tests.
- If the agent's system prompt changes (`resources/agent-docs/AGENTS.md`), keep the workflow-docs lint green.

## Approaches considered

- **A. An @ picker in the chat box.** Covers every kind in one place, but the user is usually looking at the thing, not
  the chat.
- **B. A button on the things themselves.** Chosen by the user: it is where the fix starts.
- **C. Plain text references inserted in the message.** Cheapest, but easy to break and nothing to show in history.

## Decided

- Approach B, with a **+** icon and the words **Add to Chat**.
- The button is off when no chat session is open, and while Claude Code is driving the session (its chat box is locked).

## Calls made while writing this (check them)

- On look tiles and detail views the button shows the + and the words "Add to Chat". On the panel toolbar, where the
  other tools are icons only, it is a + icon whose tooltip and accessible name are "Add to Chat".
- Chips live in the chat draft next to the draft text, shared across sessions as the draft text is, and clear on send.
  The Continue story button sends none and leaves them.
- At most 20 chips per message (the button turns off at 20), and a chip label is clipped to 200 characters.
- Each tag is stored on the user message as ids plus the label shown at the time (`{ kind, id, lookId?, label }`).
- The context text is built in the main process at send time, so it reflects the current state, not the state when the
  chip was added.

## As built

- The block is appended to the turn's state snapshot (`src/main/agent/tagged-context.ts`), so the model loop and a
  Claude Code run both get it with the user turn:

  ```
  <tagged_by_user>
  The user pointed at these with Add to Chat. This message is about them: make the change to these and leave everything else as it is, unless the message asks for more.
  - <label> (<kind> <id>[, <variation|usage|state> <lookId>]): <details>
  </tagged_by_user>
  ```

  `<details>` is the thing's JSON, trimmed because every past snapshot is replayed: a panel keeps only a summary of its
  current version (no prompt, field copy, references or check), an entry tagged with one look keeps only that look, and
  a whole entry lists its looks by id, name, kind and status. The `get_*` tools have the full record.
- Opening or closing a project clears the chips, since their ids belong to the project they came from. A missing thing is `no longer exists`; a missing look
  is `the tagged <word> no longer exists; now: <entry JSON>`.
- Chips reuse the composer's attachment pills. A panel chip keeps the number the panel had when it was tagged.
