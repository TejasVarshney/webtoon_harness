# Add to Chat Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A "+ Add to Chat" button on panels, looks (variations, usages, states) and roster entries that puts a chip in the main chat box. When the message is sent, the agent gets the full current details of each tagged thing.

**Architecture:** A chip is a `ChatRef` (`{ kind, id, lookId, label }`) kept in the chat store next to the draft text. `agent:send` carries the refs. In the main process, `stateWithTags` appends a `<tagged_by_user>` block to the state snapshot. Both the model loop and the Claude Code backend already put the snapshot in the user turn, so both see it. The refs are stored on the user message, so the history shows the chips.

**Tech Stack:** Electron, React, TypeScript, zustand, zod, vitest, Testing Library, lucide-react.

**Spec:** `docs/superpowers/specs/2026-11-30-add-to-chat-design.md`

## Global Constraints

- Button text: `Add to Chat`, with lucide `Plus` before it. On the panel toolbar it is icon-only: `aria-label="Add to Chat"`, `title="Add to Chat"`.
- Chip labels: panel `Panel <n>` (1-based place in its episode); look `<entry name> · <look name>`; whole entry `<entry name>`.
- The button is disabled when no chat session is open (`sessionId === null`) or the open session has `driver === 'claude-code'`.
- Characters, items and locations are twins: each change is made for all three, with matching tests.
- User-visible text is asserted verbatim in tests.
- New or changed IPC input is validated with `parseInput`. `refs` is optional on `agent:send`, so existing callers keep working.
- No change to `resources/agent-docs/` or `src/main/domain/prompts.ts`: the instruction travels inside the tagged block.
- Work in a git worktree on a new branch `feat/add-to-chat` cut from `origin/main` (local `main` lags), using superpowers:using-git-worktrees. Copy only the spec and this plan into it. The main checkout has the user's uncommitted `README.md`, `live-runs/` and `writeup/`. Never touch, stage or commit them.
- Every commit stages only the files its task lists, by name. Never use `git add -A` or `git add .`.
- At most 20 tags per message, and labels of at most 200 characters (`MAX_CHAT_REFS`, `MAX_REF_LABEL` in `src/shared/chat-ref.ts`). The client enforces both before the server would refuse.

## Review Focus

- The same look tagged twice gives one chip, and the same entry with two different looks gives two. Dedupe on `kind|id|lookId` (Task 4).
- A thing deleted between tagging and sending is reported as gone, and the send still goes through (Task 2).
- The Continue story button sends no chips and leaves the user's chips in the box (Task 4).
- Old transcripts, whose user messages have no `refs`, still load and render (Task 1, Task 4).
- When Claude Code is the agent, its prompt contains the tagged block (Task 3).
- A 21st chip, or a very long character name, must not make the send fail. The button stops at 20, and labels are clipped (Tasks 1, 4 and 5).
- Size: `anthropic.ts` and `openai-chat.ts` replay every past user message's `stateSnapshot`, so each tagged block stays in context on every later turn. Keep `<details>` lean (Task 2).

---

### Task 1: The `ChatRef` type on messages and on `agent:send`

**Files:**
- Modify: `src/shared/schemas.ts` (add `ChatRefSchema`, and `refs` on `UserMessageSchema` near line 429)
- Modify: `src/shared/types.ts` (export `type ChatRef`)
- Modify: `src/shared/ipc.ts:95` (`agent:send` req gains `refs?: ChatRef[]`)
- Create: `src/shared/chat-ref.ts`
- Test: `src/shared/schemas.test.ts`, `src/shared/chat-ref.test.ts`

**Interfaces:**
- Produces:
  - `ChatRefSchema = z.object({ kind: z.enum(['panel', 'character', 'item', 'location']), id: Id, lookId: Id.nullable(), label: z.string().min(1).max(200) })`. `lookId` is null for a panel and for a whole entry.
  - `type ChatRef = z.infer<typeof ChatRefSchema>`
  - `UserMessage.refs?: ChatRef[]` (`.optional()`, not `.default`, so the many places that build a `UserMessage` stay unchanged).
  - `chatRefKey(ref: ChatRef): string`, which returns `` `${kind}|${id}|${lookId ?? ''}` `` (in `src/shared/chat-ref.ts`).
  - `MAX_CHAT_REFS = 20`, `MAX_REF_LABEL = 200`, and `clipRefLabel(label: string): string`, which trims and cuts to 199 characters plus `…` when the label is longer than 200 (all in `chat-ref.ts`; `ChatRefSchema` uses `MAX_REF_LABEL`).

