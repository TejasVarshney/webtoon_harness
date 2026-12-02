import type { BubblePlacement, Panel, PanelVersion, ReviewIssue, ReviewResult } from '@shared/types'
import { resolveStrip } from '@shared/strip-canvas'
import type { ProjectContext } from '../storage/project-store'
import { clearBubbles } from './bubble-clearing'
import type { CharacterService } from './character-service'
import type { EpisodeService } from './episode-service'
import { tryReadPanel } from './panel-files'
import { recordBubblePlacements, recordReview, type EmitPanelChanged } from './panel-recording'
import type { PanelReviewer, ReviewNeighbor } from './panel-reviewer'

/** What reviewing a panel's version needs from the panel service. */
export interface ReviewDeps {
  reviewer: Pick<PanelReviewer, 'review'>
  characters: Pick<CharacterService, 'list'>
  episodes: Pick<EpisodeService, 'get'>
  emit: EmitPanelChanged
}

/**
 * What the reviewer is given around a panel: the panels right before and after it in its episode (the one before with
 * its ready image), and its share of its row on the strip, which sizes its lettering.
 */
interface ReviewContext {
  previous: ReviewNeighbor | null
  next: ReviewNeighbor | null
  share: number
}

async function reviewContext(ctx: ProjectContext, episodes: ReviewDeps['episodes'], panel: Panel): Promise<ReviewContext> {
  let ids: string[]
  try {
    ids = (await episodes.get(ctx, panel.episodeId)).panelIds
  } catch {
    return { previous: null, next: null, share: 1 }
  }
  const at = ids.indexOf(panel.id)
  if (at < 0) return { previous: null, next: null, share: 1 }
  const panels = await Promise.all(ids.map((id, i) => (i === at ? panel : tryReadPanel(ctx, id))))
  const neighbor = (p: Panel | null | undefined, withImage: boolean): ReviewNeighbor | null => {
    if (!p) return null
    const v = p.versions.find((x) => x.id === p.currentVersionId)
    return { panel: p, imageRelPath: withImage && v?.status === 'ready' ? v.imagePath : null }
  }
  const share = resolveStrip(panels.filter((p): p is Panel => p !== null)).find((p) => p.panel.id === panel.id)?.share ?? 1
  return { previous: neighbor(panels[at - 1], true), next: neighbor(panels[at + 1], false), share }
}

/**
 * Reviews one ready version of `panel` with the panel reviewer (the panel before as context) and records the verdict on
 * it. Resolves to the version with its review, or null when it has no image or is no longer on the panel.
 */
export async function reviewPanelVersion(deps: ReviewDeps, ctx: ProjectContext, panel: Panel, version: PanelVersion, signal?: AbortSignal, around?: ReviewContext): Promise<PanelVersion | null> {
  if (version.imagePath === null) return null
  const roster = await deps.characters.list(ctx, { includeArchived: true })
  const { previous, next, share } = around ?? (await reviewContext(ctx, deps.episodes, panel))
  const review = await deps.reviewer.review(ctx, { panel, imageRelPath: version.imagePath, roster, previous, next, rowShare: share, signal })
  const stored = await recordReview(deps.emit, ctx, panel.id, version.id, review)
  return stored === null ? null : { ...version, review }
}

/**
 * The areas whose major issues the automatic review redraws once: what only a new picture fixes. That includes a
 * composition fault other than the bubbles (a lost silhouette, the sides swapped) and a weak effect. A `bubbles` issue
 * moves the bubbles instead, which costs no image and is what fixes it. An `acting` issue is left in the review for the
 * director: it is the most subjective call, and a redraw for it often loses what the panel had.
 */
const REDRAW_AREAS: ReadonlySet<ReviewIssue['area']> = new Set(['camera', 'beat', 'drawing', 'composition', 'effects'])

const majors = (review: ReviewResult, pick: (issue: ReviewIssue) => boolean): ReviewIssue[] => review.issues.filter((i) => i.severity === 'major' && pick(i))

/** The review with `done` marked as what the app did about them. */
const markApplied = (review: ReviewResult, done: ReviewIssue[], applied: NonNullable<ReviewIssue['applied']>): ReviewResult => ({
  ...review,
  issues: review.issues.map((i) => (done.includes(i) ? { ...i, applied } : i))
})

/** The extra instruction for a redraw: each issue's problem and its fix. */
function reviewFixInstruction(issues: ReviewIssue[]): string {
  return `Fix these problems with the last attempt: ${issues.map((i) => `${i.problem} Fix: ${i.fix}`).join(' ')}`
}

