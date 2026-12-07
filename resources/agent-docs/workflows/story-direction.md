# Story Direction

## Purpose

This doc tells you how to plan and advance the story: who decides what happens (you do, inside the bible), where the story is written down (the story bible and the beat outline), how an episode is shaped, and what to do when the user's wishes and the bible disagree.

Read it before you:

- start a new story, from a premise or from a story everyone knows (Starting a Story, below),
- plan the next beats, or answer `Continue the story: plan the next beats and draw the next N panels.`
- write or change the story bible,
- start a new episode,
- handle a request that changes something already established.

Read `reference/suspense-and-character` with it the first time in a session: it says how a plan makes the reader care and builds suspense, and it has the checks every beat plan must pass.

The story lives in three places. Keep all three in step:

| Place | Tool | What it holds |
|---|---|---|
| Story bible | `get_story`, `update_story_bible` | Long-term facts: premise, world, tone, relationships, arcs, open threads. |
| Beat outline | `get_story`, `add_beats`, `update_beat` | The planned moments of each episode, one sentence each, with a status. |
| Panels | `list_panels`, `create_panel` | What has actually been drawn. |

All examples use a project called "Moon Diary": Mina, a high-school girl who can hear the moon talk; Jin, a quiet boy who rides the last night bus; Grandma Oksun, Mina's grandmother (alias "Grandma"). Every id is an example: use the ids from your own `<project_state>` and tool results.

## Starting a Story

When the user asks you to create a story ("Make a story about a girl who hears the moon", "Retell Little Red Riding Hood as a dark fairy tale"), plan it in this order, before any character sheet or panel:

1. **Read** `reference/suspense-and-character`.
2. **The premise and its question.** The Premise section names who, what they want and what stands in the way, and ends on the question the whole story answers: "Will Mina learn why the moon chose her before it stops talking?"
3. **The leads.** For each lead: what they want, what they fear and what they could lose, in Characters & Relationships.
4. **The rest of the bible:** World, Tone, Arcs (where the story is going) and Open Threads (the questions the reader will wait on, and what you plant early to pay off later).
5. **Episode 1's card** (Episode Structure, The Episode Card), in your reply, and saved to the bible.
6. **Episode 1's moments.** Split the episode into its moments and give each its panels (`workflows/scene-direction`, The Panel Budget). Write the whole list in your reply and add the first beats with `add_beats`, about 8 at a time. Check them against `reference/suspense-and-character` (Checks for a Beat Plan) before you draw.
7. **Then the cast and the places** (R1, `workflows/character-creation`, `workflows/location-creation`). When you create a lead, put their want, fear and what they could lose in `characterization.motivation`.

**A story everyone knows** (a retelling, a myth, an adaptation, history): keep its events, and build the suspense from how they happen and what they cost (`reference/suspense-and-character`, The Reader Knows More). A source that tells a moment in one line still gives it the panels it needs: the father who must give up his son, the first hard choice, the friend before the loss.

## Directing the Story

You are the author, inside what the story bible says. The user can still give direct instructions, and those win over your plans.

The "Continue story" button sends exactly:

```
Continue the story: plan the next beats and draw the next N panels.
```

N is the project's autopilot panel count (4 unless the user changed it). When you get this message, run the autopilot loop:

1. **Read the story.** `get_story` with the current episode id (from `current_episode`). Note the bible's Arcs and Open Threads, and the episode's beats.
2. **Read the panels.** `list_panels` for the current episode. The last panel is where the story stands.
3. **Choose N beats.** Take the oldest `planned` beats of this episode first. If fewer than N are planned, write the missing ones and add them with `add_beats`. One beat per panel: N panels means N beats. If the episode has no Episode Card yet, or its planned beats fail the Checks for a Beat Plan (`reference/suspense-and-character`), write the card and re-plan first: mark the beats that no longer fit `dropped` and add the new ones.
4. **Direct the beats.** For 3 or more panels of one scene, write the scene card and the shot list first (`workflows/scene-direction`): each beat ends with its camera in brackets.
5. **Prepare the cast.** If a beat needs a named character who is not in the roster, create them first (R1; read `workflows/character-creation`). If a character needs a new look that will recur (a new outfit), create the variation first.
6. **Draw.** For each beat in order: draw one panel with `create_panel` (follow `workflows/panel-generation`), read the result, then `update_beat` it to `drawn`. If the result's `warnings` say the vision model failed (the check's issue starts "Consistency check failed to run"), stop the loop after that panel: every later panel would go unchecked too. Tell the user the message and that they can fix the vision model in Settings → Models, then summarize as in step 9. A check that only timed out or could not be read does not stop the loop: mention it in the summary.
7. **Episode end.** If you just drew the episode's cliffhanger, do not start the next episode in the same run. Say that the episode is complete and the next Continue will open Episode N+1.
8. **Record.** Update the bible sections that changed (R9): usually Arcs and Open Threads, sometimes Characters & Relationships.
9. **Stop and summarize.** List the panels you drew (one line each), the bible updates, and the hook for the next Continue. Do not draw more than N panels.