- [ ] **Step 1: Write the failing tests**

In `schemas.test.ts`, add `it('a user message without refs still parses, and one with refs keeps them')`: parse an old user message object with no `refs`, then `expect(parsed.refs).toBeUndefined()`. Parse one with `refs: [{ kind: 'character', id: 'chr_aaaaaaaaaa', lookId: 'var_aaaaaaaaaa', label: 'Mira · school uniform' }]` and `expect(parsed.refs).toEqual([...])`. Also expect `ChatRefSchema.safeParse({ kind: 'episode', ... }).success` to be `false`.

In `chat-ref.test.ts`, add `it('keys a ref by kind, id and look')`: two refs differing only in `lookId` have different keys, and a panel ref keys as `'panel|pnl_aaaaaaaaaa|'`. Add `it('clips a long label to 200 characters')`: `clipRefLabel('x'.repeat(250))` has length 200 and ends with `…`, and a short label comes back unchanged.

- [ ] **Step 2: Run and see them fail**

Run: `npx vitest run src/shared/schemas.test.ts src/shared/chat-ref.test.ts`
Expected: FAIL (`ChatRefSchema` and `chatRefKey` are not defined)

- [ ] **Step 3: Add the schema, type, helper and IPC field**

- [ ] **Step 4: Run the tests and `npx tsc --noEmit -p tsconfig.node.json` (or `npm run typecheck`)**

Expected: PASS, no type errors

- [ ] **Step 5: Commit** (`feat: a chat message can carry tagged refs`). Include the spec doc in this first commit.

---

### Task 2: The tagged block the agent reads

**Files:**
- Create: `src/main/agent/tagged-context.ts`
- Test: `src/main/agent/tagged-context.test.ts` (use `testServices`, `tempProject` and the factories in `src/main/test/`)

**Interfaces:**
- Consumes: `ChatRef` (Task 1); `services.panels.get`, `services.characters.get`, `services.items.get`, `services.locations.get`, each `(ctx, id)`, which throw `EntityNotFoundError` (or `PathEscapeError`) when the thing is missing; `projectStateText(services, ctx, activeEpisodeId)` from `project-state.ts`.
- Produces:
  - `taggedContextText(services: Services, ctx: ProjectContext, refs: ChatRef[]): Promise<string | null>`, which is null for no refs.
  - `stateWithTags(services: Services, ctx: ProjectContext, activeEpisodeId: string | null, refs: ChatRef[]): Promise<string>`. It returns `projectStateText(...)`, followed by `\n\n` and the tagged block when there is one.

Exact copy of the block (one line per ref, in chip order):

```
<tagged_by_user>
The user pointed at these with Add to Chat. This message is about them: make the change to these and leave everything else as it is, unless the message asks for more.
- <label> (<kind> <id>[, <lookWord> <lookId>]): <details>
</tagged_by_user>
```

- `<lookWord>` is `variation` for a character, `usage` for an item and `state` for a location.
- `<details>` is compact `JSON.stringify` of what the `get_*` tool returns, trimmed, because every past block is replayed on later turns:
  - for a panel, `versions` keeps only the current version (`currentVersionId`);
  - for a character, item or location tagged with a look, its looks array (`variations`, `usages` or `states`) keeps only that look;
  - a whole entry keeps all its looks.
- If the thing is missing, `<details>` is `no longer exists`.
- If the entry exists but its look does not, `<details>` is `the tagged <lookWord> no longer exists; now: <entry JSON>`.
- Any other error propagates.

