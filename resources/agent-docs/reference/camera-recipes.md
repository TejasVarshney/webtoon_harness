# Camera Recipes

This is a reference for writing a panel's `camera` field so the image model actually draws the camera you planned. Use it with `workflows/scene-direction` (which camera each panel needs) and `workflows/panel-generation` (the rest of the panel).

## Why a Recipe

Image models draw people at eye level, front on, unless something stronger tells them otherwise, and they copy the framing of their reference images (the character sheets are front views; the previous panel and the location picture are usually eye level). Two things beat that:

- **Position, not a label.** "Low angle" is a label the model can ignore. "The camera lies on the floor at her boots, pointing up" is a place it has to put the camera. Say where the camera physically is and which way it points.
- **What the geometry makes visible.** Name the things only that camera could see: the soles of the boots huge in the foreground, the underside of the chin, the top of the head, the ceiling behind the face. The model draws what is named, and those details force the angle.

The app puts the `camera` field first in the image prompt, as its [CAMERA] line, before the style, the place and the action. Leave it empty only for a plain eye-level shot.

Write it in 2 to 4 sentences: (1) where the camera is and where it points, (2) what is near and huge, (3) what is far and small, (4) the perspective or tilt. Keep looks out of it (R2): names and positions only.

## Recipes

### Worm's-eye (low, looking up)

Power, threat, a hero who doesn't care.

```
The camera lies on the ground at Hana's feet and points straight up at her. Her boots are huge in the near foreground at the bottom corners, her legs converge upward, her face is small near the top, seen from beneath the chin. The treetops and the moon fill the space behind her head. Strong three-point perspective, every vertical converging toward the top.
```

### Low three-quarter close-up

A face with authority or menace, without the full-body distortion.

```
The camera is just below Hana's chin level, a little to her left, looking up at her face in three-quarter view. We see the underside of her jaw and the ceiling beams behind her head.
```

### Overhead (straight down)

Smallness, a map of a room, a body on the floor, a summoning circle. Use shot `birds-eye`: the app leaves out the previous panel and the location picture for it, because their eye-level framing pulls an overhead back to eye level.

```
The camera is directly overhead, high above the floor, pointing straight down. We see the top of Hana's head and shoulders, her body foreshortened beneath her, and the whole glowing circle around her like a clock face. No horizon, no walls, no sky: only the floor seen from above.
```

### High angle (looking down, not straight)

Someone losing, small, watched.

```
The camera is high in the corner of the room, near the ceiling, looking down at Dorran on the bench. The floor tiles fill most of the frame around him; his face is turned up toward the camera, small.
```

### From behind, scale contrast

Something huge appears and the character faces it. Use a tall aspect.

```
The camera is low, at knee height just behind Hana, looking up past her. She is a small dark figure from behind in the bottom fifth of the frame. Maelstrom fills the upper four fifths, towering above the trees, seen from below so its chest is larger than its distant face, at least twenty times her height.
```

### Over the threat's shoulders

The threat's point of view on the hero: the hero small, calm and lit; the threat big, close and dark.

```
The camera is behind and between two huge horned beasts, close to their backs. Their dark shoulders and horns are silhouettes filling the left and right edges of the frame in the near foreground. Between them, far down the path in the middle distance, Hana walks toward us, small, lit by moonlight.
```

### Foreshortened thrust

A punch, a blade or an open hand coming at the reader.

```
Hana lunges straight at the camera. Her open hand and the blade are huge in the near foreground, heavily foreshortened, filling the lower half of the frame; her face is just behind them; her body and flaring coat are small behind. Speed lines converge on the hand.
```

### Dutch tilt

Panic, a fight, the world off balance. At most one panel in four. Image models rarely tilt the horizon (see below): pair it with `frame: slanted`, which the app draws for you.

```
The whole frame is rotated about 30 degrees: the horizon runs steeply from lower left to upper right, the trees lean with it. Hana runs along the tilted ground from left to right.
```

### Extreme close-up insert

Eyes, a hand, an object: a feeling or a clue without a face.

```
The camera is a hand's width from Hana's right eye, which fills the frame from edge to edge; the iris glows sea-green, the rest of her face falls into shadow at the frame edges.
```

### Silhouette with one light

Menace or mystery, before a reveal.

```
The camera faces Hana against the moonlit gap in the trees behind her, so she is a black silhouette; only her eye catches the light, a single glowing point in the dark shape of her face.
```

### Overhead of a table

Before a long talk: who sits where.

```
The camera is directly above the long table, pointing straight down: the table runs top to bottom through the frame, chairs on both sides, each person seen from above, their hands and cups on the tabletop, sunlight from the windows lying across the floor in stripes.
```

## What Lands and What Doesn't

From small live tests (2026-11-30, Gemini and ChatGPT image models through the bridge; one to four pictures per case, so read these as tendencies, not guarantees):

| Camera | Written as a recipe | Written as a label ("Low angle, from the ground: ...") |
|---|---|---|
| Worm's-eye | 8 of 8 landed, 4 of them with the previous panel and the location picture attached; the same whether the recipe was the first line or inside the description | 1 at eye level (Gemini, with those references), 1 only slightly low (ChatGPT) |
| Overhead | Landed with only the character sheets (3 of 4, two settings; the fourth partly); with the location picture only partly; with the previous panel too, a high three-quarter view (0 of 5) | High three-quarter views at best |
| Scale contrast from behind | 2 of 2 | 2 of 2 |
| Over the threat's shoulders | 2 of 2 | 2 of 2 |
| Foreshortened thrust | 2 of 2 (the near hand huge) | weaker: the blade forward, the hand normal size |
| Dutch tilt | 0 of 2: the figure tilts, the horizon doesn't | 0 of 2 |

Mild cameras ("slightly low", "at hip height") come out about the same however they are written: the recipe matters for the steep ones.

So: always write the recipe for low and overhead shots, use shot `birds-eye` for an overhead (the app then leaves out the eye-level references), and don't build a scene on a tilted horizon; use foreshortening or a slanted frame (`frame: slanted`) for that energy instead.

When a camera misses, redraw once with the recipe sharpened (more of what the geometry makes visible), then move on (`workflows/scene-direction`, Drawing the List).
