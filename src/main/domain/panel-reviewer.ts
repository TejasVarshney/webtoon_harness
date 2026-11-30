import { newId } from '@shared/ids'
import { ReviewIssueSchema, ReviewRegionSchema } from '@shared/schemas'
import type { Character, ChatMessage, DialogueLine, Panel, ReviewIssue, ReviewRegion, ReviewResult } from '@shared/types'
import type { WorkflowDocs } from '../agent/workflow-docs'
import { createTextProvider as defaultCreateTextProvider } from '../models/providers/factory'
import type { TextProvider } from '../models/providers/types'
import type { ModelRegistry, ResolvedModel } from '../models/registry'
import type { ProjectContext } from '../storage/project-store'
import { isSfx, placedBubbleBox } from './bubble-clearing'
import { abortable, CHECK_TIMEOUT_MS, firstJsonObject } from './consistency-checker'
import { loadImageForTextModel, type ImageOps } from './image-ops'

/** The project doc that is the reviewer's system prompt. Editing the project's copy changes how it reviews. */
export const REVIEW_CHECKLIST_DOC = 'reference/panel-review-checklist'

/** The most issues a review keeps: the checklist asks for at most 5, the most important first. */
const MAX_ISSUES = 5
/** The most boxes a review's `keepClear` keeps: every face and the key action of one panel. */
const MAX_KEEP_CLEAR = 10

/** A panel next to the one reviewed, as the reviewer reads it. */
export interface ReviewNeighbor {
  panel: Panel
  /** Its current ready image, sent before the reviewed one; null to describe it in words only. */
  imageRelPath: string | null
}

export interface PanelReviewInput {
  panel: Panel
  /** The reviewed picture (project-relative): the panel's current ready version. */
  imageRelPath: string
  /** Every character, archived ones included: names the cast and the speakers. */
  roster: Character[]
  previous: ReviewNeighbor | null
  next: ReviewNeighbor | null
  /** The panel's share of its row on the strip (1 when it has the row to itself), which sizes its lettering. */
  rowShare?: number
  signal?: AbortSignal
}

export interface PanelReviewerOptions {
  registry: ModelRegistry
  docs: WorkflowDocs
  imageOps: ImageOps
  /** Test seam; production uses the provider factory. */
  createTextProvider?: (r: ResolvedModel) => TextProvider
  /** The limit when the endpoint sets no `timeoutSeconds`. Test seam; production uses the check's 180 s. */
  timeoutMs?: number
}

const skipped = (note: string): ReviewResult => ({ verdict: 'pass', issues: [], skipped: true, note })

/** A region the model gave, inside the panel and the right way round; null for anything else. */
function regionOf(raw: unknown): ReviewRegion | null {
  const parsed = ReviewRegionSchema.safeParse(raw)
  if (!parsed.success) return null
  const clamp = (v: number): number => Math.min(1, Math.max(0, v))
  const r = { left: clamp(parsed.data.left), top: clamp(parsed.data.top), right: clamp(parsed.data.right), bottom: clamp(parsed.data.bottom) }
  return r.left < r.right && r.top < r.bottom ? r : null
}

/**
 * The model's verdict, or a skipped pass for anything that is not the checklist's JSON. Issues that don't fit the schema
 * are dropped; a region that doesn't fit is dropped from its issue (and from `keepClear`), and `applied` is the app's to
 * set, never the model's.
 */
export function parseReviewResponse(text: string): ReviewResult {
  const object = firstJsonObject(text)
  if (!object || !Array.isArray(object.issues)) return skipped('The review answer could not be read')
  const issues: ReviewIssue[] = object.issues.flatMap((raw) => {
    const parsed = ReviewIssueSchema.omit({ region: true, applied: true }).safeParse(raw)
    if (!parsed.success) return []
    const region = regionOf((raw as { region?: unknown }).region)
    return [region === null ? parsed.data : { ...parsed.data, region }]
  }).slice(0, MAX_ISSUES)
  const keepClear = (Array.isArray(object.keepClear) ? object.keepClear : []).flatMap((raw) => regionOf(raw) ?? []).slice(0, MAX_KEEP_CLEAR)
  // The verdict follows the issues, whatever the model wrote: the director acts on majors.
  return { verdict: issues.some((i) => i.severity === 'major') ? 'fix' : 'pass', issues, skipped: false, note: '', ...(keepClear.length > 0 ? { keepClear } : {}) }
}

/** One panel in words: shot, aspect, camera and description. */
function brief(panel: Panel): string {
  const camera = panel.camera.trim() === '' ? '' : ` Camera: ${panel.camera.trim()}`
  return `${panel.shot}, ${panel.aspect}.${camera} Description: ${panel.description}`
}

const fraction = (v: number): string => Math.min(1, Math.max(0, v)).toFixed(2)

