import fs from 'node:fs'
import path from 'node:path'
import { drawAspect } from '@shared/draw-aspect'
import { newId } from '@shared/ids'
import { PanelSchema } from '@shared/schemas'
import type { Character, CheckResult, CropArea, Episode, Item, Location, Panel, PanelAspect, PanelDraft, PanelPatch, PanelPlacement, PanelVersion, PromptPreview, StripLayout } from '@shared/types'
import { VISUAL_FIELDS, visualFields } from '@shared/visual-fields'
import type { EventBus } from '../events/bus'
import { writeJsonAtomic } from '../storage/atomic'
import type { ProjectContext, ProjectStore } from '../storage/project-store'
import type { CharacterService } from './character-service'
import type { ConsistencyChecker } from './consistency-checker'
import type { EpisodeService } from './episode-service'
import { EntityNotFoundError } from './errors'
import type { ImageOps } from './image-ops'
import type { ImageGenRequest, ImageService } from './image-service'
import type { ItemService } from './item-service'
import type { LocationService } from './location-service'
import { getPanel, reportProblem, scanPanels, tryReadPanel } from './panel-files'
import { drawPrompt, mergeDrawChoices, readReferencePanels, styleOf } from './panel-draw-choices'
import { PanelPlacer } from './panel-placing'
import { continuityOf, panelFromDraft, previewPrompt, withId } from './panel-preview'
import { PanelUsageScanner } from './panel-usage'
import { composeWithPacks, readSketchFile, storeCroppedImage, storeSketch, storeUploadedImage } from './panel-images'
import { drawStoryboard, needsStoryboard, type StoryboardResult } from './panel-storyboard'
import { recordAttempt, recordCheck, type Attempt, type EmitPanelChanged } from './panel-recording'
import { grandfatherUnchangedCast, grandfatherUnchangedItems, validatePanelDraft, validatePanelLocation } from './panel-validation'
import { composePanelPrompt, editPanelPrompt, type PanelPromptReference } from './prompts'
import { failureMessage, INTERRUPTED, now, type UploadExt } from './records'
import type { PackComposer } from './reference-pack'

/** What an agent edit that cleared the panel's custom prompt returns, for the agent to pass on to the user. */
const CUSTOM_PROMPT_CLEARED = "This panel had a custom prompt the user wrote. This edit changed what the picture shows, so the custom prompt was cleared and the next draw uses the panel's fields. Tell the user."

/** A panel draft or patch broke a consistency rule. `issues` lists every problem, one per line in the message. */
export class PanelValidationError extends Error {
  constructor(readonly issues: string[]) {
    super(issues.join('\n'))
    this.name = 'PanelValidationError'
  }
}

export interface PanelServiceOptions {
  bus: EventBus
  projects: ProjectStore
  episodes: EpisodeService
  characters: CharacterService
  items: ItemService
  /** The project's locations. Without it the project has none, and a panel that names one is refused. */
  locations?: Pick<LocationService, 'list'>
  images: ImageService
  /** Moves a path to the OS trash. */
  trash: (absPath: string) => Promise<void>
  /** The vision consistency check. Without one, `generate` never checks or retries. */
  checker?: Pick<ConsistencyChecker, 'check'>
  /** Draws packed reference images. Without one, a generation drops the references over the image model's cap. */
  packComposer?: PackComposer
  /** Shapes a storyboard thumbnail into a PNG of the panel's aspect. Without it the model's bytes are kept. */
  imageOps?: Pick<ImageOps, 'crop' | 'size'>
}

/** What the consistency check needs to know about a draw, captured while its prompt was composed. */
interface DrawContext {
  panel: Panel
  roster: Character[]
  /** Every item, archived ones included. */
  itemRoster: Item[]
  /** Every location, archived ones included. */
  locations: Location[]
  /** The references the image model got, in prompt order, with their labels. */
  references: PanelPromptReference[]
  /** The project's `consistencyRetries` when the draw started. */
  retries: number
}

