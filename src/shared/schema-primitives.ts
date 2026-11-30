// The building blocks every record schema shares. Their own file so `schemas.ts` and `location-schemas.ts` can both
// use them without importing each other.

import { z } from 'zod'

export const Id = z.string()
export const IsoTimestamp = z.string()

export const CreatedBySchema = z.enum(['user', 'ai'])
export const ImageStatusSchema = z.enum(['pending', 'ready', 'failed'])

// A refine and not a regex: a regex reaches the tool schemas as `pattern`, sent as it is to every provider.
export const HexColor = z.string().refine((v) => /^#[0-9a-f]{6}$/i.test(v), 'A colour is written as #rrggbb')

export const text = () => z.string().default('')

export const CheckResultSchema = z.object({
  passed: z.boolean(),
  issues: z.array(z.string()),
  skipped: z.boolean().default(false)
})

/** A box on a panel as fractions of it: left and right across its width, top and bottom down its height. */
export const ReviewRegionSchema = z.object({ left: z.number().finite(), top: z.number().finite(), right: z.number().finite(), bottom: z.number().finite() })

/**
 * One problem the panel reviewer found: how bad, where, what, and an instruction that fixes it. A `bubbles` issue (a
 * bubble covers a face, the key action or an important object) may carry `region`, the box the bubbles must leave
 * clear. `applied` is what the project's automatic review already did about it: redrew the panel with its fix, or moved
 * the bubbles off its region.
 */
export const ReviewIssueSchema = z.object({
  severity: z.enum(['major', 'minor']),
  area: z.enum(['camera', 'acting', 'composition', 'bubbles', 'drawing', 'beat', 'effects']),
  problem: z.string(),
  fix: z.string(),
  region: ReviewRegionSchema.optional(),
  applied: z.enum(['redraw', 'bubbles']).optional()
})

/**
 * The panel reviewer's verdict on a picture as comics (camera, acting, composition, drawing faults, the beat): "fix" when
 * it found a major issue. `skipped` when no review ran (no model, a timeout, an unreadable answer); `issues` then holds
 * the one reason. With a `bubbles` issue, `keepClear` boxes every face and the key action in the picture, so moved
 * bubbles hide none of them.
 */
export const ReviewResultSchema = z.object({
  verdict: z.enum(['pass', 'fix']),
  issues: z.array(ReviewIssueSchema),
  skipped: z.boolean().default(false),
  note: z.string().default(''),
  keepClear: z.array(ReviewRegionSchema).optional()
})
