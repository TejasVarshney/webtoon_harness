# Webtoon Style Guide

This is a reference for the visual choices of a panel: format, aspect, shot, pacing, dialogue and color. Use it with `workflows/panel-generation` whenever you pick a `shot` or an `aspect`, or write dialogue.

## Format

- A webtoon is one long vertical strip, read on a phone by scrolling down. One panel at a time fills most of the screen.
- Panels run top to bottom in episode order. By default each panel is a full-width row; a panel can sit beside the previous one (2 or 3 to a row), and its frame and the gap after it can change. See Panel Layout.
- Every image is drawn **without text** (R6). The app draws the dialogue over the image as HTML: speech and thought bubbles on the left, narration as a full-width caption box, sound effects as large centered lettering.
- The bubbles stack from the **top** of the panel downward. When a panel has dialogue, keep faces and the key action out of the top quarter of the frame: put sky, ceiling, wall or empty background there. Say it in the description when it matters: "Mina in the lower half of the frame, the night sky above her".
- The project's `style` (from `<project_state>`) is added to every prompt. Never add style words of your own (anime, realistic, watercolor) to a description.

## Panel Aspects

`aspect` is the panel's width:height. Leave it out to use the project default (usually 2:3).

A webtoon is one column read on a phone: the width is fixed and the height is free. Tall panels are what the format does best, so most panels are upright and many are tall. A wide panel is a thin strip in that column, and a square one reads as a slide.

| Aspect | Shape | Use it for | Avoid it for |
|---|---|---|---|
| `2:3` | Upright | The standard panel. Most beats: one or two characters doing something. | Wide groups, landscapes. |
| `9:16` | Tall | Anything with height or weight: an establishing shot (sky above, the place below, people small), an entrance, a reveal at the bottom, a lunge or a fall, a figure under a huge sky or a giant, a power, a close-up that holds a feeling, a slow pause. | A quick back-and-forth (use `2:3` beside each other). |
| `1:2`, `1:3` | Very tall | Descents, falls, tall structures, a giant over a small figure, reveals from above or below. The image is drawn at 9:16 and its top and bottom fade out, so keep them plain. | Anything that needs a frame or a face-to-face scene. |
| `3:4` | Slightly upright | Two people talking face to face; a small group in a room. | Tall reveals. |
| `1:1` | Square | An insert (a hand, an object) or a reaction, usually beside another panel. | Establishing a place; action. |
| `4:3` | Wide | Rare: a group that must be seen side by side, a room's layout when an overhead won't do. | Single faces; establishing shots (draw them tall). |
| `16:9` | Very wide | Rarest: a panorama that only works wide, such as a horizon or a battle line. | Close-ups; most establishing shots. |

Rules of thumb:

- **About one panel in three is tall** (`9:16`, `1:2` or `1:3`), and most of the rest are `2:3`. Count the shapes in your shot list.
- **At most one or two wide panels** (`4:3`, `16:9`) per scene.
- **Establishing shots are tall by default:** sky or ceiling above, the place in the middle, the characters small near the bottom.
- **Action is tall:** a lunge from top to bottom, a fall, a blow that crosses the panel (`frame: slanted`). A run of square panels reads as a slideshow.
- **Speed comes from short lines, close shots and panels side by side** (`beside`), not from square or wide shapes.

## Panel Layout

Three optional fields on `create_panel` and `update_panel` (`frame`, `beside`, `gapAfter`) steer how a panel flows in the strip until the user places it. Leave them out for the defaults: a full-width, bordered panel with a normal gap. Changing them never needs a redraw. `beside` and `gapAfter` only affect panels the user has not placed: once the user moves any panel in an episode, every panel in it is placed, and these two no longer change anything there.

- **Quick exchanges:** shot, reverse shot and reaction go **beside each other by default** (`beside: true`), 2 to 3 to a row, as close-ups or medium shots at `2:3` or `9:16`. A row is one exchange, and a new speaker topic starts a new row.
- **Clashes and wide establishing shots:** `frame: borderless`.
- **Action runs (blows, dodges, chases):** `frame: slanted`.
- **Descents, falls, tall structures, reveals from above or below:** aspect `1:2` or `1:3`. These panels fade instead of a frame, so `frame` is ignored on them.
- **Time passing, scene changes:** `gapAfter: long` on the last panel before the change.
- **Rapid fire within one moment:** `gapAfter: tight`.

A row takes its gap from its last panel. The first panel of the strip always starts a row, and a fourth `beside` panel starts a new one.

## Shot Vocabulary

`shot` is how far the camera is and where it looks from. The value is used as written in the prompt ("close-up shot").