/** One draw of a panel: its version, and (when the prompt could be composed) what the check needs. */
interface Draw {
  version: PanelVersion
  context: DrawContext | null
}

/**
 * Panels and their version history (`panels/<pnlId>.json`, images in `panels/<pnlId>/<verId>.<ext>`).
 * Lock discipline: a panel's file lock is never held together with an episode lock, and
 * no lock is ever held across an image call.
 */
export class PanelService extends PanelUsageScanner {
  /** Moves and layout restores, one at a time per episode. */
  private readonly placer: PanelPlacer

  constructor(private readonly opts: PanelServiceOptions) {
    super()
    this.placer = new PanelPlacer({ episodes: opts.episodes, emit: (ctx, panelId) => this.emit(ctx, panelId) })
  }

  /** The episode's panels in episode order. Unreadable panel files are reported in `ctx.problems` and skipped. */
  async list(ctx: ProjectContext, episodeId: string): Promise<Panel[]> {
    const episode = await this.opts.episodes.get(ctx, episodeId)
    const panels: Panel[] = []
    for (const id of episode.panelIds) {
      const panel = await tryReadPanel(ctx, id)
      if (panel) panels.push(panel)
    }
    return panels
  }

  get(ctx: ProjectContext, id: string): Promise<Panel> {
    return getPanel(ctx, id)
  }

  /** The panel just before this one in its episode, or null for the first panel. */
  async previousPanel(ctx: ProjectContext, panelId: string): Promise<Panel | null> {
    return this.previousOf(ctx, await this.get(ctx, panelId))
  }

  async create(ctx: ProjectContext, draft: PanelDraft, opts: { createdBy: Panel['createdBy']; strictMentions: boolean; strictSheets: boolean; sketch?: Buffer }): Promise<{ panel: Panel; warnings: string[] }> {
    const episode = await this.opts.episodes.get(ctx, draft.episodeId)
    if (typeof draft.afterPanelId === 'string' && !episode.panelIds.includes(draft.afterPanelId)) throw new EntityNotFoundError('panel', draft.afterPanelId)

    const roster = await this.opts.characters.list(ctx, { includeArchived: true })
    const itemRoster = await this.itemRoster(ctx)
    const cast = validatePanelDraft(draft, roster, itemRoster, { strictMentions: opts.strictMentions, strictSheets: opts.strictSheets })
    const place = validatePanelLocation(draft.location ?? null, await this.locationRoster(ctx), { changed: true })
    const check = { errors: [...cast.errors, ...place.errors], warnings: [...cast.warnings, ...place.warnings] }
    if (check.errors.length > 0) throw new PanelValidationError(check.errors)

    const meta = await this.opts.projects.getMeta(ctx)
    const id = newId('pnl')
    let panel = panelFromDraft(draft, { id, aspect: draft.aspect ?? meta.defaultAspect, createdBy: opts.createdBy, at: now(), dialogue: draft.dialogue.map((line) => withId(line, undefined)) })

    // The panel file first, then the episode, with no lock held across the two steps.
    const file = ctx.paths.panelFile(id)
    await ctx.mutex.run(file, () => writeJsonAtomic(file, panel))
    try {
      // The sketch lands before the panel is in the episode, so a draw started after this call always sends it.
      if (opts.sketch) panel = await storeSketch(ctx, id, opts.sketch)
      await this.opts.episodes.insertPanel(ctx, draft.episodeId, id, draft.afterPanelId)
    } catch (error) {
      // Nothing else knows this id yet, so removing its files is not a user deletion (no trash).
      await ctx.mutex
        .run(file, async () => {
          // Independent: a file that cannot be removed must not keep its folder.
          await Promise.allSettled([fs.promises.rm(file, { force: true }), fs.promises.rm(ctx.paths.panelDir(id), { recursive: true, force: true })])
        })
        .catch(() => undefined)
      throw error
    }
    this.emit(ctx, id)
    return { panel, warnings: check.warnings }
  }

