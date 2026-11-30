import type { Panel, PanelVersion, ReviewIssue } from '@shared/types'
import type { ProjectContext } from '../storage/project-store'
import type { CharacterService } from './character-service'
import type { EpisodeService } from './episode-service'
import { tryReadPanel } from './panel-files'
import { recordReview, type EmitPanelChanged } from './panel-recording'
import type { PanelReviewer, ReviewNeighbor } from './panel-reviewer'

/** What reviewing a panel's version needs from the panel service. */
export interface ReviewDeps {
  reviewer: Pick<PanelReviewer, 'review'>
  characters: Pick<CharacterService, 'list'>
  episodes: Pick<EpisodeService, 'get'>
  emit: EmitPanelChanged
}

/** The panels right before and after `panel` in its episode, the one before with its ready image. */
async function neighbors(ctx: ProjectContext, episodes: ReviewDeps['episodes'], panel: Panel): Promise<[ReviewNeighbor | null, ReviewNeighbor | null]> {
  let ids: string[]
  try {
    ids = (await episodes.get(ctx, panel.episodeId)).panelIds
  } catch {
    return [null, null]
  }
  const at = ids.indexOf(panel.id)
  const read = async (id: string | undefined, withImage: boolean): Promise<ReviewNeighbor | null> => {
    if (id === undefined) return null
    const p = await tryReadPanel(ctx, id)
    if (p === null) return null
    const v = p.versions.find((x) => x.id === p.currentVersionId)
    return { panel: p, imageRelPath: withImage && v?.status === 'ready' ? v.imagePath : null }
  }
  return at < 0 ? [null, null] : [await read(ids[at - 1], true), await read(ids[at + 1], false)]
}

/**
 * Reviews one ready version of `panel` with the panel reviewer (the panel before as context) and records the verdict on
 * it. Resolves to the version with its review, or null when it has no image or is no longer on the panel.
 */
export async function reviewPanelVersion(deps: ReviewDeps, ctx: ProjectContext, panel: Panel, version: PanelVersion, signal?: AbortSignal): Promise<PanelVersion | null> {
  if (version.imagePath === null) return null
  const roster = await deps.characters.list(ctx, { includeArchived: true })
  const [previous, next] = await neighbors(ctx, deps.episodes, panel)
  const review = await deps.reviewer.review(ctx, { panel, imageRelPath: version.imagePath, roster, previous, next, signal })
  const stored = await recordReview(deps.emit, ctx, panel.id, version.id, review)
  return stored === null ? null : { ...version, review }
}

/** The extra instruction for a redraw after a review that found major issues: each major issue and its fix. */
function reviewFixInstruction(issues: ReviewIssue[]): string {
  return `Fix these problems with the last attempt: ${issues
    .filter((i) => i.severity === 'major')
    .map((i) => `${i.problem} Fix: ${i.fix}`)
    .join(' ')}`
}

/**
 * The project's experimental auto review of a drawn version: one review, and when it finds a major issue one redraw with
 * its fixes, which is reviewed too. Resolves to the version that is current at the end, with its review.
 */
export async function reviewAndRedrawOnce(
  landed: PanelVersion,
  step: { review: (v: PanelVersion) => Promise<PanelVersion | null>; redraw: (fix: string) => Promise<PanelVersion>; signal?: AbortSignal }
): Promise<PanelVersion> {
  const first = await step.review(landed)
  if (first === null || first.review?.verdict !== 'fix' || step.signal?.aborted) return first ?? landed
  let redraw: PanelVersion
  try {
    redraw = await step.redraw(reviewFixInstruction(first.review.issues))
  } catch {
    return first // the panel vanished between the attempts
  }
  if (redraw.status !== 'ready') return first
  return (await step.review(redraw)) ?? redraw
}