| Shot | What it shows | Use it when | Example description start |
|---|---|---|---|
| `establishing` | A whole place, people tiny or absent. | A new scene, place or time. The first panel of an episode or scene. | "A small hillside town at dawn..." |
| `wide` | Full bodies and their surroundings. | Where everyone is; a full action (running, falling, fighting). | "Mina runs across the empty platform..." |
| `medium` | Characters from the waist up. | Conversations; most acting. The default when unsure. | "Mina and Jin sit side by side on the bus..." |
| `close-up` | One face, head and shoulders. | A feeling; a reaction; an important line. | "Mina's face, lit by the moon..." |
| `extreme-close-up` | Eyes, a mouth, a hand, a small object. | Tension; a clue; the moment before a reveal. | "Mina's eyes widen..." |
| `over-the-shoulder` | One character seen past another's shoulder. | Confrontations; showing what one character sees of another. | "Over Jin's shoulder: Mina stands in the aisle..." |
| `birds-eye` | From high above, looking down. | Smallness, loneliness, a map of the place, a fall seen from above. | "From high above, the lone bus on a dark road..." |
| `worms-eye` | From low, looking up. | Power, threat, awe: a towering figure, a huge moon, a building. | "From the ground, Grandma towers in the doorway..." |

Good sequences:

- **Scene opening:** `establishing` → `wide` → `medium`.
- **Conversation:** `medium` (both) → `over-the-shoulder` (A seen past B) → `over-the-shoulder` (B seen past A) → `close-up` (the key line).
- **Reveal:** `close-up` (a reaction) → `extreme-close-up` (eyes) → `wide` or a tall `9:16` panel (what they see).
- **Action:** a tall slanted panel (the move) → `close-up` (the impact or the face) → a tall `wide` (the result).

Avoid the same shot three panels in a row; vary the distance to keep the strip alive.

### Camera Height and Angle

`shot` gives only the distance. A strip where every panel is a frontal, eye-level view of people facing the reader looks like stock art. Write the camera's height and angle in the panel's `camera` field, as where the camera physically is and what that makes visible (`reference/camera-recipes` has a recipe for each); the app puts it first in the image prompt. A label ("low angle") comes out at eye level; a position and its consequences ("on the floor at her boots, pointing up: boots huge, face small at the top") lands. The choices:

- **Height:** eye level (neutral), low (looking up: power, defiance, a towering threat), high (looking down: smallness, defeat, being watched).
- **Angle:** front, three-quarter, profile, from behind (the reader shares what the character faces), over a shoulder.
- **Tilt:** a tilted horizon for unease, panic or a fight. At most one panel in four.
- **Foreground frame:** something close to the camera that frames the subject: a door frame, a shoulder, a hand, rain on a window, a seat back. It gives depth and makes the reader feel placed.

Rules:

- **Change at least one of distance, height and angle from one panel to the next.** Two panels in a row from the same distance, height and angle read as a copy.
- **Each character in profile or three-quarter more often than front on.** People in a conversation face each other, not the reader.
- **Let the camera mean something.** Low on the one with power in the scene, high on the one losing it; swap them when the power swaps.
- **Hands, feet and objects are shots too.** A hand tightening on a strap, a cup left untouched: an `extreme-close-up` insert says a feeling without a face.

`"camera": "The camera is low on the stairs just behind Jin's shoulder, looking up at Mina above him: his shoulder dark in the near foreground, Mina in three-quarter view, the stairwell ceiling behind her."` is a camera; "Mina and Jin on the stairs." is not.

## Acting

Faces and bodies carry the story; the words only add to them. A label ("sad", "angry", "surprised") gets the image model's stock face, the same in every panel. Write what the face and the body do:

- **`expression` is a face, not a label.** Name what the eyes, brows and mouth do, and what the character is trying to hide: "jaw clenched, eyes wet, refusing to blink", "a smile that stops before the eyes", "brows up, mouth half open, frozen mid-word". Two to eight words.
- **`action` is body language with weight.** Where the weight sits and what the hands do: "leans back against the railing, arms folded tight", "half-turned toward the door, one hand still on the table", "slumped forward, elbows on knees, hands hanging". Never "stands" alone: standing how?
- **One clear feeling per character per panel.** Mixed feelings belong to the next panel.
- **Contrast.** Two characters in one frame rarely feel the same: one leans in while the other leans away; one is loud, the other still.
- **Vary the intensity.** Small, held-back faces most of the time, so the big one lands. A scene at full intensity in every panel reads as melodrama.
- **Bodies away from the camera.** Characters look at each other, at something off-panel, at the ground. A character looking straight at the reader is a choice for a big moment, not the default.