  /** The prompt and references a new panel from this draft would be drawn with. Writes nothing; see `previewPrompt`. */
  previewPrompt(ctx: ProjectContext, draft: PanelDraft, hasSketch: boolean): Promise<PromptPreview> {
    return previewPrompt(ctx, this.opts, draft, hasSketch)
  }

  /**
   * Applies a patch to the stored panel and validates the merged result. The archived
   * and "no ready reference image" checks apply only to cast entries that are new or whose variation
   * changed, so a panel that casts a since-archived character, or a variation whose regeneration
   * later failed, stays editable. Unknown-character and foreign-variation errors apply to every entry.
   * Items work the same way: an unchanged item and usage pair is grandfathered, and the unknown-item,
   * foreign-usage and holder errors apply to every entry. With `strictSheets` it also clears a failed
   * sheet check on an unchanged pair, so an agent editing a panel is never blocked by a cast it already had. Without
   * it the check stays: the person editing keeps seeing the warning on every save, since the sheet is still failed.
   * With `byAgent`, a change to what the picture shows also clears the panel's custom prompt: the agent cannot read or
   * edit it, so a redraw from it would ignore the edit. The warning tells the agent to say so.
   */
  async update(ctx: ProjectContext, id: string, patch: PanelPatch, opts: { strictMentions: boolean; strictSheets: boolean; byAgent?: boolean }): Promise<{ panel: Panel; warnings: string[] }> {
    const file = ctx.paths.panelFile(id)
    const roster = await this.opts.characters.list(ctx, { includeArchived: true })
    const itemRoster = await this.itemRoster(ctx)
    const locationRoster = await this.locationRoster(ctx)
    const out = await ctx.mutex.run(file, async () => {
      const current = await this.get(ctx, id)
      const merged = {
        description: patch.description ?? current.description,
        setting: patch.setting ?? current.setting,
        location: patch.location === undefined ? current.location : patch.location,
        shot: patch.shot ?? current.shot,
        aspect: patch.aspect ?? current.aspect,
        frame: patch.frame ?? current.frame,
        cut: patch.cut === undefined ? current.cut : patch.cut,
        beside: patch.beside ?? current.beside,
        gapAfter: patch.gapAfter ?? current.gapAfter,
        gutter: current.gutter,
        ...mergeDrawChoices(patch, current),
        characters: patch.characters ?? current.characters,
        items: patch.items ?? current.items,
        // A line sent without a placement, style or tail keeps the one stored at its index: agents send the whole array when they reword one line.
        dialogue: patch.dialogue ? patch.dialogue.map((line, i) => withId(line, current.dialogue[i])) : current.dialogue,
        continuityNotes: patch.continuityNotes ?? current.continuityNotes,
        offPanelMentions: patch.offPanelMentions ?? current.offPanelMentions
      }
      const cast = validatePanelDraft(merged, grandfatherUnchangedCast(roster, current.characters, merged.characters, opts.strictSheets), grandfatherUnchangedItems(itemRoster, current.items, merged.items, opts.strictSheets), {
        strictMentions: opts.strictMentions,
        strictSheets: opts.strictSheets
      })
      // An unchanged location is grandfathered like an unchanged cast: archiving it later must not lock the panel.
      const place = validatePanelLocation(merged.location, locationRoster, { changed: JSON.stringify(merged.location) !== JSON.stringify(current.location) })
      const check = { errors: [...cast.errors, ...place.errors], warnings: [...cast.warnings, ...place.warnings] }
      if (check.errors.length > 0) throw new PanelValidationError(check.errors)
      if (opts.byAgent && current.promptOverride?.trim() && VISUAL_FIELDS.some((field) => JSON.stringify(merged[field]) !== JSON.stringify(current[field]))) {
        merged.promptOverride = null
        check.warnings.push(CUSTOM_PROMPT_CLEARED)
      }
      const next = PanelSchema.parse({ ...current, ...merged, updatedAt: now() })
      await writeJsonAtomic(file, next)
      return { panel: next, warnings: check.warnings }
    })
    this.emit(ctx, id)
    return out
  }