- [ ] **Step 1: Write the failing tests**
  - `it('is null with no refs')`
  - `it('gives a tagged panel with only its current version')`: create a panel with two versions, and assert the line starts with `- Panel 2 (panel <id>): ` and that the JSON's `versions` has length 1 with the current id.
  - `it('names the tagged look of a character, an item and a location')`: one `it.each` over the three kinds, each entry having two looks. Assert `(character <id>, variation <vid>)`, `(item <id>, usage <uid>)` and `(location <id>, state <sid>)`, followed by the entry's JSON, whose looks array holds only the tagged look.
  - `it('says when a tagged thing or its look is gone')`: an unknown panel id gives `: no longer exists`; a real character with an unknown variation gives `: the tagged variation no longer exists; now: {`.
  - `it('appends the block after the project state')`: `stateWithTags` starts with `<project_state>` and contains `\n\n<tagged_by_user>\nThe user pointed at these with Add to Chat.`. With `[]` it equals `projectStateText(...)`.

- [ ] **Step 2: Run and see them fail**

Run: `npx vitest run src/main/agent/tagged-context.test.ts`
Expected: FAIL (module not found)

- [ ] **Step 3: Implement both functions in `tagged-context.ts`**

Resolve the refs one after another; the order of the lines matters.

- [ ] **Step 4: Run the tests**

Expected: PASS

- [ ] **Step 5: Commit** (`feat: the agent reads what the user tagged`)

---

### Task 3: `agent:send` carries refs to both agents

**Files:**
- Modify: `src/main/ipc/handlers/agent.ts` (`SendSchema` gains `refs: z.array(ChatRefSchema).max(20).optional()`)
- Modify: `src/main/agent/agent-runner.ts` (`StartRunInput.refs?: ChatRef[]`. In `prepare`, replace `projectStateText(...)` with `stateWithTags(..., input.refs ?? [])`, and set `refs` on the user message when there are any)
- Modify: `src/main/plugins/claude-code/claude-code-backend.ts:191-201` (the same two changes)
- Test: `src/main/agent/agent-runner.test.ts`, `src/main/plugins/claude-code/claude-code-backend.test.ts`, `src/main/ipc/handlers/` (an agent handler test, if one exists; else add `it` cases to the nearest handler test that uses `parseInput`)

**Interfaces:**
- Consumes: `stateWithTags` (Task 2), `ChatRefSchema` (Task 1).
- Produces: a stored user message with `refs` set (left out when empty), and a snapshot holding the tagged block.

- [ ] **Step 1: Write the failing tests**
  - agent-runner: `it('puts tagged refs in the snapshot and on the stored message')`. Create a character, start with `refs: [{ kind: 'character', id, lookId: null, label: 'Mira' }]`, then assert that the stored `stateSnapshot` contains `<tagged_by_user>` and `- Mira (character <id>): {`, and that `msgs[0].refs` equals the input.
  - agent-runner: `it('stores no refs when none were tagged')`: `msgs[0]` has no `refs` key.
  - claude-code-backend: `it('leads the prompt with the tagged block')`. Use the test file's existing fake child or stdin capture, and assert that the stdin prompt contains `<tagged_by_user>` before the user's text.
  - handler: `it('refuses a malformed ref')`: `kind: 'episode'` rejects with a message starting `Invalid input`.

- [ ] **Step 2: Run and see them fail**

Run: `npx vitest run src/main/agent/agent-runner.test.ts src/main/plugins/claude-code/claude-code-backend.test.ts`
Expected: FAIL

- [ ] **Step 3: Wire it through**

- [ ] **Step 4: Run the tests above**

Expected: PASS

- [ ] **Step 5: Commit** (`feat: agent:send carries tagged refs`)

---

### Task 4: Chips in the chat box and in the history