/** Where a line's bubble sits, for the reviewer: the box a placed bubble covers, or where the automatic layout puts it. */
function whereBubbleSits(line: DialogueLine, aspect: Panel['aspect'], share: number): string {
  if (line.placement === null) return isSfx(line) ? 'automatic: over the middle of the panel' : 'automatic: in the stack the app letters from the top of the panel'
  const box = placedBubbleBox(line, line.placement, aspect, share)
  return `placed: covers about x ${fraction(box.left)}-${fraction(box.right)}, y ${fraction(box.top)}-${fraction(box.bottom)}`
}

/**
 * The reviewer's user message: the images in order, what the panel was meant to be (shot, aspect, camera, description,
 * setting, each cast member's action, expression and position, the dialogue in reading order, numbered, with where each
 * bubble sits) and the panels around it.
 */
export function buildReviewMessage(input: Pick<PanelReviewInput, 'panel' | 'roster' | 'previous' | 'next' | 'rowShare'>): string {
  const { panel, roster, previous, next, rowShare = 1 } = input
  const name = (id: string | null): string => (id === null ? '' : (roster.find((c) => c.id === id)?.name ?? id))
  const images = [...(previous?.imageRelPath ? ['1. The panel before this one (for context only)'] : []), `${previous?.imageRelPath ? 2 : 1}. The panel under review`]
  const cast = panel.characters.map((c) => `- ${name(c.characterId)}: action: ${c.action || '(none)'}; expression: ${c.expression || '(none)'}; position: ${c.position || 'center'}`)
  const lines = panel.dialogue.map((d, i) => `${i + 1}. ${d.kind}${d.speakerId ? ` (${name(d.speakerId)})` : ''}: ${d.text} [${whereBubbleSits(d, panel.aspect, rowShare)}]`)
  return [
    'Images, in the order attached:',
    ...images,
    '',
    'The panel under review was meant to be:',
    `Shot: ${panel.shot}`,
    `Aspect: ${panel.aspect}`,
    `Camera: ${panel.camera.trim() || '(not given: judge the shot and the description)'}`,
    `Description: ${panel.description}`,
    `Setting: ${panel.setting}`,
    'Cast:',
    ...(cast.length > 0 ? cast : ['(none)']),
    lines.length > 0
      ? 'Dialogue, in reading order. The app letters it over the image (the picture has no text). Where each bubble sits is in fractions of the panel: x across from the left edge, y down from the top:'
      : 'Dialogue: none',
    ...lines,
    '',
    `Panel before: ${previous ? brief(previous.panel) : 'none (this is the first panel)'}`,
    `Panel after: ${next ? brief(next.panel) : 'none'}`
  ].join('\n')
}

/**
 * Asks the `review` model (falling back to `vision`) what is wrong with a drawn panel as comics: the camera, the
 * acting, the composition, drawing faults, the beat. Its checklist doc is the system prompt; the panel before (for
 * context) and the panel go as downscaled images. `review` never throws: no model, a timeout or an unreadable answer
 * is a skipped pass with a note.
 */
export class PanelReviewer {
  private readonly create: (r: ResolvedModel) => TextProvider
  private readonly timeoutMs: number

  constructor(private readonly opts: PanelReviewerOptions) {
    this.create = opts.createTextProvider ?? defaultCreateTextProvider
    this.timeoutMs = opts.timeoutMs ?? CHECK_TIMEOUT_MS
  }

  async review(ctx: ProjectContext, input: PanelReviewInput): Promise<ReviewResult> {
    const resolved = this.opts.registry.resolveOptional('review')
    if (!resolved) return skipped('No model is assigned to the review role (Settings → Models).')
    const timeoutMs = (resolved.endpoint.options.timeoutSeconds ?? 0) * 1000 || this.timeoutMs
    const timeout = AbortSignal.timeout(timeoutMs)
    const signal = input.signal ? AbortSignal.any([input.signal, timeout]) : timeout
    try {
      const system = await this.opts.docs.read(ctx, REVIEW_CHECKLIST_DOC)
      const message: ChatMessage = {
        id: newId('msg'),
        role: 'user',
        text: buildReviewMessage(input),
        imagePaths: [...(input.previous?.imageRelPath ? [input.previous.imageRelPath] : []), input.imageRelPath],
        stateSnapshot: null,
        createdAt: new Date().toISOString()
      }
      const provider = this.create(resolved)
      const turn = await abortable(provider.runTurn({ system, messages: [message], tools: [], loadImage: (relPath) => loadImageForTextModel(ctx, this.opts.imageOps, relPath), signal }), signal)
      return parseReviewResponse(turn.text)
    } catch (error) {
      if (timeout.aborted && !input.signal?.aborted) return skipped(`The review timed out after ${timeoutMs / 1000}s`)
      if (input.signal?.aborted) return skipped('Cancelled')
      return skipped(`The review failed to run: ${error instanceof Error && error.message ? error.message : String(error)}`)
    }
  }
}