  /**
   * Draws the panel, checks the image when a vision model is assigned, and redraws up to the project's
   * `consistencyRetries` times while the check fails. Resolves to the version that
   * became current: the last attempt that landed, which is the passing one when any passed. A first
   * draw that fails is returned as it is (`failed`, never checked). When the user reverts or uploads
   * while a check runs, nothing more is redrawn and the version they made current is returned.
   *
   * Each draw prepares first (an unknown cast, no image model, ... becomes a `failed`
   * version and never a throw), appends the version under the panel lock, calls the model OUTSIDE it,
   * then re-reads and records the outcome under the lock. A ready attempt becomes current when it
   * lands, a failed one never moves `currentVersionId`. The vision call runs outside the
   * lock too; its verdict is recorded on the version with the same re-read pattern. An abort of
   * `opts.signal` stops further checks and redraws and keeps what is recorded. Only an unknown panel throws.
   * With the project's Storyboard on, a panel with no sketch (or a thumbnail drawn from fields that changed) first gets
   * a storyboard thumbnail as its sketch, once before any attempt; `onStoryboard` hears how it went, and a failed one
   * leaves the picture to be drawn without it.
   */
  async generate(ctx: ProjectContext, id: string, opts: { signal?: AbortSignal; extraInstruction?: string; onStoryboard?: (result: StoryboardResult) => void } = {}): Promise<PanelVersion> {
    if ((await this.opts.projects.getMeta(ctx)).storyboard && needsStoryboard(await this.get(ctx, id))) {
      // Drawn first, then reported: `onStoryboard?.(await ...)` would skip the draw when nobody listens.
      const storyboard = await this.drawStoryboard(ctx, id, { signal: opts.signal })
      opts.onStoryboard?.(storyboard)
    }
    let draw = await this.draw(ctx, id, opts)
    const { checker } = this.opts
    if (!checker) return draw.version
    let landed = draw.version
    let retriesLeft = draw.context?.retries ?? 0
    while (draw.context && landed.status === 'ready' && landed.imagePath !== null && !opts.signal?.aborted) {
      const { panel, roster, itemRoster, locations, references } = draw.context
      const check = await runCheck(checker, ctx, { imageRelPath: landed.imagePath, references, panel, roster, itemRoster, locations, signal: opts.signal })
      if (check === null) return landed
      const stored = await recordCheck(this.emit, ctx, id, landed.id, check)
      landed = { ...landed, check }
      // A check that is not on the version (panel deleted, file unwritable) ends the loop: a redraw would be unreachable or unrecorded too.
      if (stored === null) return landed
      // The user reverted or uploaded while the check ran: their choice stands, and it is what is current now.
      if (stored.currentVersionId !== landed.id) return stored.versions.find((v) => v.id === stored.currentVersionId) ?? landed
      if (check.passed || check.skipped || retriesLeft <= 0 || opts.signal?.aborted) return landed
      retriesLeft--
      try {
        draw = await this.draw(ctx, id, { signal: opts.signal, extraInstruction: fixInstruction(check.issues) })
      } catch {
        return landed // the panel vanished between the attempts
      }
      // A redraw that failed is in the history but never became current: the attempt that did is what we report.
      if (draw.version.status !== 'ready') return landed
      landed = draw.version
    }
    return landed
  }