/** A version the reviewer judged, with its review, the panel as it was when reviewed and its share of its row. */
interface Reviewed {
  version: PanelVersion
  review: ReviewResult
  panel: Panel
  share: number
}

/** The steps of the automatic review, so it can run against fakes. */
interface AutoReviewSteps {
  /** Reviews a version and records the verdict on it; null when the version or its panel is gone. */
  review: (v: PanelVersion) => Promise<Reviewed | null>
  /** Draws the panel again with this extra instruction (and checks it); throws when the panel is gone. */
  redraw: (fix: string) => Promise<PanelVersion>
  /** Records the review on its version again, once it says what was done. */
  record: (v: PanelVersion, review: ReviewResult) => Promise<unknown>
  /** Gives the panel's lines these placements while its dialogue is still the reviewed panel's; whether it did. */
  moveBubbles: (reviewed: Panel, placements: BubblePlacement[]) => Promise<boolean>
  signal?: AbortSignal
}

/**
 * Moves the bubbles off what the review's major `bubbles` issues say they cover, and off every face it lists in
 * `keepClear`, and marks those issues done. With no clear spot, nothing moves and the issues stay for the director.
 */
async function clearCoveredBubbles({ version, review, panel, share }: Reviewed, steps: AutoReviewSteps): Promise<PanelVersion> {
  const covered = majors(review, (i) => i.area === 'bubbles' && i.region !== undefined)
  const placements = clearBubbles(panel, covered.flatMap((i) => (i.region ? [i.region] : [])), { share, keepClear: review.keepClear })
  if (placements === null || !(await steps.moveBubbles(panel, placements))) return { ...version, review }
  const done = markApplied(review, covered, 'bubbles')
  await steps.record(version, done)
  return { ...version, review: done }
}

/**
 * The project's experimental auto review of a drawn version, routed by what the review found. A major issue in a
 * redraw area (`REDRAW_AREAS`) redraws once with only those fixes, and the redraw is reviewed too; the first review then
 * marks them `applied: 'redraw'`. A major `bubbles` issue with a region moves the bubbles of the version that is current
 * at the end, using its own review (a new picture has its faces elsewhere), and marks it `applied: 'bubbles'`. Acting
 * issues stay as notes. Resolves to the version that is current at the end, with its review.
 */
async function reviewAndRedrawOnce(landed: PanelVersion, steps: AutoReviewSteps): Promise<PanelVersion> {
  let reviewed = await steps.review(landed)
  if (reviewed === null) return landed
  const redraws = majors(reviewed.review, (i) => REDRAW_AREAS.has(i.area))
  if (redraws.length > 0 && !steps.signal?.aborted) {
    let redraw: PanelVersion
    try {
      redraw = await steps.redraw(reviewFixInstruction(redraws))
    } catch {
      return { ...reviewed.version, review: reviewed.review } // the panel vanished between the attempts
    }
    if (redraw.status !== 'ready') return { ...reviewed.version, review: reviewed.review }
    await steps.record(reviewed.version, markApplied(reviewed.review, redraws, 'redraw'))
    const again = await steps.review(redraw)
    if (again === null) return redraw
    reviewed = again
  }
  if (steps.signal?.aborted) return { ...reviewed.version, review: reviewed.review }
  return clearCoveredBubbles(reviewed, steps)
}

/** `reviewAndRedrawOnce` on the panel's files: see `PanelService.generate`. */
export function autoReview(deps: ReviewDeps, ctx: ProjectContext, panelId: string, landed: PanelVersion, opts: { redraw: (fix: string) => Promise<PanelVersion>; signal?: AbortSignal }): Promise<PanelVersion> {
  return reviewAndRedrawOnce(landed, {
    review: async (v) => {
      const panel = await tryReadPanel(ctx, panelId)
      if (panel === null) return null
      const around = await reviewContext(ctx, deps.episodes, panel)
      const version = await reviewPanelVersion(deps, ctx, panel, v, opts.signal, around)
      return version?.review ? { version, review: version.review, panel, share: around.share } : null
    },
    redraw: opts.redraw,
    record: (v, review) => recordReview(deps.emit, ctx, panelId, v.id, review),
    moveBubbles: (reviewed, placements) => recordBubblePlacements(deps.emit, ctx, panelId, reviewed.dialogue, placements),
    signal: opts.signal
  })
}