**Files:**
- Modify: `src/renderer/src/stores/chat-store.ts` (draft refs)
- Modify: `src/renderer/src/components/chat/send-message.ts` (`refs` parameter)
- Modify: `src/renderer/src/components/chat/Composer.tsx` (an `attachments?: ReactNode` slot, drawn inside `.composer-box` before the image list)
- Modify: `src/renderer/src/components/chat/ChatPane.tsx` (draws the chips, and sends with them)
- Modify: `src/renderer/src/components/chat/MessageList.tsx:51-63` (draws a user message's chips)
- Modify: `src/renderer/src/styles.css` (`.chat-refs` reuses the `.composer-attachments` pill look; the history chips are not removable)
- Test: `src/renderer/src/stores/chat-store.test.ts` (create if absent), `ChatPane.test.tsx`, `MessageList.test.tsx`, `ContinueStoryButton.test.tsx`

**Interfaces:**
- Consumes: `ChatRef`, `chatRefKey` (Task 1).
- Produces:
  - Chat store: `draftRefs: ChatRef[]`, `addDraftRef(ref: ChatRef): void` (dedupes by `chatRefKey` and keeps the first; ignores the ref once `MAX_CHAT_REFS` are held), `removeDraftRef(key: string): void`, `clearDraftRefs(): void`. Like `draft`, the chips are shared across sessions and survive a session switch.
  - `sendUserMessage(text: string, imagePaths: string[], refs: ChatRef[] = []): void`. It puts `refs` on the optimistic message (only when non-empty) and on `agent:send`.
  - `ChatPane` composer `onSend`: reads `draftRefs`, calls `sendUserMessage(text, images, refs)`, then `clearDraftRefs()`. `ContinueStoryButton` keeps calling with no refs.
  - Draft chips: `<ul className="composer-attachments chat-refs" aria-label="Tagged">`. Each `<li data-testid="chat-ref-chip">` holds the label and an ✕ button with `aria-label={`Remove ${label}`}`.
  - History chips: `<ul className="chat-refs" aria-label="Tagged">`, with `<li data-testid="message-ref">{label}</li>`, before the message text.

- [ ] **Step 1: Write the failing tests**
  - store: `it('adds a ref once and removes it by key')`. Add the same ref twice and get length 1; add the same id with another `lookId` and get length 2; then `removeDraftRef(chatRefKey(first))`.
  - store: `it('holds at most 20 refs')`: adding 21 distinct refs leaves 20.
  - ChatPane: `it('shows tagged chips and sends them with the message')`. Seed `draftRefs` with one ref labelled `Panel 3`, type `fix her collar{Enter}`, and assert the fake api got `agent:send` with `refs: [that ref]`. After sending, `queryAllByTestId('chat-ref-chip')` is empty.
  - ChatPane: `it('removes a chip with its ✕')`: click `Remove Panel 3`, and the chip is gone.
  - ContinueStoryButton: `it('sends no tagged refs and leaves the chips')`: with a seeded chip, its click sends `refs: []` (or none), and `draftRefs` still has the chip.
  - MessageList: `it('shows the chips a user message was sent with')`: a user message with `refs` shows `message-ref` items with the labels, and one without `refs` shows none.

- [ ] **Step 2: Run and see them fail**

Run: `npx vitest run src/renderer/src/stores src/renderer/src/components/chat`
Expected: FAIL

- [ ] **Step 3: Implement**

- [ ] **Step 4: Run the tests above**

Expected: PASS

- [ ] **Step 5: Commit** (`feat: tagged chips in the chat box and the history`)

---

### Task 5: The Add to Chat button, and the panel toolbar

**Files:**
- Create: `src/renderer/src/components/chat/AddToChatButton.tsx`
- Modify: `src/renderer/src/components/visualizer/PanelTools.tsx` (in the bar, after `AddBubbleMenu` and before the first divider)
- Test: `src/renderer/src/components/chat/AddToChatButton.test.tsx`, `src/renderer/src/components/visualizer/PanelTools.test.tsx`

**Interfaces:**
- Consumes: `addDraftRef` (Task 4); `useAppStore` `sessionId` and `sessions`; `usePanelsStore` `panelsByEpisode`.
- Produces: `AddToChatButton({ chatRef, iconOnly = false }: { chatRef: ChatRef; iconOnly?: boolean })`.
  - Every button has `data-testid="add-to-chat"`.
  - Full form: `<button type="button">` holding `<Plus size={14} aria-hidden="true" />` and the text `Add to Chat`.
  - Icon form: `className="icon-button"`, `aria-label="Add to Chat"`, `title="Add to Chat"`, with a `Plus size={15}` icon.
  - Disabled, with title `Open a chat session first`, when `sessionId === null`.
  - Disabled, with title `This session is driven by Claude Code`, when the open session's `driver === 'claude-code'`.
  - Disabled, with title `Up to 20 tags per message`, when `draftRefs.length >= MAX_CHAT_REFS` and this ref is not among them.
  - A click calls `addDraftRef({ ...chatRef, label: clipRefLabel(chatRef.label) })`.
  - PanelTools builds `{ kind: 'panel', id: panel.id, lookId: null, label: `Panel ${n}` }`, where `n` is the panel's 1-based index in `panelsByEpisode[panel.episodeId]` (fall back to `Panel` alone if it is not found).

- [ ] **Step 1: Write the failing tests**
  - AddToChatButton: `it('adds its ref to the chat box')`: with a session open, a click puts the ref in `draftRefs`.
  - AddToChatButton: `it('is off with no session open, in a session Claude Code drives, and at 20 tags')`: check all three disabled states and their titles verbatim.
  - AddToChatButton: `it('clips a long name')`: a 250-character label is stored as 200 characters ending in `…`.
  - AddToChatButton: `it('icon form is labelled Add to Chat')`: `getByRole('button', { name: 'Add to Chat' })` shows no visible text.
  - PanelTools: `it('Add to Chat tags the panel by its number')`: with the second panel of an episode selected, a click adds `{ kind: 'panel', id, lookId: null, label: 'Panel 2' }`.

- [ ] **Step 2: Run and see them fail**

Run: `npx vitest run src/renderer/src/components/chat/AddToChatButton.test.tsx src/renderer/src/components/visualizer/PanelTools.test.tsx`
Expected: FAIL

- [ ] **Step 3: Implement**

- [ ] **Step 4: Run the tests above**

Expected: PASS

- [ ] **Step 5: Commit** (`feat: Add to Chat on the panel toolbar`)

---

### Task 6: Add to Chat on looks and roster entries (twins)

**Files:**
- Modify: `src/renderer/src/components/characters/VariationGrid.tsx` (in `.variation-actions`, first button)
- Modify: `src/renderer/src/components/items/UsageGrid.tsx` (`.variation-actions`)
- Modify: `src/renderer/src/components/locations/StateGrid.tsx` (`.variation-actions`)
- Modify: `src/renderer/src/components/characters/CharacterStudio.tsx`, `src/renderer/src/components/items/ItemStudio.tsx`, `src/renderer/src/components/locations/LocationStudio.tsx` (the detail view's `.detail-actions`, first; not the "New …" form's header)
- Test: `CharacterStudio.test.tsx`, `ItemStudio.test.tsx`, `LocationStudio.test.tsx`

**Interfaces:**
- Consumes: `AddToChatButton` (Task 5).
- Look refs: `{ kind: 'character', id: character.id, lookId: v.id, label: `${character.name} · ${v.name}` }`, and the same for item usages and location states.
- Entry refs: `{ kind, id, lookId: null, label: name }`.

- [ ] **Step 1: Write the failing tests** (one per studio, same shape)
  - `it('Add to Chat on a variation tags that look')`. Open a character with a `School uniform` variation, then click `add-to-chat` inside that `variation-card`. `draftRefs` gets `label: 'Mira · School uniform'` and that `lookId`. Use the fixture's real names in the assertion.
  - `it('Add to Chat in the detail view tags the whole character')`: `lookId: null`, `label: 'Mira'`.
  - Mirror both for items (usage) and locations (state).

- [ ] **Step 2: Run and see them fail**

Run: `npx vitest run src/renderer/src/components/characters src/renderer/src/components/items src/renderer/src/components/locations`
Expected: FAIL

- [ ] **Step 3: Implement in all six files**

- [ ] **Step 4: Run the tests above**

Expected: PASS

- [ ] **Step 5: Commit** (`feat: Add to Chat on looks and roster entries`)

---

### Task 7: Whole-suite check and the spec's calls

**Files:**
- Modify: `docs/superpowers/specs/2026-11-30-add-to-chat-design.md`: record the block format from Task 2 and the 20-tag cap.

- [ ] **Step 1: Run `npm run check`**

Expected: all green (typecheck, dead code, unit and structure tests)

- [ ] **Step 2: Run `npm run build`, then `npx playwright test tests/e2e/full-flow.spec.ts`**

Expected: PASS (nothing in the existing flow changes). Point `TEMP` at E: first; see the e2e temp leak note.

- [ ] **Step 3: Update the spec lines, then commit** (`docs: the Add to Chat spec matches what was built`)