  /** One draw: compose the prompt, record the attempt, call the image model. See `generate`. */
  private async draw(ctx: ProjectContext, id: string, opts: { signal?: AbortSignal; extraInstruction?: string }): Promise<Draw> {
    const panel = await this.get(ctx, id)
    const attempt: Attempt = { source: 'generate', prompt: '', referenceImagePaths: [], instruction: null, parentVersionId: null, drawnFrom: visualFields(panel) }
    let request: ImageGenRequest
    let context: DrawContext
    try {
      const meta = await this.opts.projects.getMeta(ctx)
      const roster = await this.roster(ctx)
      const itemRoster = await this.itemRoster(ctx)
      const locations = await this.locationRoster(ctx)
      const previous = await continuityOf(ctx, this.opts.episodes, panel)
      const maxReferences = this.opts.images.maxReferences('image')
      const composed = await composeWithPacks(ctx, this.opts.packComposer, panel.id, {
        stylePreset: styleOf(panel, meta.stylePreset),
        panel,
        roster,
        itemRoster: new Map(itemRoster.map((i) => [i.id, i])),
        locations: new Map(locations.map((l) => [l.id, l])),
        previous,
        sketch: panel.sketchPath ?? null,
        referencePanels: await readReferencePanels(ctx, panel),
        maxReferences
      })
      attempt.prompt = drawPrompt(composed.prompt, panel, opts.extraInstruction)
      attempt.referenceImagePaths = composed.references.map((r) => r.relPath)
      // The sketch goes as a faint line guide: sent as drawn, its pencil and washes were copied into the picture.
      const references = composed.references.map((r) => (r.subject.kind === 'sketch' ? { ...r, guide: true } : r))
      request = { prompt: attempt.prompt, references, aspect: drawAspect(panel.aspect), signal: opts.signal }
      // The checker compares the picture with the cast, items and previous panel; the sketch and the chosen panels are only guides.
      context = { panel, roster: [...roster.values()], itemRoster, locations, references: composed.references.filter((r) => r.subject.kind !== 'sketch' && r.subject.kind !== 'panel'), retries: meta.consistencyRetries }
    } catch (error) {
      return { version: await recordAttempt(this.emit, ctx, id, attempt, { error: failureMessage(error) }), context: null }
    }
    return { version: await recordAttempt(this.emit, ctx, id, attempt, { call: () => this.opts.images.generate(ctx, request) }), context }
  }

  /** Edits the current ready image into a child version. Same recording rules as `generate`. */
  async editImage(ctx: ProjectContext, id: string, instruction: string, opts: { signal?: AbortSignal } = {}): Promise<PanelVersion> {
    const panel = await this.get(ctx, id)
    const attempt: Attempt = { source: 'edit', prompt: '', referenceImagePaths: [], instruction, parentVersionId: panel.currentVersionId, drawnFrom: visualFields(panel) }
    let request: ImageGenRequest & { sourceRelPath: string }
    try {
      const source = panel.versions.find((v) => v.id === panel.currentVersionId)
      if (!source || source.status !== 'ready' || !source.imagePath) throw new Error('No ready image to edit')
      const meta = await this.opts.projects.getMeta(ctx)
      const roster = await this.roster(ctx)
      const itemRoster = new Map((await this.itemRoster(ctx)).map((i) => [i.id, i]))
      const maxReferences = this.opts.images.maxReferences('imageEdit')
      // The cast and item references (and the unknown-cast and unknown-item errors) come from composePanelPrompt so an edit
      // sees exactly the images a generation would; the edit has no previous panel, no location picture (it keeps the
      // image's own place) and its own prompt.
      const { references } = composePanelPrompt({ stylePreset: styleOf(panel, meta.stylePreset), panel, roster, itemRoster, previous: null, maxReferences })
      const cast = panel.characters.flatMap((entry) => {
        const character = roster.get(entry.characterId)
        return character ? [{ name: character.name, appearanceLock: character.appearanceLock }] : []
      })
      const attached = panel.items.flatMap((entry) => {
        const item = itemRoster.get(entry.itemId)
        return item ? [{ name: item.name, appearanceLock: item.appearanceLock }] : []
      })
      attempt.prompt = editPanelPrompt(instruction, cast, attached)
      attempt.referenceImagePaths = references.map((r) => r.relPath)
      request = { prompt: attempt.prompt, references, aspect: drawAspect(panel.aspect), signal: opts.signal, sourceRelPath: source.imagePath }
    } catch (error) {
      return recordAttempt(this.emit, ctx, id, attempt, { error: failureMessage(error) })
    }
    return recordAttempt(this.emit, ctx, id, attempt, { call: () => this.opts.images.edit(ctx, request) })
  }

