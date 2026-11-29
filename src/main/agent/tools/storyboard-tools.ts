import { z } from 'zod'
import type { PanelVersion } from '@shared/types'
import { EntityNotFoundError, PathEscapeError } from '../../domain/errors'
import type { StoryboardResult } from '../../domain/panel-storyboard'
import { ToolError, defineTool, type ToolContext, type ToolDefinition, type ToolOutput } from './registry'

// Storyboard thumbnails for the agent and the panel chat: what a draw that sketched first reports, and the tool that
// draws a panel's thumbnail on its own so the picture can be redrawn from it.

/** The warning a draw adds when its thumbnail failed: the picture was still drawn, from the fields alone. */
export function storyboardFailedWarning(error: string | null): string {
  return `The storyboard thumbnail failed (${error ?? 'no reason given'}), so the picture was drawn without a sketch.`
}

/** What draw_storyboard tells the model to do next; the panel chat names its own redraw tool. */
export const DRAW_STORYBOARD_NEXT =
  'Look at the thumbnail: if its camera, staging and poses are right, call regenerate_panel to draw the picture from it; if not, change the fields or the note and draw it again.'

export function userSketchRefusal(panelId: string): string {
  return `Panel ${panelId} has a layout sketch the user drew, and a storyboard would replace it. Leave it, or ask the user to clear it in focus mode first.`
}

/** Draws the panel's picture, hearing about the storyboard thumbnail drawn first when the project's Storyboard is on. */
export async function drawPicture(ctx: ToolContext, panelId: string): Promise<{ version: PanelVersion; storyboard: StoryboardResult | null }> {
  let storyboard: StoryboardResult | null = null
  const version = await ctx.services.panels.generate(ctx.project, panelId, {
    signal: ctx.signal,
    onStoryboard: (result) => {
      storyboard = result
    }
  })
  return { version, storyboard }
}

/** A draw's result with the thumbnail drawn before it: its outcome in `storyboard`, its image before the picture, a warning if it failed. */
export function withStoryboard(output: ToolOutput, storyboard: StoryboardResult | null): ToolOutput {
  if (storyboard === null || typeof output.content === 'string') return output
  const content = output.content as Record<string, unknown> & { warnings?: string[] }
  const warnings = storyboard.status === 'failed' ? [...(content.warnings ?? []), storyboardFailedWarning(storyboard.error)] : content.warnings
  const sketch = storyboard.status === 'ready' && storyboard.sketchPath !== null ? [storyboard.sketchPath] : []
  return { content: { ...content, warnings, storyboard }, images: [...sketch, ...(output.images ?? [])] }
}

const NOTE = z
  .string()
  .optional()
  .describe('Extra direction for this thumbnail only, e.g. "camera on the floor, looking up at Jin". The panel fields stay as they are.')

const DESCRIPTION =
  "Draw a rough pencil storyboard thumbnail of the panel from its fields (the camera its description opens with, the description, each cast member's action, expression and position, the location's layout) and keep it as the panel's layout sketch, replacing the thumbnail it had. " +
  'It draws no picture. Look at it, then redraw the picture, which follows the sketch (its [LAYOUT] line). ' +
  'Use it when a picture keeps missing the camera height or angle, the staging or a pose: the image model follows a camera it can see far better than one it reads. ' +
  'A sketch the user drew is never replaced: the call is refused.'

async function drawThumbnail(ctx: ToolContext, panelId: string, note: string | undefined, next: string): Promise<ToolOutput> {
  let panel
  try {
    panel = await ctx.services.panels.get(ctx.project, panelId)
  } catch (error) {
    if (error instanceof EntityNotFoundError || error instanceof PathEscapeError) throw new ToolError(`Unknown panel: ${panelId}`)
    throw error
  }
  if (panel.sketchPath && !panel.sketchStoryboard) throw new ToolError(userSketchRefusal(panelId))
  const result = await ctx.services.panels.drawStoryboard(ctx.project, panelId, { signal: ctx.signal, note })
  return {
    content: { panelId, storyboard: result.status, error: result.error, sketchPath: result.sketchPath, next },
    images: result.status === 'ready' && result.sketchPath !== null ? [result.sketchPath] : []
  }
}

export const drawStoryboard: ToolDefinition = defineTool({
  name: 'draw_storyboard',
  description: `${DESCRIPTION} regenerate_panel redraws the picture.`,
  input: z.object({ panelId: z.string().describe('Panel id, e.g. pnl_0123456789'), note: NOTE }),
  handler: ({ panelId, note }, ctx) => drawThumbnail(ctx, panelId, note, DRAW_STORYBOARD_NEXT)
})

/** The panel chat's twin, bound to its panel. */
export const drawPanelStoryboard = (panelId: string): ToolDefinition =>
  defineTool({
    name: 'draw_storyboard',
    description: `${DESCRIPTION.replaceAll('the panel', 'this panel')} regenerate_image redraws the picture.`,
    input: z.object({ note: NOTE }),
    handler: ({ note }, ctx) => drawThumbnail(ctx, panelId, note, DRAW_STORYBOARD_NEXT.replace('regenerate_panel', 'regenerate_image'))
  })
