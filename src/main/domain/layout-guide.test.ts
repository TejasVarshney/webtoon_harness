import { describe, expect, it } from 'vitest'
import { layoutGuideBitmap } from './layout-guide'

/** A width x height bitmap from `colour(x, y)` as [r, g, b]. */
function bitmap(width: number, height: number, colour: (x: number, y: number) => [number, number, number]): Buffer {
  const out = Buffer.alloc(width * height * 4)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) out.set([...colour(x, y), 255], (y * width + x) * 4)
  return out
}

const at = (guide: Buffer, width: number, x: number, y: number): number[] => [...guide.subarray((y * width + x) * 4, (y * width + x) * 4 + 4)]

describe('layoutGuideBitmap', () => {
  it('turns flat fills of any colour or tone white, whatever the channel order', () => {
    // A red brick wall beside a blue shadow of the same lightness, and a dark wash below: no strokes at all.
    const guide = layoutGuideBitmap(bitmap(40, 40, (x, y) => (y >= 30 ? [60, 60, 60] : x < 20 ? [200, 40, 40] : [40, 40, 200])), 40, 40)
    for (const [x, y] of [[5, 5], [19, 10], [20, 10], [35, 20], [10, 35]]) expect(at(guide, 40, x, y), `${x},${y}`).toEqual([255, 255, 255, 255])
  })

  it('keeps a stroke as a faint opaque grey and whitens the wash around it', () => {
    const guide = layoutGuideBitmap(bitmap(40, 40, (x) => (x === 20 ? [30, 30, 30] : [200, 200, 200])), 40, 40)
    expect(at(guide, 40, 20, 20)).toEqual([96, 96, 96, 255])
    expect(at(guide, 40, 21, 20)).toEqual([255, 255, 255, 255])
    expect(at(guide, 40, 10, 20)).toEqual([255, 255, 255, 255])
  })

  it('blanks a frame line near the edge and all outside it, but keeps strokes inside', () => {
    const frame = (x: number, y: number): boolean => x === 3 || y === 3 || x === 56 || y === 56
    const guide = layoutGuideBitmap(bitmap(60, 60, (x, y) => (frame(x, y) || (x === 30 && y > 10 && y < 50) ? [20, 20, 20] : [250, 250, 250])), 60, 60)
    for (const [x, y] of [[30, 3], [3, 30], [56, 30], [30, 56], [1, 1]]) expect(at(guide, 60, x, y), `${x},${y}`).toEqual([255, 255, 255, 255])
    expect(at(guide, 60, 30, 30)).toEqual([96, 96, 96, 255])
  })

  it('refuses a bitmap whose bytes do not match its size', () => {
    expect(() => layoutGuideBitmap(Buffer.alloc(16), 3, 3)).toThrow('A 3x3 bitmap needs 36 bytes, not 16')
  })
})