  /** Stores the user's own image as a new current version. The bytes are in hand, so there is no pending phase. */
  uploadImage(ctx: ProjectContext, id: string, data: Buffer, ext: UploadExt): Promise<PanelVersion> {
    return this.announced(ctx, id, storeUploadedImage(ctx, id, data, ext))
  }

  /** Stores a part of a ready version's picture as a new current version, in `aspect` if given (see `storeCroppedImage`). */
  cropImage(ctx: ProjectContext, id: string, versionId: string, area: CropArea, ops: Pick<ImageOps, 'crop'>, aspect?: PanelAspect): Promise<PanelVersion> {
    return this.announced(ctx, id, storeCroppedImage(ctx, id, versionId, area, ops, aspect))
  }

  private async announced<T>(ctx: ProjectContext, id: string, work: Promise<T>): Promise<T> {
    const done = await work
    this.emit(ctx, id)
    return done
  }

  /**
   * Stores the user's layout sketch (a PNG) under a new name, so versions drawn from an older sketch keep pointing at
   * it, or forgets it with `null`. Generation sends it as a reference (see `composePanelPrompt`); edits do not.
   */
  saveSketch(ctx: ProjectContext, id: string, png: Buffer | null): Promise<Panel> {
    return this.announced(ctx, id, storeSketch(ctx, id, png))
  }

  /** Draws the panel's storyboard thumbnail and keeps it as its sketch, replacing the one it had (see `drawStoryboard`). */
  drawStoryboard(ctx: ProjectContext, id: string, opts: { signal?: AbortSignal; note?: string } = {}): Promise<StoryboardResult> {
    const deps = { get: (c: ProjectContext, i: string) => this.get(c, i), roster: (c: ProjectContext) => this.roster(c), itemRoster: (c: ProjectContext) => this.itemRoster(c), locations: (c: ProjectContext) => this.locationRoster(c), images: this.opts.images, imageOps: this.opts.imageOps, emit: this.emit }
    return drawStoryboard(deps, ctx, id, opts)
  }

  /** The bytes of the panel's layout sketch, or `null` when it has none (or its file is gone). */
  async readSketch(ctx: ProjectContext, id: string): Promise<Buffer | null> {
    const { sketchPath } = await this.get(ctx, id)
    return sketchPath ? readSketchFile(ctx, sketchPath) : null
  }

  /** Makes a ready version current. No version is deleted. */
  revert(ctx: ProjectContext, id: string, versionId: string): Promise<Panel> {
    return this.mutate(ctx, id, (panel) => {
      const target = panel.versions.find((v) => v.id === versionId)
      if (!target || target.status !== 'ready') throw new EntityNotFoundError('version', versionId)
      return { ...panel, currentVersionId: versionId, updatedAt: now() }
    })
  }

  /** Removes the panel from its episode, then trashes its JSON, image folder and side chat (never both locks at once). */
  async delete(ctx: ProjectContext, id: string): Promise<void> {
    const panel = await this.get(ctx, id)
    try {
      await this.opts.episodes.removePanel(ctx, panel.episodeId, id)
    } catch (error) {
      // An episode that is already gone must not make the panel undeletable.
      if (!(error instanceof EntityNotFoundError)) throw error
    }
    const file = ctx.paths.panelFile(id)
    await ctx.mutex.run(file, async () => {
      await this.opts.trash(file)
      const dir = ctx.paths.panelDir(id)
      if (fs.existsSync(dir)) await this.opts.trash(dir)
      // The panel's chat thread goes with it.
      const chat = ctx.paths.panelChatFile(id)
      if (fs.existsSync(chat)) await this.opts.trash(chat)
    })
    this.emit(ctx, id)
  }

  /** Saves where panels sit and answers the layout read and written; see `PanelPlacer.place`. */
  place(ctx: ProjectContext, episodeId: string, moves: { panelId: string; placement: PanelPlacement }[]): Promise<{ before: StripLayout; after: StripLayout }> {
    return this.placer.place(ctx, episodeId, moves)
  }

