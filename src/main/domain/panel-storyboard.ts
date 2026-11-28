import { drawAspect } from '@shared/draw-aspect'
import type { Character, DrawAspect, Item, Location, Panel } from '@shared/types'
import { changedVisualFields, visualFields } from '@shared/visual-fields'
import type { ProjectContext } from '../storage/project-store'
import type { ImageOps } from './image-ops'
import type { ImageService } from './image-service'
import { storeStoryboardSketch } from './panel-images'
import { storyboardPrompt } from './prompts'
import { failureMessage } from './records'

// A panel's storyboard thumbnail: a rough pencil sketch drawn from its fields alone and kept as its layout sketch, so
// the picture is drawn from it (the [LAYOUT] line) and the user can edit it like their own. Its own file to keep
// panel-service.ts under the size limit.

export interface StoryboardResult {
  status: 'ready' | 'failed'
  error: string | null
  /** The panel's sketch afterwards: the thumbnail when it landed, else whatever the panel had. */
  sketchPath: string | null
}

export interface StoryboardDeps {
  get(ctx: ProjectContext, id: string): Promise<Panel>
  roster(ctx: ProjectContext): Promise<Map<string, Character>>
  itemRoster(ctx: ProjectContext): Promise<Item[]>
  locations(ctx: ProjectContext): Promise<Location[]>
  images: Pick<ImageService, 'generate'>
  /** Makes the thumbnail a PNG in the panel's shape. Without it the model's bytes are kept as they came. */
  imageOps?: Pick<ImageOps, 'crop' | 'size'>
  emit(ctx: ProjectContext, panelId: string): void
}

export const SKETCHED_MEANWHILE = 'The panel got a sketch of the user\'s while its storyboard was drawn, so their sketch is kept.'

/**
 * Whether a draw with Storyboard on draws a thumbnail first: when the panel has no sketch, or has a thumbnail drawn
 * from fields that changed since (else the picture would follow the old composition). A sketch the user drew or
 * edited is always kept.
 */
export function needsStoryboard(panel: Panel): boolean {
  if (!panel.sketchPath) return true
  return panel.sketchStoryboard ? changedVisualFields(panel, panel.sketchStoryboard).length > 0 : false
}

/**
 * Draws the thumbnail and stores it as the panel's sketch. No lock is held across the model call: the panel is read,
 * the model called, then the sketch is stored under the panel's lock only if it is still the one read (a sketch the
 * user saved meanwhile wins). Never throws for a model failure: the result says what happened. Throws for an unknown panel.
 */
export async function drawStoryboard(deps: StoryboardDeps, ctx: ProjectContext, id: string, opts: { signal?: AbortSignal; note?: string } = {}): Promise<StoryboardResult> {
  const panel = await deps.get(ctx, id)
  const before = panel.sketchPath ?? null
  let png: Buffer
  try {
    const items = new Map((await deps.itemRoster(ctx)).map((i) => [i.id, i]))
    const locations = new Map((await deps.locations(ctx)).map((l) => [l.id, l]))
    const prompt = storyboardPrompt(panel, await deps.roster(ctx), items, locations, opts.note)
    const aspect = drawAspect(panel.aspect)
    const out = await deps.images.generate(ctx, { prompt, references: [], aspect, signal: opts.signal })
    png = deps.imageOps ? inShape(deps.imageOps, out.data, aspect) : out.data
  } catch (error) {
    return { status: 'failed', error: failureMessage(error), sketchPath: before }
  }
  try {
    const stored = await storeStoryboardSketch(ctx, id, png, visualFields(panel), before)
    if (stored === null) return { status: 'failed', error: SKETCHED_MEANWHILE, sketchPath: (await deps.get(ctx, id)).sketchPath ?? null }
    deps.emit(ctx, id)
    return { status: 'ready', error: null, sketchPath: stored.sketchPath ?? null }
  } catch (error) {
    return { status: 'failed', error: failureMessage(error), sketchPath: before }
  }
}

/**
 * The image as a PNG cut to the panel's draw aspect, centred: models do not always keep the shape asked for, and a
 * sketch of the wrong shape would be stretched on the sketch pad and in the [LAYOUT] reference. Throws for what the
 * decoder cannot read (WebP on Electron's `nativeImage`), which fails the thumbnail.
 */
function inShape(ops: Pick<ImageOps, 'crop' | 'size'>, data: Buffer, aspect: DrawAspect): Buffer {
  const { width, height } = ops.size(data)
  const [w, h] = aspect.split(':').map(Number)
  let area = { x: 0, y: 0, width: 1, height: 1 }
  if (width > 0 && height > 0) {
    const target = w / h
    const actual = width / height
    if (actual > target * 1.01) {
      const share = target / actual
      area = { x: (1 - share) / 2, y: 0, width: share, height: 1 }
    } else if (actual < target / 1.01) {
      const share = actual / target
      area = { x: 0, y: (1 - share) / 2, width: 1, height: share }
    }
  }
  return ops.crop(data, area)
}
