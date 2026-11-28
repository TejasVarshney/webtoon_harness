# Acting, camera and dialogue: design

Date: 2026-11-29. Size: a small change (agent docs plus one prompt builder).

## Why

The user finds the panels too "AI-looking" and the dialogue flat. They want more expressions, more poses and more
camera angles. When a character explains something, the explanation should be spread over several panels. When a
scene turns philosophical, the lines should be well written.

## What causes it today

- The agent copies its examples. They use one-word expressions ("nervous", "surprised") and quiet poses
  ("stands at the curb, holding her bag strap"), so most panels show someone standing and mildly worried.
- Every cast sheet is full body, front view, neutral face, standing straight. The panel prompt never tells the image
  model to take only the person's looks from it, so the model copies the stance and the blank face too (the pack note
  already says this; a single sheet does not).
- Camera guidance is 8 shot types and "avoid the same shot three in a row". Nothing asks for a camera height, a
  tilt, a view from behind or a foreground frame.
- Dialogue guidance is a list of limits (2 bubbles, 25 words). It says nothing about staging an explanation or
  writing a reflective scene.
- Nothing in the panel prompt pushes against the glossy, over-rendered look.

## Goals

- Panels with specific, readable acting: faces and body language that say one feeling, not a label.
- Camera variety across a scene: distance, height and angle change on purpose.
- Explanations staged over 3 to 5 panels instead of one talking head.
- Reflective and philosophical lines that are short, concrete and in the character's voice, with subtext.
- Less of the glossy AI look in every style.

## Non-goals

- No new panel field (no structured camera field; that was approach C and was reverted on 2026-11-23).
- No storyboard step, no new UI.
- No change to the built-in style presets or to existing projects' style text.

## Anti-goals

- Melodrama: every face screaming, every panel tilted. Variety is the point, not maximum intensity.
- Speeches: a philosophical scene that reads as an essay in bubbles.
- A rendering line that fights a style the user chose (watercolor, ink noir, soft romance).

## Approaches considered

- A. Agent guidance only. Cheapest, but the image model would still copy the neutral sheets.
- **B. Guidance plus image prompt changes. Picked by the user.**
- C. B plus a camera field on each panel. More code and UI for a modest gain in the earlier test; reverted before.

## The design

### Image prompts (`src/main/domain/prompts.ts`, mirrored in `reference/prompt-templates.md`)

1. **Identity-only note.** Whenever a cast sheet is sent, `[CHARACTERS]` adds: the reference images show only what
   each person looks like (face, hair, outfit, colours); never copy their standing pose, front view, framing or
   neutral expression. Reuses the reverted commit 7c09633 as a starting point.
2. **Rendering line** in `[STYLE]` of panel prompts only (not sheets, not edits): a style-neutral line against the
   AI look: hand-drawn feel and varied line weight; no plastic or waxy skin, no glossy shine on everything, no
   glowing bokeh, no perfectly symmetrical stock poses. Wording must not contradict any built-in preset (soft
   romance asks for airbrushed shading and glowing highlights), so it targets "over-polished" rather than a technique.
3. Tests in `prompts.test.ts` and `panel-service.test.ts` pin the new wording.

### Agent guidance (`resources/agent-docs/`)

1. **Acting** (style guide, new part): expressions as a specific face, not a label ("jaw clenched, eyes wet, trying
   not to cry", not "sad"); an `action` with body language and weight (leaning, turning away, hands doing something);
   the cast `expression` and `action` fields carry it. Rewrite the examples in `panel-generation.md` and
   `story-direction.md` so the agent copies strong ones.
2. **Camera** (style guide, Shots part): each panel's description opens with distance, height (eye level, low,
   high) and angle (front, three-quarter, profile, from behind, tilted); change at least one of them from panel to
   panel; use foreground framing (over a shoulder, through a doorway) and tilts for tension, sparingly.
3. **Explanations** (style guide, Dialogue part): a long explanation becomes 3 to 5 panels, one bubble each: the
   speaker, the listener's reaction, and a picture of what is being explained (a flashback, an insert, a diagram-like
   image with no text); end on the listener's reaction or a silent beat.
4. **Reflective and philosophical lines** (style guide, Writing Lines part, reusing commit f5fc149 as a start):
   one idea per bubble; a concrete image instead of an abstraction; the character's own voice and history; the other
   character answers sideways, not with agreement; no stated moral and no stock lines ("maybe the real...", "in the
   end, we are all..."); a silent panel after the key line. Read every line back before drawing.
5. Keep `docs.spec.ts` and `workflow-docs.lint.test.ts` green.

## Checking it

- `npm run check`.
- A before/after live run on the same seed and beats is the real test of the look, but it uses real models and the
  user's account, so it runs only if the user says so.

## Left to the builder

- Exact wording of the rendering line and the new guide parts, within the rules above.
- Which examples to rewrite, as long as every example cast entry has a specific expression and body language.