  /** Puts back a layout `place` answered, in turn with the moves; see `PanelPlacer.restoreLayout`. */
  restoreLayout(ctx: ProjectContext, episodeId: string, layout: StripLayout): Promise<void> {
    return this.placer.restoreLayout(ctx, episodeId, layout)
  }

  /**
   * Startup repair: a generation cannot survive the app closing, so every `pending` version becomes
   * `failed`. Never throws: an unreadable panel (or folder) is reported in `ctx.problems` and skipped.
   */
  async recoverInterrupted(ctx: ProjectContext): Promise<void> {
    let panels: Panel[]
    try {
      panels = await scanPanels(ctx)
    } catch (error) {
      reportProblem(ctx, ctx.paths.panelsDir(), error)
      return
    }
    for (const panel of panels) {
      if (!panel.versions.some((v) => v.status === 'pending')) continue
      try {
        await this.mutate(ctx, panel.id, (cur) => ({
          ...cur,
          versions: cur.versions.map((v) => (v.status === 'pending' ? { ...v, status: 'failed' as const, error: INTERRUPTED } : v))
        }))
      } catch (error) {
        if (error instanceof EntityNotFoundError) continue
        // `panel.id` came from the file name (scan), so this path is built without validation that could throw.
        reportProblem(ctx, path.join(ctx.paths.panelsDir(), `${panel.id}.json`), error)
      }
    }
  }

  private async mutate(ctx: ProjectContext, id: string, fn: (p: Panel) => Panel): Promise<Panel> {
    const file = ctx.paths.panelFile(id)
    const next = await ctx.mutex.run(file, async () => {
      const valid = PanelSchema.parse(fn(await this.get(ctx, id)))
      await writeJsonAtomic(file, valid)
      return valid
    })
    this.emit(ctx, id)
    return next
  }

  private async previousOf(ctx: ProjectContext, panel: Panel): Promise<Panel | null> {
    let episode: Episode
    try {
      episode = await this.opts.episodes.get(ctx, panel.episodeId)
    } catch (error) {
      if (error instanceof EntityNotFoundError) return null
      throw error
    }
    const index = episode.panelIds.indexOf(panel.id)
    return index > 0 ? tryReadPanel(ctx, episode.panelIds[index - 1]) : null
  }

  /** Every character, archived ones included: existing panels keep regenerating after a character is archived. */
  private async roster(ctx: ProjectContext): Promise<Map<string, Character>> {
    return new Map((await this.opts.characters.list(ctx, { includeArchived: true })).map((c) => [c.id, c]))
  }

  /** Every item, archived ones included: existing panels keep regenerating after an item is archived. */
  private itemRoster(ctx: ProjectContext): Promise<Item[]> {
    return this.opts.items.list(ctx, { includeArchived: true })
  }

  /** Every location, archived ones included, for the same reason. */
  private async locationRoster(ctx: ProjectContext): Promise<Location[]> {
    return this.opts.locations ? this.opts.locations.list(ctx, { includeArchived: true }) : []
  }

  private readonly emit: EmitPanelChanged = (ctx, panelId) => {
    this.opts.bus.emit({ type: 'panel.changed', projectId: ctx.id, panelId })
  }
}

/** The checker never throws, but a stand-in might: a check that fails to run is no check (the version keeps `check: null`). */
async function runCheck(checker: Pick<ConsistencyChecker, 'check'>, ctx: ProjectContext, input: Parameters<ConsistencyChecker['check']>[1]): Promise<CheckResult | null> {
  try {
    return await checker.check(ctx, input)
  } catch {
    return null
  }
}

/** The extra instruction for a redraw after a failed check; none when the checker named no issue (the redraw is then a plain re-roll). */
function fixInstruction(issues: string[]): string | undefined {
  return issues.length > 0 ? `Fix these consistency issues: ${issues.join('; ')}` : undefined
}