| Label | Acting |
|---|---|
| `"expression": "sad"` | `"expression": "eyes down, lips pressed thin, holding it in"` |
| `"action": "stands"`, `"expression": "angry"` | `"action": "steps in close, finger jabbing at his chest"`, `"expression": "teeth bared, eyes narrowed"` |
| `"expression": "surprised"` | `"expression": "eyes wide, breath caught, a step back"` |
| `"action": "listens"` | `"action": "stops stirring her tea, spoon still in the cup"` |

## Pacing and Gutters

The space between panels (the gutter) is set per panel with `gapAfter` (see Panel Layout). Control pacing with that and with what each panel shows:

- **One beat per panel** (R5). The reader gets one new thing per scroll.
- **To slow down:** a silent panel (`"dialogue": []`), a tall `9:16` or `1:2` panel, a tall establishing panel, or a close-up of a face holding a feeling.
- **To speed up:** panels side by side (`beside`), short lines, close and medium shots, sound effects.
- **To show time passing:** `gapAfter: long` before the change, an establishing shot of the place at a new time of day, or a narration line ("Three days later.").
- **For a reveal:** build up in one panel (a reaction, a hand on a door handle), then put the reveal alone in the next panel, often tall.
- **For a cliffhanger:** end the episode on a face, a figure, or a line that raises a question. Do not explain it in the same panel.
- **Rhythm:** after 2 or 3 talking panels, add one panel without words (a reaction, the place, an object).

## Dialogue Conventions

Dialogue is data in the panel's `dialogue` list, drawn over the image by the app. It never goes into the description or the image (R6).

- **At most 2 bubbles** (`speech` or `thought`) per panel.
- **At most 25 words per bubble.** Shorter is better: 5 to 12 words reads best on a phone.
- **Reading order** is list order. The first line is drawn at the top.
- **One speaker per bubble.** A long speech becomes several panels: one bubble each, with the speaker's face or reactions.
- **`speech`** is said aloud; **`thought`** is inner voice (drawn as a cloud); both need the character's id as `speakerId`.
- **`narration`** is a caption box: time and place ("Midnight."), the narrator's voice, or a character's inner monologue in past tense. `speakerId` is null.
- **`sfx`** is sound lettering: 1 or 2 words, lower case or onomatopoeia ("thud", "ding", "hsss", "krrk"). `speakerId` is null. Use at most one per panel.
- **Voice:** write each character in their `speechStyle`. Two characters should not sound the same.
- **Punctuation:** "..." for trailing off, "—" for being cut off, "?!" for shocked questions. No ALL CAPS sentences except a one-word shout.
- **Silence is allowed.** A panel with no words is often the strongest one.

### Writing Lines

Lines that state what a character feels, or explain what the picture already shows, read as written by a machine. Write what a person would say out loud, under pressure, to this other person:

- **Subtext over statement.** People rarely say what they mean. A scared character jokes, changes the subject or snaps; a hurt one goes quiet or polite. The face and body carry the feeling; the line carries something else.
- **Answer the line under the line.** The reply answers what the other person meant, not only what they said.
- **Start late, stop early.** Cut the first sentence (the warm-up) and the last one (the explanation).
- **Spoken, not written.** Contractions, fragments, interruptions ("—"), trailing off ("..."). Nobody says "I am feeling very nervous about this situation."
- **Never say what the picture shows.** "He's blocking the way!" over a panel of him blocking the way wastes the bubble.
- **A line only this character could say.** Read it as the other character: if it fits them just as well, rewrite it in the speaker's `speechStyle`.

| Flat | Written | Why |
|---|---|---|
| Mina: "I am scared of this bus. Something is wrong with it." | Mina: "Since when does the 44 skip stops?" | The fear is on her face; the line is a question she can ask out loud. |
| Grandma: "I am worried about you because you came home so late." | Grandma: "Your soup's cold." | She says it with a look; the reader hears the worry. |
| Jin: "I understand how you feel. I am lonely too." | Jin: "I ride this bus to the end of the line. Every night." | He shows it with a fact about himself instead of naming it. |

### Explaining Something

When a character explains something (a rule of the world, a plan, a memory, how a thing works), one panel with a full bubble is a lecture: a talking head and a wall of words. Stage it over **3 to 5 panels**, one short bubble each:

1. **The speaker** starts, close enough to read their face: why does this matter to them?
2. **The thing itself**, drawn: a flashback, an insert of the object, the place as it was, the plan happening. The speaker's line continues over it as a caption or an off-panel voice. This is the panel that does the explaining.
3. **The listener's reaction**: doubt, fear, recognition. The explanation lands on them, and the reader feels it through them.
4. More of 2 and 3 as needed, one idea per panel, each one picture of the idea.
5. **End on the listener**, a silent panel or one short reply. Never end on the speaker finishing their sentence.

Rules:

- **One idea per bubble, under 15 words.** Split a long sentence at its natural pause; the next panel finishes it ("The moon only talks..." / "...to people who are about to lose something.").
- **Show, then say less.** When the drawn panel shows it, the line can drop it.
- **Draw the thing, never a diagram.** The picture of what is explained is the thing itself (the place, the object, the event), never a chart, a labeled map or arrows with words: images hold no text (R6).
- **Keep the camera moving.** Speaker, thing, listener, thing: never two panels of the same face from the same angle.
- **Let the listener interrupt** once. A question or a disbelieving word keeps it a conversation.
- Plan an explanation as several beats, not one (see `workflows/story-direction`, Beats and Outline).

### Reflective and Philosophical Lines

A scene where a character reflects on life, loss, fate or what something means is where flat writing shows most. A generic truth ("Life is full of choices") sounds like a poster; the reader skims it. Write it like this:

- **Concrete before abstract.** Say it through a thing from the story: an object, a place, a habit. "Grandpa fixed this clock every Sunday. It still runs five minutes late." says more about loss than "Time keeps moving even when people are gone."
- **From this person's life.** The thought comes out of what this character has lived, in their own words and `speechStyle`. Grandma speaks in plain kitchen words, not in philosophy.
- **One idea, half said.** Leave the last step for the reader. The strongest line stops before the moral.
- **The other answers sideways.** Not "You're right" or a counter-speech, but a small act or an unexpected question that shows the thought landed.
- **Earn it.** It comes after something happened, never as the opening. One reflective exchange per scene.
- **Pause around it.** A silent panel after the key line (a face, the sky, the object), and a slower aspect or `gapAfter` before it.
- **No stock lines.** Never "Maybe the real treasure was...", "In the end, we're all...", "Everything happens for a reason", "That's what makes us human", or a line that could close any story.

| Flat | Written |
|---|---|
| Grandma: "Everyone has to say goodbye someday. That is just how life works." | Grandma: "I still set out two cups. Forty years. My hands don't know he's gone." |
| Mina: "Maybe being different is what makes you special." | Mina: "The moon's been talking for a thousand years." / Mina: "I'm the first one who answered." |
| Jin: "Loneliness is the price we pay for freedom." | Jin: "Last bus is the only one where nobody asks where you're going." |

## Color and Lighting Continuity

The style preset fixes the drawing style; you keep color and light consistent through the fields:

- **Scene light:** decide the light once per scene (time of day, weather, the main light source and its color) and keep it in the `setting` of every panel of the scene: "Inside the night bus, midnight, cold blue ceiling light".
- **Continuity notes:** repeat the light in `continuityNotes` when it matters: "Same cold blue night light as the previous panel."
- **Changes on purpose:** when the light changes (headlights, a door opening, dawn), say what changes and from where: "warm headlights now light her face from the left".
- **Character colors come from the lock.** The lock's palette and the variation's delta give each character their colors. Never restate them in a description (R2). If an image gets a character's colors wrong, fix it with an edit ("matching her reference image") or a redraw, not by describing them.
- **Mood color:** a scene's palette can carry mood: cold blues for loneliness or night, warm oranges for safety or nostalgia, desaturated grays for flashbacks, a single strong red for danger. Name it in the description or setting once and keep it for the whole scene.
- **Flashbacks:** mark them clearly: an `age` variation for younger characters, a narration line ("Ten years ago."), and a setting note such as "faded, warm sepia light".

## Genre Notes

Use the bible's Tone section to decide the genre; these notes give typical choices.

- **Romance:** many `medium` and `close-up` shots; eyes and hands in `extreme-close-up`; soft warm light; silent beats after confessions; tall panels for the big moment.
- **Action:** tall slanted panels for moves, close-ups for impacts, `worms-eye` for a powerful opponent; motion and debris described in the description; short lines; sound effects.
- **Horror and thriller:** dark settings with one light source; `extreme-close-up` on eyes and details; slow build-ups of silent panels; the scare alone in a tall panel; cold or sickly colors. The pictures are half of it: the threat is felt before it is seen (signs, sounds, parts, someone's fear), the reader knows something the characters don't, and every scroll ends on a question (`reference/suspense-and-character`).
- **Comedy:** quick panels side by side; exaggerated expressions in the cast `expression` field; a silent "reaction" panel after the punchline; bright even light.
- **Slice of life:** `establishing` shots of everyday places; `medium` shots of small actions; warm natural light; quiet panels.
- **Fantasy:** tall `establishing` panels (`9:16`, `1:2`) to show the world; `worms-eye` for magic and monsters; the rules of magic kept as in the bible's World section; transformations as `form` variations.
- **Mystery:** clues shown in `extreme-close-up` inserts; the same object shown again later; narration for the detective's thoughts; cliffhangers on a discovered clue. Plant every clue in Open Threads and pay it off; answer one question only by opening the next (`reference/suspense-and-character`).
