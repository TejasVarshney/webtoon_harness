import { sideOfPosition } from '@shared/bubble-side'
import { aspectRatio } from '@shared/strip-layout'
import type { BubblePlacement, DialogueLine, Panel, ReviewRegion } from '@shared/types'

// Where a panel's bubbles sit and how to move them off what a review says they cover, in fractions of the panel (x of
// its width, y of its height). The sizes follow the renderer's lettering on the strip (styles.css: `.bubble`,
// `.bubble-caption`, `.bubble-sfx`, `.dialogue-flow`): lettering is sized in shares of the row's width (`cqw`), scaled
// by `max(share, 0.65)`, so a panel beside others letters bigger for its own width. The strip is 440 px wide, under the
// lettering's pixel caps, so the estimate holds there; the panel editor's wider stage caps the font, and draws smaller.

/** A bubble's size: width as a fraction of the panel's width, height of its height. */
interface Size {
  width: number
  height: number
}

/** The panel as the lettering sees it: its width over its height, and how many of its widths one row width is, times the lettering's scale. */
interface Frame {
  ratio: number
  scale: number
}

/** The lettering of one shape, in row widths (font) and in ems of that font (the rest). */
interface Lettering {
  font: number
  /** The padding on each side. */
  padX: number
  padY: number
  /** As a share of the panel's width. */
  maxWidth: number
  /** The average width of a capital, with its spacing. */
  char: number
  line: number
}

const SPEECH: Lettering = { font: 0.034, padX: 1.35, padY: 1, maxWidth: 0.62, char: 0.62, line: 1.15 }
const LETTERING: Record<'speech' | 'loud' | 'thought' | 'caption' | 'sfx', Lettering> = {
  speech: SPEECH,
  // Shouts, bursts and fringes: the spikes and bumps take more room around the text.
  loud: { ...SPEECH, padX: 2.2, padY: 1.9 },
  thought: { ...SPEECH, padX: 2.4, padY: 1.9 },
  caption: { font: 0.031, padX: 0.75, padY: 0.5, maxWidth: 0.72, char: 0.62, line: 1.15 },
  // Sound effects are drawn loud when they are capitals or shout, which they nearly always are.
  sfx: { font: 0.14, padX: 0.1, padY: 0.1, maxWidth: 0.92, char: 0.55, line: 1 }
}

/** The automatic stack's inset from the panel's edges and its gap between bubbles, in row widths. */
const INSET = 0.04
const STACK_GAP = 0.032
/** The room kept around a region a review asked to clear, and between two bubbles, in panel widths. */
const MARGIN = 0.02
const GAP = 0.015
/** The grid the clear spots are searched on. */
const STEP = 0.02

/** The lettering's `max(share, 0.65)` over the share: a row width in panel widths, as the lettering scales it. */
const frameOf = (aspect: Panel['aspect'], share: number): Frame => ({ ratio: aspectRatio(aspect), scale: Math.max(share, 0.65) / share })

function lettering(line: Pick<DialogueLine, 'kind' | 'style'>): Lettering {
  const shape = line.style?.shape
  if (shape === 'caption' || (shape === undefined && line.kind === 'narration')) return LETTERING.caption
  if (shape === 'sfx' || (shape === undefined && line.kind === 'sfx')) return LETTERING.sfx
  if (shape === 'thought' || (shape === undefined && line.kind === 'thought')) return LETTERING.thought
  return shape === undefined || shape === 'speech' || shape === 'whisper' ? LETTERING.speech : LETTERING.loud
}

/** The line is lettered as a sound effect: big, over the middle of the art when it has no placement. */
export const isSfx = (line: Pick<DialogueLine, 'kind' | 'style'>): boolean => lettering(line) === LETTERING.sfx

/** About how much of the panel the line's bubble covers. */
function bubbleSize(line: Pick<DialogueLine, 'kind' | 'text' | 'style'>, frame: Frame): Size {
  const l = lettering(line)
  const font = l.font * frame.scale * (line.style?.size ?? 1)
  const pad = line.style?.padding ?? 1
  const padX = 2 * l.padX * pad * font
  const textWidth = Math.max(1, line.text.trim().length) * l.char * font
  const width = line.style?.width ?? Math.min(l.maxWidth, textWidth + padX)
  const lines = Math.max(1, Math.ceil(textWidth / Math.max(font, width - padX)))
  const height = lines * l.line * font + 2 * l.padY * pad * font
  return { width, height: height * frame.ratio }
}

function boxAt(centre: BubblePlacement, size: Size): ReviewRegion {
  return { left: centre.x - size.width / 2, top: centre.y - size.height / 2, right: centre.x + size.width / 2, bottom: centre.y + size.height / 2 }
}

/** About the box a placed line's bubble covers on its panel, which takes `share` of its row on the strip. */
export function placedBubbleBox(line: Pick<DialogueLine, 'kind' | 'text' | 'style'>, placement: BubblePlacement, aspect: Panel['aspect'], share = 1): ReviewRegion {
  return boxAt(placement, bubbleSize(line, frameOf(aspect, share)))
}

const overlaps = (a: ReviewRegion, b: ReviewRegion): boolean => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom

/** The box grown by `by` panel widths on every side. */
const grow = (box: ReviewRegion, by: number, ratio: number): ReviewRegion => ({ left: box.left - by, top: box.top - by * ratio, right: box.right + by, bottom: box.bottom + by * ratio })

/**
 * Where each line's bubble sits now: its placement, or about where the automatic layout letters it. Speech, thoughts
 * and captions stack from the top on their speaker's side (captions on the left, a voice from outside the cast on the
 * right); sound effects stack around the middle.
 */