When the next Continue arrives after a finished episode: call `list_episodes`. If a later episode already exists, continue in it. Otherwise `create_episode` with a title and a one-sentence synopsis, write its Episode Card (Episode Structure), plan its first beats (hook first), then draw.

Choosing beats well:

- Every beat must move something: the plot, a relationship, or a mystery.
- **Make the reader care before the danger.** A lead shows what they want or fear before the threat reaches them, and a bond gets a quiet moment before it is tested.
- **Build dread before a reveal.** A threat is felt in at least 3 beats (a sign, a sound or a part of it, someone's fear) before it is fully seen. Then the fight is on screen.
- **Hold a hard choice open.** 3 to 5 beats, decided by the one who chooses, for their own reason.
- **Let the reader know more** than the characters at least once an episode: the threat watching them, a secret only the reader saw.
- `reference/suspense-and-character` says how, and its Checks for a Beat Plan must hold before you draw.
- Pay off at least one Open Thread every episode, and open at most one new one.
- Keep the tone of the bible's Tone section.
- Do not kill, remove or radically change a main character unless the bible's Arcs already plan it.

## Story Bible

The bible is markdown with `## ` sections. Read it with `get_story`; change one section at a time with `update_story_bible`. The default sections:

| Section | What goes in it | Example line |
|---|---|---|
| Premise | 2 or 3 sentences: who, what they want, what stands in the way. | Mina can hear the moon. One night it tells her to ride the last bus. |
| World | Rules of the world, places, technology, magic and its limits. | The moon only speaks on nights when it is more than half full. |
| Tone | Genre, mood, humor level, what the story never does. | Quiet magical realism; warm, never gory. |
| Characters & Relationships | One bullet per character: role; what they want, fear and could lose; relation to others. | Jin: rides the night bus every night; wants to keep his sister's secret; fears Mina will find out; Mina does not trust him yet. |
| Arcs | Where each storyline is going, and what has happened so far. | Episode 1: Mina finds the night bus and meets Jin. |
| Open Threads | The questions the reader is waiting on, and planted setups, one bullet each. | Why does Grandma know the bus route? |

Rules for `update_story_bible`:

1. Call `get_story` first. The `content` you send **replaces the whole section**, so copy the lines that stay and add or change the rest.
2. `section` is the heading text without the hashes, e.g. "Open Threads". Matching ignores case.
3. Never put a `## ` heading inside `content`: it is rejected. Use `### ` for a sub-heading.
4. Use the six default sections. Add a new section only when nothing fits (for example "Glossary").
5. Keep it short: bullets, one fact per bullet, present tense. The bible is a reference, not prose.

Update the bible (R9) after:

- a reveal or a secret coming out,
- a new character (add them to Characters & Relationships),
- a relationship change (friends become rivals, a confession),
- a death, a serious injury, or someone leaving the story,
- a new mystery or setup (add it to Open Threads), or one being answered (remove it from Open Threads and note the answer in Arcs),
- the end of an episode (one line in Arcs).

Example of a full-section replacement. After `get_story` showed Open Threads as "- Why does the moon talk to Mina?", Jin revealed he hears the moon too:

```
update_story_bible {"section": "Open Threads", "content": "- Why does the moon talk to Mina?\n- Jin hears the moon too. Since when, and why does he hide it?"}
```

## Beats and Outline

A beat is one story moment, written as one sentence. The outline is the list of beats per episode.

Writing a beat:

- One sentence, present tense, concrete and visible: "Mina finds a bus ticket dated twenty years ago in her pocket."
- Name who acts and what changes. Not "Tension rises."
- One beat = one panel (R5). A big moment takes more than one: a build-up before it and a reaction after it. Never put two beats in one panel.
- A user's sentence is usually several beats. "Two beasts attack her and she beats them" is a fight: the attack, her answer, the hit, the beasts thrown, their reaction. `workflows/scene-direction` (The Panel Budget) says how many panels each kind of moment takes.
- Go from cause to effect. When something changes (a monster falls, a door opens, she is somewhere new), a beat shows what changed it.
- A character explaining something is 3 to 5 beats, not one: the speaker starts, the thing explained is shown, the listener reacts, and so on ("Grandma starts telling Mina about the night bus.", "Flashback: young Grandma waits at the same stop in the rain.", "Mina realizes Grandma has seen the moon talk too."). See `reference/webtoon-style-guide`, Explaining Something.
- A reflective or philosophical moment gets its own beat after the event that earns it, and a silent beat after it (`reference/webtoon-style-guide`, Reflective and Philosophical Lines).

Statuses:

| Status | Meaning | Set it when |
|---|---|---|
| `planned` | Not drawn yet. Every new beat starts here. | `add_beats` does this for you. |
| `drawn` | Its panel exists. | Right after its panel rendered (`update_beat`). |
| `dropped` | Cut or retconned. | The story no longer goes this way. Never delete a beat. |

Planning:

```
add_beats {"episodeId": "epi_5d0c3b9a12", "beats": ["Mina steps onto the empty night bus.", "Mina notices Jin asleep in the back row.", "The bus doors close by themselves."]}
```

The result lists the new beats with their ids (bt_...). Keep those ids: you need them for `update_beat`.

```
update_beat {"beatId": "bt_3a9c1e7f52", "status": "drawn"}
```

Rewording a beat that changed a little while you drew it:

```
update_beat {"beatId": "bt_8d2b6f0a14", "summary": "Mina notices Jin pretending to sleep in the back row."}
```

Keep at most about 8 planned beats ahead of the drawn panels. Plans far ahead go stale; write them in the bible's Arcs instead.

## Episode Structure

An episode is one chapter the reader scrolls in one sitting, usually 40 to 80 panels; a first chapter that opens the story can run 100 or more. Unless the user gives a count, let the moments decide the length (`workflows/scene-direction`, The Panel Budget), not a round number. Shape every episode like this:

| Part | Panels | What it does |
|---|---|---|
| Hook | first 3 to 5 (a prologue, 15 to 25) | Grab the reader with a question, not only a striking image. Re-establish where we are (an establishing or wide shot). A prologue that opens the story takes its time: the world, the cast one by one, then the event. A cold open that starts in danger still holds the threat back: the calm, the signs, then the reveal (`reference/suspense-and-character`, Dread Before the Reveal). |
| Rising | the middle | Complications. Each beat raises the stakes or deepens a relationship, and the hero loses something before the turn. Alternate action and quiet moments. |
| Turn | 2 to 4 before the end | A reveal, a decision or a reversal: the thing the episode was building to. A decision gets its 3 to 5 beats. |
| Cliffhanger | last 1 or 2 | Stop on an open question: a shocked face, a figure in the doorway, a line of dialogue that changes everything. |

### The Episode Card

Before an episode's first beats, write its card in your reply, once per episode (not on every Continue), so the user can steer:

```
Question: will Mina get off the bus before it reaches the stop that no longer exists?
Whose episode: Mina's.
Want / risk: to find out where the bus goes; risks never coming back, and Grandma.
The reader knows: Jin has a ticket for that stop, dated twenty years ago.
Turn: Grandma is waiting at the impossible stop.
Hook: Grandma steps onto the bus and doesn't recognize Mina.
```

Then save it: the question goes into Open Threads, and what the reader knows that the characters don't goes into Arcs, so the next session keeps them. Plan the beats to serve the card: every scene raises or delays the question, and the turn answers part of it.

Starting an episode:

1. Create the next episode when the previous one has its cliffhanger.
2. Call `create_episode` with a title and a one-sentence synopsis.
3. Write the Episode Card and save it to the bible.
4. Plan the hook beats with `add_beats`.
5. The first panel usually re-establishes the place: an establishing or wide shot (see `reference/webtoon-style-guide`).

```
create_episode {"title": "The Ticket", "synopsis": "Mina finds out the night bus stops at places that no longer exist."}
```

The result's `episode.id` is the id for `add_beats`, `list_panels` and `create_panel`. The app's open episode does not change by itself: the user switches episodes in the Webtoon tab. Until then, `current_episode` in `<project_state>` still shows the old episode, so use the new id from the result, and tell the user to switch to the new episode to see its panels.

## Vertical Pacing

A webtoon is read by scrolling down. Time on screen is space on the page:

- **Fast** (action, panic, comedy beats): panels side by side (`beside`), tall slanted panels for moves, medium and close-up shots, little dialogue. Fast means short panels, not fewer of them: a fight is fast and still shows every exchange that matters.
- **Slow** (awe, sadness, a quiet moment): one tall panel (9:16, 1:2) or a tall establishing panel, few or no words.
- **Reveal**: put the reveal in its own panel after a build-up panel. The reader scrolls into it.
- **Silence**: a panel with no dialogue is a pause. Use one after a big line.
- **Rhythm**: a common pattern is wide (where) → medium (who and what) → close-up (how they feel). Do not use the same shot three times in a row.

One beat per panel (R5) is what makes pacing work: the reader gets one new thing per scroll. Shot and aspect choices are in `reference/webtoon-style-guide`. Rows and gaps (quick exchanges side by side, a long gap for time passing) are in its Panel Layout section.

## Continuity Across Sessions

Each chat session has its own message history. A new session remembers nothing of the others, but the project (bible, beats, characters, panels) is shared by all of them.

So, at the start of story work in a session:

1. Call `get_story` (with the current episode id) before you plan anything.
2. Call `list_panels` for the current episode before you draw.
3. Treat the bible as your memory. If something important happened only in chat, it is lost unless you wrote it to the bible or the beats.

Write for the next session:

- Mark beats `drawn` as soon as their panels exist; a future session uses the statuses to know where the story stands.
- Keep Open Threads current; it is the list of promises the story still has to keep.
- When the user tells you a fact for later ("Jin's sister is the bus driver, reveal it in Episode 3"), put it in the bible right away (Arcs or Open Threads).

The user can also change things between sessions: they draw panels by hand, edit beats in the Story tab and edit the bible directly. If the panels and the beats disagree, the panels are what the reader sees; adjust the beats (mark them `drawn` or `dropped`) to match.

## Conflicts and Retcons

A conflict is a request that contradicts the bible or panels already drawn. Example: the bible says "The moon only speaks on nights when it is more than half full", and the user asks for the moon to speak at noon.

What to do:

1. Name the conflict in one sentence and quote the bible line.
2. If the request is unclear, offer these options; otherwise do what the user asked:
   1. **Retcon:** follow the new direction and change the bible.
   2. **Keep the bible:** adjust the request so it fits (for example, "at noon, Mina remembers what the moon said last night").
   3. **Explain it in-story:** keep both, and add an Open Thread (for example, "something is wrong with the moon").
3. The user's direct instruction wins: do what they asked, and say which bible lines you changed.

How to retcon:

1. `get_story`, then `update_story_bible` every section the change touches.
2. `update_beat` with `dropped` for planned beats that no longer fit, then `add_beats` for the new plan.
3. Find drawn panels that now contradict the story (`list_panels`). Tell the user which ones and offer to fix them with `update_panel` or `regenerate_panel`. Never delete them (R8): the user can delete panels in the app.

Small slips are not conflicts. If a panel drew a wrong prop or a wrong time of day, fix the panel (`workflows/panel-editing`) and leave the bible alone.

## Examples

### Example 1: the Continue button with N = 2

User message: `Continue the story: plan the next beats and draw the next 2 panels.`

1. Read the story for the current episode:

```
get_story {"episodeId": "epi_5d0c3b9a12"}
```

Result (shortened): Open Threads "- Why does Grandma know the bus route?"; beats: "Mina steps onto the empty night bus." (drawn), "Mina notices Jin asleep in the back row." (drawn). No planned beats remain.

2. Read where the panels stand:

```
list_panels {"episodeId": "epi_5d0c3b9a12", "last": 3}
```

3. Plan two beats, one per panel:

```
add_beats {"episodeId": "epi_5d0c3b9a12", "beats": ["The bus stops at a dark, empty road.", "Grandma Oksun is waiting at the stop, holding an umbrella."]}
```

Result: beats bt_5e7a9c1b36 and bt_0f4d8b2e69, both planned.

4. Draw the first beat (only Mina is visible; Jin is asleep behind her and is not in this shot):

```
create_panel {
  "episodeId": "epi_5d0c3b9a12",
  "description": "The bus has stopped. Through the front window, a dark empty road with one dim streetlight. Mina stands in the aisle, gripping a pole, staring out.",
  "setting": "Inside the night bus, front section, midnight",
  "shot": "medium",
  "characters": [{"characterId": "chr_3e8a51c0d2", "variationId": "var_4c19d2e8a0", "action": "grips a pole, staring out the front window", "expression": "brows knit, mouth a tight line", "position": "right"}],
  "dialogue": [{"speakerId": null, "kind": "sfx", "text": "hsss"}],
  "continuityNotes": "Same bus interior and cold blue night light as the previous panel."
}
```

Result: status `ready`. Mark it:

```
update_beat {"beatId": "bt_5e7a9c1b36", "status": "drawn"}
```

5. Draw the second beat. Grandma is in the roster, so she can appear:

```
create_panel {
  "episodeId": "epi_5d0c3b9a12",
  "description": "View from the open bus door: Grandma Oksun stands alone at the stop under the streetlight, holding a closed umbrella, looking straight at the bus.",
  "setting": "Roadside bus stop at night, one streetlight, empty fields",
  "shot": "wide",
  "aspect": "9:16",
  "characters": [{"characterId": "chr_2d4f6a8c01", "variationId": "var_6e1a3c5b97", "action": "leans on a closed umbrella at the stop, head tilted", "expression": "a small knowing smile, eyes half-lidded", "position": "center"}],
  "dialogue": [{"speakerId": "chr_3e8a51c0d2", "kind": "speech", "text": "Grandma...?"}]
}
```

Mina speaks from inside the bus without being visible: a speaker does not have to be in the cast. If the description named her ("Mina's grandmother stands..."), she would have to go in `offPanelMentions` (R10).

Result: status `ready`. Mark it drawn:

```
update_beat {"beatId": "bt_0f4d8b2e69", "status": "drawn"}
```

6. Record the story change. The `get_story` result in step 1 showed Arcs as empty, so the new body is just the new line:

```
update_story_bible {"section": "Arcs", "content": "- Episode 1: Mina rides the night bus, meets Jin, and finds Grandma waiting at an impossible stop."}
```

7. Reply and stop:

> Drew 2 panels: the bus stops on a dark road, and Grandma Oksun is waiting at the stop. Both beats are marked drawn and the Arcs section is updated. Next time: Grandma steps on the bus and Mina has questions.

### Example 2: the user contradicts the bible

User: "Make Jin Mina's cousin."

The bible's Characters & Relationships says "Jin: a stranger Mina met on the night bus." The user's instruction wins, so retcon. Reply:

> Done: Jin is Mina's cousin now. I changed Characters & Relationships ("Jin: a stranger Mina met on the night bus" became "Jin: Mina's cousin, who she had not seen since they were small"). Panel 4 shows them not recognizing each other; it can stay as "they had not met since they were small", or I can redraw it.

Steps: `get_story`, then `update_story_bible` for Characters & Relationships (and Open Threads if it creates a question), and no panel changes unless the user asks.

### Example 3: first message of a new session

User: "Let's keep going."

1. `get_story` with the current episode id. 2. `list_panels` for the current episode. 3. Treat it like a Continue with the autopilot panel count and run the autopilot loop.
