import { newId } from '@shared/ids'
import { ReviewIssueSchema } from '@shared/schemas'
import type { Character, ChatMessage, Panel, ReviewIssue, ReviewResult } from '@shared/types'
import type { WorkflowDocs } from '../agent/workflow-docs'
import { createTextProvider as defaultCreateTextProvider } from '../models/providers/factory'
import type { TextProvider } from '../models/providers/types'
import type { ModelRegistry, ResolvedModel } from '../models/registry'
import type { ProjectContext } from '../storage/project-store'
import { abortable, CHECK_TIMEOUT_MS, firstJsonObject } from './consistency-checker'
import { loadImageForTextModel, type ImageOps } from './image-ops'

/** The project doc that is the reviewer's system prompt. Editing the project's copy changes how it reviews. */
export const REVIEW_CHECKLIST_DOC = 'reference/panel-review-checklist'

/** The most issues a review keeps: the checklist asks for at most 5, the most important first. */
const MAX_ISSUES = 5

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

/** The model's verdict, or a skipped pass for anything that is not the checklist's JSON. Issues that don't fit the schema are dropped. */
export function parseReviewResponse(text: string): ReviewResult {
  const object = firstJsonObject(text)
  if (!object || !Array.isArray(object.issues)) return skipped('The review answer could not be read')
  const issues: ReviewIssue[] = object.issues.flatMap((raw) => {
    const parsed = ReviewIssueSchema.safeParse(raw)
    return parsed.success ? [parsed.data] : []
  }).slice(0, MAX_ISSUES)
  // The verdict follows the issues, whatever the model wrote: the director acts on majors.
  return { verdict: issues.some((i) => i.severity === 'major') ? 'fix' : 'pass', issues, skipped: false, note: '' }
}

/** One panel in words: shot, aspect, camera and description. */
function brief(panel: Panel): string {
  const camera = panel.camera.trim() === '' ? '' : ` Camera: ${panel.camera.trim()}`
  return `${panel.shot}, ${panel.aspect}.${camera} Description: ${panel.description}`
}

/**
 * The reviewer's user message: the images in order, what the panel was meant to be (shot, aspect, camera, description,
 * setting, each cast member's action, expression and position, the dialogue in reading order) and the panels around it.
 */
export function buildReviewMessage(input: Pick<PanelReviewInput, 'panel' | 'roster' | 'previous' | 'next'>): string {
  const { panel, roster, previous, next } = input
  const name = (id: string | null): string => (id === null ? '' : (roster.find((c) => c.id === id)?.name ?? id))
  const images = [...(previous?.imageRelPath ? ['1. The panel before this one (for context only)'] : []), `${previous?.imageRelPath ? 2 : 1}. The panel under review`]
  const cast = panel.characters.map((c) => `- ${name(c.characterId)}: action: ${c.action || '(none)'}; expression: ${c.expression || '(none)'}; position: ${c.position || 'center'}`)
  const lines = panel.dialogue.map((d) => `- ${d.kind}${d.speakerId ? ` (${name(d.speakerId)})` : ''}: ${d.text}`)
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
    `Dialogue (drawn by the app over the image, stacked from the top): ${lines.length > 0 ? '' : 'none'}`,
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
