# Scene Direction

## Purpose

This doc is how you direct a scene before you draw it: decide what the scene must do to the reader, then plan every panel's camera, staging, acting and words as a shot list, then draw it and check that each camera landed. A strip drawn panel by panel without a plan comes out as a row of eye-level medium shots of people facing the reader. A planned strip reads like a webtoon.

Read it before you:

- draw 3 or more panels of one scene (a new scene, a Continue, an episode),
- draw a fight, a power, a summoning, a reveal, or a long conversation,
- answer a request for "better camera angles", "more dynamic", "more cinematic", "like a manhwa".

It works with `workflows/story-direction` (what happens), `workflows/panel-generation` (how one panel is made), `reference/camera-recipes` (how to write a camera the image model follows), `reference/power-and-mindset` (powers, fights and how characters carry themselves) and `reference/suspense-and-character` (what the reader waits for, fears and cares about).

## The Scene Card

Before any panel, answer seven questions in a few words each. Keep the answers in your reply to the user when you plan an episode, so they can steer:

1. **What must the reader feel at the end?** One word or phrase: dread, awe, relief, a laugh, "he's terrifying".
2. **Whose scene is it?** The point-of-view character. The camera stays near them; the reader learns what they learn.
3. **Who has the power at the start, and at the end?** The camera follows power (low on whoever has it, high on whoever loses it). A scene where nothing changes hands is a scene to cut.
4. **The turn.** The one panel the scene builds to: the reveal, the decision, the hit. It gets the biggest panel.
5. **Mindset.** For each character: in control, testing, outmatched, haunted or resolved (`reference/power-and-mindset`).
6. **Look.** The scene's light and palette, and the signature of any power in it (colour, shape, sound).
7. **What is the reader waiting for, and what do they know that the characters don't?** The scene's question, and the secret or the threat the reader has seen and the characters haven't (`reference/suspense-and-character`). Hold the answer back until the turn.

## The Panel Budget

A shot list that is too short reads as a summary, not a scene: a monster sees the hero, and in the next panel it lies dead, and the reader feels a page is missing. One sentence of the user's story is usually a sequence of panels. Before the shot list, split the request into its moments and give each one its panels:

| Moment | Panels | What they show |
|---|---|---|
| The opening of a story or chapter | 15 to 25 | the world before anything happens (2 or 3 wide and establishing panels), the cast one by one, the event, its cost. Don't rush it: the reader has to arrive before things break. |
| Arriving somewhere | 2 or 3 | the place, the character entering, what they see |
| Introducing a character | 2 or 3 | them making a choice that shows who they are (wide or medium), a close-up with the name card, a detail or someone's reaction |
| Making the reader care, before danger | 2 to 4 | a lead doing something that shows what they want or fear, a bond in a quiet moment (a joke, a habit, a kindness), what could be lost |
| A threat appears | 3 to 5 | the threat ladder before it is seen whole (`reference/suspense-and-character`, Dread Before the Reveal): a sign, a sound or a part of it, someone's fear, then the threat close; or the threat's point of view on a hero who doesn't know yet |
| A hard choice | 3 to 5 | the choice put to them, the pull each way, the cost of waiting, the decision (by the one who chooses), a silent panel |
| A fight | 8 to 15 | positions, the first attack, the answer (dodge, block, counter), the power's tell, the hit, the result, the reaction. Each exchange is three panels: the move, the impact, the result. |
| A power or a summoning | 6 to 12 | the reveal ladder in `reference/power-and-mindset` |
| A conversation | 1 per line, plus a reaction or insert every 2 or 3 | shot / reverse-shot pairs |
| An explanation or a flashback | 3 to 5 per idea | `reference/webtoon-style-guide`, Explaining Something |
| A death, a loss or a big decision | 3 to 5 | the moment, a silent close-up, a reaction, an empty or quiet panel |
| A time skip | 2 or 3 | a black or empty hinge panel, the new place at the new time |

Add the moments up: that is the scene's length. A chapter that opens a story often runs 100 panels or more. A list longer than the 8 planned beats `workflows/story-direction` allows ahead is fine: write the whole list in your reply, and add it as beats about 8 at a time as you draw.

- **When the user gives a panel count** ("draw 4 panels", "at most 9"), keep to it, and tell them which moments you had to compress.
- **Never cut from a cause to its result.** When something changes between two panels (alive to dead, standing to fallen, here to there, whole to broken), a panel between them shows what did it: the blow, the fall, the walk.
- **Show the fight.** A threat that meets the hero gets the attack and the answer on screen, even when the hero wins with ease: a one-sided fight is short, but the reader still sees the monster lunge, the hit land and the monster thrown. Skip the fight (the off-panel win in `reference/power-and-mindset`) only when the user asks for it.

## The Shot List

Turn the scene into panels, one line each, before drawing. Every line has:

- **Purpose:** establish, approach, threat, tell, anticipation, reveal, reaction, insert, impact, aftermath, breather, hook. A panel with no purpose is cut.
- **Camera:** distance (the `shot`), height (eye level, low, worm's-eye, high, overhead), angle (front, three-quarter, profile, from behind, over a shoulder) and anything special (tilt, foreshortening, foreground frame). Write it as a recipe from `reference/camera-recipes`.
- **Staging:** who is where in the frame and how big; where they look.
- **Acting:** each character's body and face (see `reference/webtoon-style-guide`, Acting).
- **Layout:** aspect, frame, beside, gapAfter.
- **Words:** the lines, or silent.

Write the list as the episode's beats: one beat per panel, the camera in brackets at the end, so the user sees the plan in the outline:

```
add_beats {"episodeId": "epi_5d0c3b9a12", "beats": ["Two horned beasts watch a lone traveller come up the forest path. [over the beasts' shoulders, traveller small and lit]", "The traveller doesn't slow down. [worm's-eye from the path, boots huge, bored face small at the top]", "One beast's jaws open over the camera. [extreme close-up, teeth filling the frame]"]}
```

### Grammar checks

Read the list top to bottom and fix it until all of these hold:

- **The list is as long as its budget.** A list shorter than The Panel Budget gives its moments skips something: find the moment and give it its panels.
- **Cause before effect.** No change of state between two panels without the panel that causes it.
- **The threat is felt before it is seen.** At least 3 panels of signs, sounds, parts and fear come before its first full view. After the reveal, the fight is on screen: withholding is for the reveal, not the fight.
- **No loss before the reader knows why it matters.** Whoever dies, leaves or is taken had a moment earlier that showed why they matter to someone.
- **No two neighbours share distance, height and angle.** Change at least one every panel; change two at a scene's turn.
- **At least one in three panels is not at eye level.** Low, high, overhead, tilted or from behind. Eye level is the rest, not the default.
- **Every scene opens with where we are** (an establishing, a wide, or an overhead that maps the room) and **re-establishes** after 6 to 8 close panels.
- **The turn is the biggest panel**: tall (`9:16`, `1:2`) or borderless, alone in its row, after a build-up panel.
- **Every big moment gets a reaction panel** right after it: a face, a body, a witness.
- **Rhythm:** after 2 or 3 talking panels, a panel without words (an insert, the place, a reaction).
- **Inserts:** at least one hand, object or detail panel per scene. They say what a line would have said.
- **Screen direction:** each character keeps their side of the frame through a conversation or a fight (`workflows/panel-generation`, Screen Direction). Cross it only on purpose, with a shot that shows the move.
- **Front-on is rare.** Characters face each other, the threat, or away. Save the front-on close-up for an oath, a threat to the reader, or the last panel.
- **End on a hook:** a face, a figure or a line that asks a question (`workflows/story-direction`, Episode Structure).

### Scene patterns

Use these as starting shapes; each step is one panel.

| Scene | Panels |
|---|---|
| **Arrival in danger** | establishing (the place, the hero tiny) → sign (the place goes quiet, birds lift, a light flickers) → threat's point of view (over the threat's shoulders, only its silhouette, hero small and far) → hero's calm (worm's-eye or close-up, bored) → threat close (teeth, eyes) → the attack (the threat lunges, tilted, foreshortened) → the answer (the hero steps aside or blocks, low) → tell (glowing eye in silhouette) → the hit (tight, slanted, the effect crossing the frame) → the result (wide: the threat thrown, falling) → reaction (the threat's eyes, or a witness) → aftermath (the hero walks on past it) |
| **Summoning or power reveal** | need → tell (extreme close-up) → anticipation 1-3 (closer each time, a countdown) → interruption (the effect arrives mid-word) → reveal (tall, scale contrast, from behind the summoner) → the being's face (close-up, filling the frame) → witness/cost |
| **Interrogation or explanation** | asker close (why it matters) → the thing explained as a flashback (own palette, narration) → listener's reaction → flashback 2 → listener's push-back → answer close → silent beat → decision |
| **Negotiation at a table** | establishing of the room → overhead of the table (who sits where) → shot / reverse-shot pairs in three-quarter (`beside`) → an insert of hands or an object at each turn → the elder's reaction → the deal line in a close-up → a laugh or a reaction wide |
| **Fight exchange** | wide (positions) → move (tilted, foreshortened) → impact (tight, slanted) → result (wide) → face (who's winning). A fight that matters is 2 to 4 exchanges; the last is often the power's reveal. |
| **Time skip or new scene** | gapAfter long → establishing at the new time (narration: "The next morning.") → wide |

## Drawing the List

Draw the panels in order, one `create_panel` each (`workflows/panel-generation`), and `update_beat` each to `drawn`. Put the camera in the panel's `camera` field, written as a recipe; the description starts with the action, not the camera.

After each panel, **get it reviewed**. A reviewer judges what you can't judge fairly in your own work: whether the camera landed, the acting, the composition, bubbles over faces, drawing faults and whether the panel shows its beat (`reference/panel-review-checklist` is its instruction sheet). Use the first of these that you have:

1. **The result already has a `review`:** the project reviews every panel automatically and has already acted on it. A major camera, beat, drawing, composition or effects issue got one redraw, and a major `bubbles` issue got its bubbles moved off the face. Each issue the app dealt with carries `applied` (`"redraw"` or `"bubbles"`): leave those alone. Read the rest; don't ask for another review.
2. **You have a `panel-reviewer` agent:** ask it to review the panel, giving the panel id.
3. **Otherwise** call `review_panel` with the panel id. If it answers that no model is assigned to the review role, review the panel yourself: `view_panel_image`, then go through `reference/panel-review-checklist` honestly, as if someone else had drawn it.

Act on each **major** issue without `applied` with its `fix`, at most one round of fixes per panel:

- **Camera:** `update_panel` with the fix as the new `camera` and `"regenerate": true`.
- **Acting:** `update_panel` with the cast entry's new `action` or `expression` and `"regenerate": true`. The automatic review never redraws for acting: it's your call whether the panel needs it.
- **Bubbles over a face or the action:** never redraw for this. `update_panel` with the dialogue's `placement` moved off the issue's `region` (both are fractions of the panel), giving every line a placement, in reading order from the top.
- **A drawing fault or a small composition problem** (a hand, a prop): `edit_panel_image` with the fix as the instruction.
- **The beat doesn't read:** rewrite the description (and the camera if needed) and redraw.

After the fix, go on: don't review the same panel again unless the redraw is clearly worse. **Minor** issues are notes for the summary, not redraws. When the review contradicts what you can see, trust your eye and say so in the summary.

Before the summary, count: how many panels asked for a non-eye-level camera, and how many landed; how many reviews found a major issue, and how many of those your fix solved. Say it in one or two lines to the user.

## Examples

### Example 1: planning a short scene

The user asks: "Draw the scene where Hana meets the beasts in the forest. Make it feel like she's way out of their league."

Scene card, in the reply:

```
Feel: she's terrifying. POV: the beasts, then Hana. Power: the beasts think they have it; Hana has it all along.
Turn: the hit: one wave throws both beasts into the pines. Mindset: Hana in control (bored), beasts outmatched without knowing it.
Look: cold blue moonlight, black forest; Hana's power is sea-green.
Waiting for: when the beasts strike. The reader knows what the beasts don't: she is the dangerous one.
```

Shot list as beats:

```
add_beats {"episodeId": "epi_5d0c3b9a12", "beats": ["The forest path at night, a lone figure far down it. [establishing, high above the treetops, figure tiny]", "The forest goes silent; a crow lifts off a pine branch. [insert, high in the branches looking down at the path, the crow's wings filling the top of the frame]", "Two beasts watch Hana walk toward them. [over the beasts' shoulders, their silhouettes framing her, small and lit]", "Hana doesn't slow down, hands in her pockets. [worm's-eye from the path, boots huge, face small and bored]", "The bigger beast's jaws open wide. [extreme close-up, teeth filling the frame, drool]", "The bigger beast lunges at Hana. [low on the path ahead of her, its claws foreshortened toward the camera, frame tilted]", "Hana leans aside, hands still in her pockets; the claws pass her cheek. [close-up, profile, the claws a blur across the frame]", "Hana's eye glows sea-green in the dark. [extreme close-up, half her face in shadow]", "A sea-green wave bursts from the ground and slams into both beasts. [tall, low behind Hana, the wave crossing the frame from bottom left to top right]", "Both beasts are thrown into the pines, trunks cracking. [wide, high above the path, the beasts small against the trees]", "The smaller beast, on its side, stares after her, eyes wide. [close-up from the ground, its eye huge in the foreground, Hana small behind]", "Hana walks on past the fallen beasts. [wide, low, from behind the fallen beasts, Hana small and walking away]"]}
```

The checks: twelve panels (a threat, 3 to 5, and a one-sided fight); the threat is felt (the silence, the watching silhouettes) before its jaws fill a panel; the distance changes every panel, eight of twelve are not at eye level, the turn (the hit) is the biggest, and the beasts are never standing in one panel and down in the next without the blow between.

### Example 2: a camera that missed

Panel 3 asked for a worm's-eye; the image came back at eye level. Redraw it once with the geometry spelled out:

```
update_panel {"panelId": "pnl_4b1e9a0c37", "patch": {"camera": "The camera lies on the path between Hana's boots, pointing up. Her boots are huge at the bottom corners, her legs converge upward, her face is small near the top, seen from under the chin; treetops and the moon behind her head. Strong three-point perspective."}, "regenerate": true}
```
