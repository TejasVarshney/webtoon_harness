import { describe, expect, it } from 'vitest'
import type { DialogueLine, PanelCharacter, ReviewRegion } from '@shared/types'
import { makePanel } from '../test/factories'
import { clearBubbles, placedBubbleBox } from './bubble-clearing'

const HANA = 'chr_hana000001'
const line = (text: string, o: Partial<DialogueLine> = {}): DialogueLine => ({ id: `dlg_${text.length.toString().padStart(10, '0')}`, speakerId: HANA, kind: 'speech', text, placement: null, style: null, tail: null, ...o })
const castAt = (position: string): PanelCharacter => ({ characterId: HANA, variationId: 'var_0000000001', action: '', expression: '', position })
/** Hana's face near the top, a little left of centre: a worm's-eye. */
const FACE: ReviewRegion = { left: 0.36, top: 0.15, right: 0.58, bottom: 0.3 }

const overlaps = (a: ReviewRegion, b: ReviewRegion): boolean => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom

describe('placedBubbleBox', () => {
  it('centres the box on the placement, wider for longer lines, taller in a wide panel than in a tall one', () => {
    const short = placedBubbleBox(line('Move.'), { x: 0.5, y: 0.5 }, '2:3')
    expect((short.left + short.right) / 2).toBeCloseTo(0.5)
    expect((short.top + short.bottom) / 2).toBeCloseTo(0.5)
    const long = placedBubbleBox(line('I have carried heavier names than yours, Grand Elder, and none of them asked first.'), { x: 0.5, y: 0.5 }, '2:3')
    expect(long.right - long.left).toBeGreaterThan(short.right - short.left)
    // The bubble keeps its width cap and wraps instead.
    expect(long.right - long.left).toBeCloseTo(0.62)
    expect(long.bottom - long.top).toBeGreaterThan(short.bottom - short.top)
    const wide = placedBubbleBox(line('Move.'), { x: 0.5, y: 0.5 }, '16:9')
    expect(wide.bottom - wide.top).toBeGreaterThan(short.bottom - short.top)
  })

  it('letters bigger for its width on a panel beside others, as the strip scales lettering by max(share, 0.65)', () => {
    const alone = placedBubbleBox(line('Move.'), { x: 0.5, y: 0.5 }, '2:3')
    const half = placedBubbleBox(line('Move.'), { x: 0.5, y: 0.5 }, '2:3', 0.5)
    const third = placedBubbleBox(line('Move.'), { x: 0.5, y: 0.5 }, '2:3', 1 / 3)
    expect((half.right - half.left) / (alone.right - alone.left)).toBeCloseTo(1.3)
    expect((third.right - third.left) / (alone.right - alone.left)).toBeCloseTo(1.95)
  })

  it('takes a set width as it is', () => {
    const box = placedBubbleBox(line('Move.', { style: { width: 0.5 } }), { x: 0.5, y: 0.5 }, '2:3')
    expect(box.right - box.left).toBeCloseTo(0.5)
  })
})

describe('clearBubbles', () => {
  it('is null without a region, without lines, or when no bubble covers the region', () => {
    const placed = makePanel({ dialogue: [line('Move.', { placement: { x: 0.8, y: 0.85 } })] })
    expect(clearBubbles(placed, [])).toBeNull()
    expect(clearBubbles(makePanel({ dialogue: [] }), [FACE])).toBeNull()
    expect(clearBubbles(placed, [FACE])).toBeNull()
  })

  it('moves a placed bubble off the face to the nearest clear spot, and keeps a bubble that covers nothing where it is', () => {
    const panel = makePanel({
      characters: [castAt('center')],
      dialogue: [line('Move.', { placement: { x: 0.45, y: 0.2 } }), line('Or do not.', { placement: { x: 0.7, y: 0.85 } })]
    })
    const out = clearBubbles(panel, [FACE])
    expect(out).not.toBeNull()
    const [first, second] = out!
    expect(overlaps(placedBubbleBox(panel.dialogue[0], first, panel.aspect), FACE)).toBe(false)
    // Beside the face rather than far down the panel, and still read before the second line.
    expect(first.y).toBeLessThan(0.4)
    expect(first.y).toBeLessThan(second.y)
    expect(second).toEqual({ x: 0.7, y: 0.85 })
  })

  it('places every automatic line, clear of the face and in reading order, so the stack cannot move up under it', () => {
    const panel = makePanel({
      characters: [castAt('center')],
      dialogue: [line('Move.'), line('Or do not. I am not stopping either way.'), line('Later.', { kind: 'narration', speakerId: null })]
    })
    const out = clearBubbles(panel, [{ left: 0.2, top: 0, right: 0.8, bottom: 0.3 }])!
    expect(out).toHaveLength(3)
    out.forEach((p, i) => expect(overlaps(placedBubbleBox(panel.dialogue[i], p, panel.aspect), { left: 0.2, top: 0, right: 0.8, bottom: 0.3 })).toBe(false))
    expect(out[0].y).toBeLessThan(out[1].y)
    expect(out[1].y).toBeLessThan(out[2].y)
    // No two bubbles on top of each other.
    const boxes = out.map((p, i) => placedBubbleBox(panel.dialogue[i], p, panel.aspect))
    expect(overlaps(boxes[0], boxes[1]) || overlaps(boxes[1], boxes[2]) || overlaps(boxes[0], boxes[2])).toBe(false)
  })

  it('treats an automatic line as covering the region anywhere across its height, since its side is a guess', () => {
    // Hana stands left, so her bubble is guessed on the left; the face box is on the right, at the stack's height.
    const panel = makePanel({ characters: [castAt('left')], dialogue: [line('Move.')] })
    const out = clearBubbles(panel, [{ left: 0.7, top: 0.02, right: 0.95, bottom: 0.12 }])
    expect(out).not.toBeNull()
    expect(overlaps(placedBubbleBox(panel.dialogue[0], out![0], panel.aspect), { left: 0.7, top: 0.02, right: 0.95, bottom: 0.12 })).toBe(false)
  })

  it('keeps a moved line above the next line that stays, when there is room', () => {
    const panel = makePanel({
      dialogue: [line('Move.', { placement: { x: 0.45, y: 0.2 } }), line('Now.', { placement: { x: 0.25, y: 0.55 } })]
    })
    const [first, second] = clearBubbles(panel, [FACE])!
    expect(first.y).toBeLessThan(second.y)
    expect(second).toEqual({ x: 0.25, y: 0.55 })
  })

  it('moves a sound effect off the region without holding it to the reading order', () => {
    const panel = makePanel({ dialogue: [line('CRACK', { kind: 'sfx', speakerId: null })] })
    const middle: ReviewRegion = { left: 0.3, top: 0.4, right: 0.7, bottom: 0.6 }
    const [sfx] = clearBubbles(panel, [middle])!
    expect(overlaps(placedBubbleBox(panel.dialogue[0], sfx, panel.aspect), middle)).toBe(false)
  })

  it('is null when there is no clear spot for a bubble that covers the region', () => {
    const panel = makePanel({ dialogue: [line('Move.', { placement: { x: 0.5, y: 0.5 } })] })
    expect(clearBubbles(panel, [{ left: 0, top: 0, right: 1, bottom: 1 }])).toBeNull()
  })
})