function currentCentres(panel: Pick<Panel, 'dialogue' | 'characters'>, sizes: Size[], frame: Frame): BubblePlacement[] {
  const inset = INSET * frame.scale
  const gap = STACK_GAP * frame.scale * frame.ratio
  const centres: BubblePlacement[] = []
  let flowTop = inset * frame.ratio
  const sfx = panel.dialogue.flatMap((line, i) => (line.placement === null && isSfx(line) ? [i] : []))
  let sfxTop = 0.5 - (sfx.reduce((sum, i) => sum + sizes[i].height, 0) + Math.max(0, sfx.length - 1) * gap) / 2
  panel.dialogue.forEach((line, i) => {
    const size = sizes[i]
    if (line.placement !== null) {
      centres.push(line.placement)
    } else if (isSfx(line)) {
      centres.push({ x: 0.5, y: sfxTop + size.height / 2 })
      sfxTop += size.height + gap
    } else {
      const speaker = panel.characters.find((c) => c.characterId === line.speakerId)
      const side = lettering(line) === LETTERING.caption ? 'left' : speaker ? sideOfPosition(speaker.position) : 'right'
      const x = side === 'left' ? inset + size.width / 2 : side === 'right' ? 1 - inset - size.width / 2 : 0.5
      centres.push({ x, y: flowTop + size.height / 2 })
      flowTop += size.height + gap
    }
  })
  return centres
}

/** The spots on the grid where a bubble of this size fits inside the panel, keeping the automatic stack's inset. */
function spots(size: Size, frame: Frame): BubblePlacement[] {
  const range = (half: number, inset: number): number[] => {
    const low = half + inset
    const high = 1 - half - inset
    if (low >= high) return [0.5]
    const out: number[] = []
    for (let v = low; v <= high + 1e-9; v += STEP) out.push(v)
    return out
  }
  const ys = range(size.height / 2, INSET * frame.scale * frame.ratio)
  return range(size.width / 2, INSET * frame.scale).flatMap((x) => ys.map((y) => ({ x, y })))
}

const round = (v: number): number => Math.round(v * 100) / 100

/**
 * New placements for every line of the panel, so its bubbles leave the `covered` regions clear; null when no bubble
 * covers one, or when there is no room to move one that does. A moved bubble also keeps off every `keepClear` box (the
 * picture's faces and key action), so it never lands on another face; with no spot clear of them all, nothing moves.
 * `share` is the panel's share of its row on the strip. Every line gets a placement, because a line that leaves the
 * automatic stack lets the rest of the stack move up under it. A placed line that covers nothing stays where it is; the
 * others go to the nearest clear spot, still in reading order (each a little lower than the line before it, and above
 * the next line that stays), not over another bubble. Sound effects are not read in order: they only keep clear.
 */
export function clearBubbles(
  panel: Pick<Panel, 'dialogue' | 'characters' | 'aspect'>,
  covered: ReviewRegion[],
  opts: { share?: number; keepClear?: ReviewRegion[] } = {}
): BubblePlacement[] | null {
  if (covered.length === 0 || panel.dialogue.length === 0) return null
  const frame = frameOf(panel.aspect, opts.share ?? 1)
  const { ratio } = frame
  const sizes = panel.dialogue.map((line) => bubbleSize(line, frame))
  const current = currentCentres(panel, sizes, frame)
  const flagged = covered.map((r) => grow(r, MARGIN, ratio))
  const clear = [...flagged, ...(opts.keepClear ?? []).map((r) => grow(r, MARGIN, ratio))]
  const hits = (box: ReviewRegion): boolean => clear.some((r) => overlaps(box, r))
  // An automatic line's side is a guess (the layout zig-zags two speakers), so it covers a region at its whole height.
  const covers = panel.dialogue.map((line, i) => {
    const box = boxAt(current[i], sizes[i])
    const where = line.placement === null && !isSfx(line) ? { ...box, left: 0, right: 1 } : box
    return flagged.some((r) => overlaps(where, r))
  })
  if (!covers.some(Boolean)) return null

  const stays = panel.dialogue.map((line, i) => line.placement !== null && !covers[i])
  const placed: (BubblePlacement | null)[] = panel.dialogue.map((_, i) => (stays[i] ? current[i] : null))
  const read = panel.dialogue.map((line) => !isSfx(line))
  for (let i = 0; i < panel.dialogue.length; i++) {
    if (placed[i] !== null) continue
    const size = sizes[i]
    const taken = placed.flatMap((p, j) => (p === null || j === i ? [] : [grow(boxAt(p, sizes[j]), GAP, ratio)]))
    const free = spots(size, frame).filter((c) => {
      const box = boxAt(c, size)
      return !hits(box) && !taken.some((t) => overlaps(box, t))
    })
    let after = -Infinity
    for (let j = i - 1; j >= 0 && read[i]; j--) {
      if (read[j] && placed[j] !== null) {
        after = (placed[j] as BubblePlacement).y
        break
      }
    }
    let before = Infinity
    for (let j = i + 1; j < panel.dialogue.length && read[i]; j++) {
      if (read[j] && stays[j]) {
        before = current[j].y
        break
      }
    }
    const near = (c: BubblePlacement): number => (c.x - current[i].x) ** 2 + ((c.y - current[i].y) / ratio) ** 2
    const best = (candidates: BubblePlacement[]): BubblePlacement | null => candidates.reduce<BubblePlacement | null>((a, c) => (a === null || near(c) < near(a) ? c : a), null)
    const chosen = best(free.filter((c) => c.y > after && c.y < before)) ?? best(free.filter((c) => c.y > after)) ?? best(free)
    if (chosen === null) return null
    placed[i] = chosen
  }
  return placed.map((p, i) => (stays[i] ? current[i] : { x: round((p as BubblePlacement).x), y: round((p as BubblePlacement).y) }))
}
