// A layout sketch as an image model should see it: its lines only, faint grey on white. A storyboard thumbnail sent
// as drawn (grey washes, flat colour, a paper border) was copied into the picture as unfinished grey pencil; its
// lines alone still fix the camera, the staging and the poses.

/** How far around a pixel its surroundings reach, as a share of the long edge (at least 2 pixels). */
const NEIGHBOURHOOD = 1 / 250
/** How much darker than its surroundings a pixel must be to start being a line. */
const LINE_FROM = 8
/** How much more darkness makes it a full-strength line. */
const LINE_RANGE = 40
/** The grey of a full-strength line: faint, so the picture takes the placement and not the pencil. */
const LINE_GREY = 96
/** A pixel at least this strong counts towards a frame line. */
const FRAME_PIXEL = 0.3
/** A row or column this much made of line, near an edge, is a frame line or paper border: it and all outside it go. */
const FRAME_SHARE = 0.5
/** How far in from each edge a frame line is looked for. */
const FRAME_SEARCH = 0.15
/** The share of the short edge always left blank, where paper edges sit. */
const MARGIN = 0.02

/**
 * The guide of a 4-byte-per-pixel bitmap (RGBA or BGRA: red and blue weigh the same), the same size. A pixel is a line
 * as far as it is darker than its surroundings, so flat fills and washes of any tone or colour turn white and only
 * strokes stay, as faint opaque grey. Frame lines and paper borders near the edges go with everything outside them.
 */
export function layoutGuideBitmap(pixels: Buffer, width: number, height: number): Buffer {
  const n = width * height
  if (pixels.length !== n * 4) throw new RangeError(`A ${width}x${height} bitmap needs ${n * 4} bytes, not ${pixels.length}`)
  const strength = lineStrength(pixels, width, height)
  const r = radius(width, height)
  const rowShare = (y: number): number => share(width, (x) => strength[y * width + x])
  const colShare = (x: number): number => share(height, (y) => strength[y * width + x])
  const margin = Math.round(MARGIN * Math.min(width, height))
  const top = frameDepth(Math.floor(FRAME_SEARCH * height), (k) => rowShare(k), margin, r)
  const bottom = frameDepth(Math.floor(FRAME_SEARCH * height), (k) => rowShare(height - 1 - k), margin, r)
  const left = frameDepth(Math.floor(FRAME_SEARCH * width), (k) => colShare(k), margin, r)
  const right = frameDepth(Math.floor(FRAME_SEARCH * width), (k) => colShare(width - 1 - k), margin, r)
  const out = Buffer.alloc(n * 4)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x
      const inside = y >= top && y < height - bottom && x >= left && x < width - right
      const value = inside ? Math.round(255 - strength[i] * (255 - LINE_GREY)) : 255
      out.fill(value, i * 4, i * 4 + 3)
      out[i * 4 + 3] = 255
    }
  }
  return out
}

function radius(width: number, height: number): number {
  return Math.max(2, Math.round(Math.max(width, height) * NEIGHBOURHOOD))
}

/** Each pixel's line strength, 0 to 1: how much darker it is than the mean of the square around it. */
function lineStrength(pixels: Buffer, width: number, height: number): Float64Array {
  const grey = new Float64Array(width * height)
  for (let i = 0; i < grey.length; i++) grey[i] = 0.25 * pixels[i * 4] + 0.5 * pixels[i * 4 + 1] + 0.25 * pixels[i * 4 + 2]
  // A summed-area table, one row and column larger, so any square's total is four lookups.
  const w = width + 1
  const sum = new Float64Array(w * (height + 1))
  for (let y = 0; y < height; y++) {
    let row = 0
    for (let x = 0; x < width; x++) {
      row += grey[y * width + x]
      sum[(y + 1) * w + x + 1] = sum[y * w + x + 1] + row
    }
  }
  const r = radius(width, height)
  const strength = new Float64Array(width * height)
  for (let y = 0; y < height; y++) {
    const y0 = Math.max(0, y - r)
    const y1 = Math.min(height, y + r + 1)
    for (let x = 0; x < width; x++) {
      const x0 = Math.max(0, x - r)
      const x1 = Math.min(width, x + r + 1)
      const total = sum[y1 * w + x1] - sum[y0 * w + x1] - sum[y1 * w + x0] + sum[y0 * w + x0]
      const darker = total / ((y1 - y0) * (x1 - x0)) - grey[y * width + x]
      strength[y * width + x] = Math.min(1, Math.max(0, (darker - LINE_FROM) / LINE_RANGE))
    }
  }
  return strength
}

function share(length: number, at: (i: number) => number): number {
  let lines = 0
  for (let i = 0; i < length; i++) if (at(i) > FRAME_PIXEL) lines++
  return lines / length
}

/** How many rows (or columns) from an edge go blank: the margin, or past the innermost frame line within `search`. */
function frameDepth(search: number, shareAt: (k: number) => number, margin: number, r: number): number {
  let depth = margin
  for (let k = 0; k < search; k++) if (shareAt(k) > FRAME_SHARE) depth = Math.max(depth, k + r + 1)
  return depth
}
