# Acting, Camera and Dialogue Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Panels with stronger acting and camera variety and less of the glossy AI look, and dialogue that stages explanations over several panels and writes reflective lines well.

**Architecture:** Two prompt-builder changes in `src/main/domain/prompts.ts` (an identity-only note after `[CHARACTERS]`, a rendering line in `[STYLE]`), mirrored verbatim in `resources/agent-docs/reference/prompt-templates.md`. The rest is agent guidance in `resources/agent-docs/`.

**Tech Stack:** TypeScript, Vitest, Markdown agent docs.

**Spec:** `docs/superpowers/specs/2026-11-29-acting-and-dialogue-design.md`

## Global Constraints

- No new panel field, no UI change, no change to built-in style presets or stored project styles.
- The rendering line goes in panel prompts only: not sheet prompts, not `editPanelPrompt`.
- Its wording must not contradict any preset in `style-presets.ts` (no "ink", no "flat shading", no "no airbrush").
- Prompt wording in `prompts.ts` and `prompt-templates.md` must match verbatim (`workflow-docs.lint.test.ts`).
- No new doc file (`tests/e2e/docs.spec.ts` counts them). Keep every required section heading in `workflow-docs.lint.test.ts`.

## Review Focus

- A panel with an empty cast, or whose cast has no ready sheet: no identity note (nothing to copy from).
- A panel whose only sheets are packed: the identity note still follows the pack note.
- A panel with its own style (`style_override`): the rendering line still follows it.
- Tall and borderless panels: the shape note still ends the `[STYLE]` line, after the rendering line.
- Example JSON in docs: every example call must still parse and validate (lint test runs them).

---

### Task 1: Identity-only note and rendering line in panel prompts

**Files:**
- Modify: `src/main/domain/prompts.ts`
- Modify: `resources/agent-docs/reference/prompt-templates.md`
- Test: `src/main/domain/prompts.test.ts`, `src/main/domain/panel-service.test.ts`

**Interfaces:**
- Produces: `export const CAST_IDENTITY_NOTE: string` and `export const RENDER_NOTE: string` in `prompts.ts`.

- [ ] **Step 1: Write failing tests** in `prompts.test.ts`:
  - `[STYLE]` line equals `[STYLE] STYLE. Vertical-scroll webtoon panel, 2:3 aspect ratio, medium shot. No text, no speech bubbles, no captions, no watermark. ${RENDER_NOTE}` (update the existing pinned strings), and a tall panel's line ends with `${RENDER_NOTE} ${TALL_NOTE text}`.
  - With one ready cast sheet, the line is `[CHARACTERS] ${CAST_IDENTITY_NOTE}`.
  - With no ready sheet (or empty cast) the line is exactly `[CHARACTERS]`.
  - With a pack, the line is `[CHARACTERS] ${packNote} ${CAST_IDENTITY_NOTE}`.
  - `editPanelPrompt` does not contain `RENDER_NOTE`.
- [ ] **Step 2: Run** `npx vitest run src/main/domain/prompts.test.ts` — expect failures.
- [ ] **Step 3: Implement.** Exact copy:
  - `CAST_IDENTITY_NOTE = 'The character reference images show only what each person looks like (face, hair, outfit, colours): never copy their standing pose, their front view, their framing or their neutral expression.'`
  - `RENDER_NOTE = 'Draw it like a hand-made comic panel: lines of varied weight, believable anatomy, natural asymmetric poses with weight and gesture. Avoid the over-polished AI look: waxy plastic skin, the same glossy shine on every surface, glowing bokeh blobs, stiff symmetrical poses facing the camera.'`
  - `[STYLE]` = `... no watermark. ${RENDER_NOTE}${shapeNote(panel)}`. `[CHARACTERS]` joins the pack note and, when any cast sheet or pack was referenced before the location claims a slot, the identity note.
- [ ] **Step 4:** Update `prompt-templates.md` Panel Prompt templates and worked examples, and add one bullet under "How the template bends" for the identity note. Fix pinned strings in `panel-service.test.ts` (`'\n[CHARACTERS]\n'` cases that do send a sheet).
- [ ] **Step 5: Run** `npx vitest run src/main/domain src/main/agent/workflow-docs.lint.test.ts` — PASS.
- [ ] **Step 6: Commit** `feat(prompts): cast sheets give identity only, and a line against the AI look`.

### Task 2: Acting and camera guidance

**Files:** `resources/agent-docs/reference/webtoon-style-guide.md`, `resources/agent-docs/workflows/panel-generation.md`, `resources/agent-docs/workflows/story-direction.md`

- [ ] **Step 1:** Style guide: new `## Acting` part (specific face over label, body language and weight, one clear feeling, vary intensity, contrast between two characters) and a `### Camera Height and Angle` part under Shot Vocabulary (distance, height, angle; change at least one per panel; foreground framing; tilts sparingly).
- [ ] **Step 2:** Panel generation: `expression` and `action` bullets point to Acting with strong examples; pipeline step 5/6 names height and angle. Rewrite every example cast entry in both workflow docs with a specific expression and body language.
- [ ] **Step 3: Run** `npx vitest run src/main/agent/workflow-docs.lint.test.ts` — PASS.
- [ ] **Step 4: Commit** `docs(agent): acting and camera angles`.

### Task 3: Dialogue: explanations and reflective lines

**Files:** `resources/agent-docs/reference/webtoon-style-guide.md`, `resources/agent-docs/workflows/panel-generation.md`, `resources/agent-docs/workflows/character-creation.md`, `resources/agent-docs/workflows/story-direction.md`

- [ ] **Step 1:** Style guide: `### Writing Lines` (from reverted f5fc149), `### Explaining Something` (3 to 5 panels, one bubble each, speaker / listener reaction / a picture of what is explained, end on a reaction or silence), `### Reflective and Philosophical Lines` (one idea per bubble, concrete image, character's own history, sideways answer, no moral, no stock lines, silent panel after; a flat-vs-written table).
- [ ] **Step 2:** Panel generation: a "read the lines back" pipeline step, and Dialogue and SFX points to the new parts. Character creation: concrete `speechStyle`. Story direction: an explanation or reflective beat is planned as several beats.
- [ ] **Step 3: Run** `npm run check` — PASS.
- [ ] **Step 4: Commit** `docs(agent): staged explanations and reflective dialogue`.
