import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Panel, PanelDraft, PanelLocation, PanelVersion, ReviewResult } from '@shared/types'
import { staleVisualFields, visualFields } from '@shared/visual-fields'
import { resolveStrip } from '@shared/strip-canvas'
import { NoModelForRoleError, type ModelRegistry, type ResolvedModel } from '../models/registry'
import type { WorkflowDocs } from '../agent/workflow-docs'
import { ProviderError, type ImageEditRequest, type ImageProvider, type ImageRequest, type ImageResult, type TextProvider, type TextTurnRequest } from '../models/providers/types'
import { resetMockScripts } from '../models/providers/mock'
import { encodeSolidPng } from '../models/providers/png'
import { writeFileAtomic, writeJsonAtomic } from '../storage/atomic'
import type { ProjectContext } from '../storage/project-store'
import { makeCharacter, makeItem, makeItemUsage, makePanel, makeVariation } from '../test/factories'
import { tempProject, type TempProject } from '../test/temp-project'
import { testServices } from '../test/test-services'
import { CharacterInUseError, CharacterService } from './character-service'
import { ConsistencyChecker } from './consistency-checker'
import { placedBubbleBox } from './bubble-clearing'
import type { PanelReviewer } from './panel-reviewer'
import { EntityNotFoundError } from './errors'
import { EpisodeService } from './episode-service'
import { createIdentityImageOps } from './image-ops'
import { ImageService } from './image-service'
import { ItemInUseError, ItemService } from './item-service'
import { LocationService } from './location-service'
import { PanelService, PanelValidationError } from './panel-service'
import { CAST_IDENTITY_NOTE } from './prompts'
import { createFakePackComposer } from '../test/fake-pack-composer'
import type { PackComposer } from './reference-pack'

// Failure injection: while `disk.failJsonWrites > 0`, that many writeJsonAtomic calls reject.
// Episode writes consume the counter too, so tests arm it at the exact moment they mean.
const disk = vi.hoisted(() => ({ failJsonWrites: 0, failFileWrites: 0 }))
vi.mock('../storage/atomic', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../storage/atomic')>()
  return {
    ...actual,
    writeJsonAtomic: async (path: string, value: unknown) => {
      if (disk.failJsonWrites > 0) {
        disk.failJsonWrites--
        throw new Error('disk full')
      }
      return actual.writeJsonAtomic(path, value)
    },
    // Image files go through writeFileAtomic directly (writeJsonAtomic uses the real one internally).
    writeFileAtomic: async (path: string, data: string | Uint8Array) => {
      if (disk.failFileWrites > 0) {
        disk.failFileWrites--
        throw new Error('no space left on device')
      }
      return actual.writeFileAtomic(path, data)
    }
  }
})

const INTERRUPTED = 'Interrupted: the app closed during generation'
const USER = { createdBy: 'user' as const, strictMentions: false, strictSheets: false }
const AGENT = { createdBy: 'ai' as const, strictMentions: true, strictSheets: false }
const VERSION_KEYS = ['check', 'createdAt', 'drawnFrom', 'error', 'id', 'imagePath', 'instruction', 'parentVersionId', 'prompt', 'referenceImagePaths', 'source', 'status']

let counter = 0
const nextPng = (): Buffer => encodeSolidPng(2, 2, [++counter % 250, 7, 7])
const PNG = encodeSolidPng(2, 3, [1, 2, 3])

let tp: TempProject | undefined
afterEach(async () => {
  disk.failJsonWrites = 0
  disk.failFileWrites = 0
  vi.restoreAllMocks()
  await tp?.cleanup()
  tp = undefined
})

interface Behavior {
  generate: (req: ImageRequest) => Promise<ImageResult>
  edit: (req: ImageEditRequest) => Promise<ImageResult>
}

const PASS = '{"passed": true, "issues": []}'
const fail = (...issues: string[]): string => JSON.stringify({ passed: false, issues })

/**
 * A real ConsistencyChecker over a scripted vision model: `replies` is the queue of answers (the checklist's
 * JSON contract; an empty queue passes), `onTurn` runs inside the vision call, and `requests` records each call.
 */
function visionRig(timeoutMs?: number) {
  const rig = {
    assigned: true,
    replies: [] as string[],
    requests: [] as TextTurnRequest[],
    onTurn: undefined as undefined | ((n: number, req: TextTurnRequest) => Promise<string | void> | string | void),
    checker: undefined as unknown as ConsistencyChecker
  }
  const registry = { resolveOptional: () => (rig.assigned ? ({ endpoint: { kind: 'mock', options: {} }, model: { modelId: 'mock-vision' }, apiKey: null } as unknown as ResolvedModel) : null) } as unknown as ModelRegistry
  const docs = { read: async () => 'CHECKLIST' } as unknown as WorkflowDocs
  const provider: TextProvider = {
    runTurn: async (req) => {
      rig.requests.push(req)
      const custom = await rig.onTurn?.(rig.requests.length, req)
      return { text: typeof custom === 'string' ? custom : (rig.replies.shift() ?? PASS), toolCalls: [], stopReason: 'end', raw: null }
    }
  }
  rig.checker = new ConsistencyChecker({ registry, docs, imageOps: createIdentityImageOps(), createTextProvider: () => provider, timeoutMs })
  return rig
}

async function setup(opts: { vision?: boolean; visionTimeoutMs?: number; packComposer?: PackComposer; reviewer?: Pick<PanelReviewer, 'review'> } = {}) {
  const t = await tempProject()
  tp = t
  const calls: { fn: 'generate' | 'edit'; req: ImageRequest | ImageEditRequest }[] = []
  const roles: string[] = []
  const noModel = new Set<string>()
  const maxRefs: Record<string, number> = {}
  const behavior: Behavior = {
    generate: async () => ({ mime: 'image/png', data: nextPng() }),
    edit: async () => ({ mime: 'image/png', data: nextPng() })
  }
  // A real ImageService over a fake registry and provider: references are really loaded from disk.
  const registry = {
    resolve: (role: string) => {
      roles.push(role)
      if (noModel.has(role)) throw new NoModelForRoleError(role as 'image')
      return { endpoint: { kind: 'mock', options: {} }, model: { maxReferenceImages: maxRefs[role] ?? 4 }, apiKey: null }
    }
  } as unknown as ModelRegistry
  const provider: ImageProvider = {
    generate: (req) => {
      calls.push({ fn: 'generate', req })
      return behavior.generate(req)
    },
    edit: (req) => {
      calls.push({ fn: 'edit', req })
      return behavior.edit(req)
    }
  }
  const images = new ImageService({ registry, imageOps: createIdentityImageOps(), createImageProvider: () => provider })
  const trashed: string[] = []
  const trash = async (p: string): Promise<void> => {
    trashed.push(p)
    await fs.promises.rm(p, { recursive: true, force: true })
  }
  const episodes = new EpisodeService({ bus: t.bus })
  let svc!: PanelService
  const characters = new CharacterService({
    bus: t.bus,
    images,
    projects: t.store,
    trash,
    usage: { panelsUsingCharacter: (c, id) => svc.panelsUsingCharacter(c, id), panelsUsingVariation: (c, id) => svc.panelsUsingVariation(c, id) }
  })
  const vision = visionRig(opts.visionTimeoutMs)
  const items = new ItemService({
    bus: t.bus,
    images,
    projects: t.store,
    trash,
    usage: { panelsUsingItem: (c, id) => svc.panelsUsingItem(c, id), panelsUsingItemUsage: (c, id) => svc.panelsUsingItemUsage(c, id) }
  })
  const locations = new LocationService({
    bus: t.bus,
    images,
    projects: t.store,
    trash,
    usage: { panelsUsingLocation: (c, id) => svc.panelsUsingLocation(c, id), panelsUsingLocationState: (c, id) => svc.panelsUsingLocationState(c, id) }
  })
  svc = new PanelService({ bus: t.bus, projects: t.store, episodes, characters, items, locations, images, trash, checker: opts.vision ? vision.checker : undefined, reviewer: opts.reviewer, packComposer: opts.packComposer })
  const [epi] = await episodes.list(t.ctx)
  t.events.length = 0
  return { svc, characters, items, locations, episodes, epi, ctx: t.ctx, events: t.events, store: t.store, trashed, calls, roles, noModel, maxRefs, behavior, vision }
}

interface Cast {
  id: string
  name: string
  varId: string
  varId2: string
  imagePath: string
}

/** A character whose base variation (and a second variation) are `ready` with real image files. */
async function addCharacter(ctx: ProjectContext, key: string, name: string, over: { archived?: boolean; ready?: boolean } = {}): Promise<Cast> {
  const id = `chr_${key}`
  const varId = `var_${key}`
  const varId2 = `var_${key.slice(0, 9)}2`
  const imagePath = `characters/${id}/${varId}.png`
  await writeFileAtomic(ctx.paths.resolveAsset(imagePath), PNG)
  const status = over.ready === false ? ('failed' as const) : ('ready' as const)
  const variation = (vid: string, kind: 'base' | 'outfit') =>
    makeVariation({ id: vid, characterId: id, name: kind === 'base' ? 'Base' : 'Outfit', kind, status, imagePath: status === 'ready' ? imagePath : null })
  await writeJsonAtomic(ctx.paths.characterFile(id), makeCharacter({ id, name, archived: over.archived ?? false, variations: [variation(varId, 'base'), variation(varId2, 'outfit')] }))
  return { id, name, varId, varId2, imagePath }
}

interface Gear {
  id: string
  name: string
  useId: string
  useId2: string
  imagePath: string
}

/** An item whose base usage (and a second usage) are `ready` with real image files. */
async function addItem(ctx: ProjectContext, key: string, name: string, over: { archived?: boolean; ready?: boolean } = {}): Promise<Gear> {
  const id = `itm_${key}`
  const useId = `use_${key}`
  const useId2 = `use_${key.slice(0, 9)}2`
  const imagePath = `items/${id}/${useId}.png`
  await writeFileAtomic(ctx.paths.resolveAsset(imagePath), PNG)
  const status = over.ready === false ? ('failed' as const) : ('ready' as const)
  const usage = (uid: string, kind: 'base' | 'state') =>
    makeItemUsage({ id: uid, itemId: id, name: kind === 'base' ? 'At rest' : 'Charged', kind, status, imagePath: status === 'ready' ? imagePath : null })
  await writeJsonAtomic(ctx.paths.itemFile(id), makeItem({ id, name, archived: over.archived ?? false, usages: [usage(useId, 'base'), usage(useId2, 'state')] }))
  return { id, name, useId, useId2, imagePath }
}

const blaster = (ctx: ProjectContext): Promise<Gear> => addItem(ctx, 'cccccccccc', 'Kestrel blaster')

const itemOf = (g: Gear, extra: { usageId?: string; heldBy?: string | null; action?: string } = {}) => ({
  itemId: g.id,
  usageId: extra.usageId ?? g.useId,
  heldBy: extra.heldBy ?? null,
  action: extra.action ?? ''
})

const mina = (ctx: ProjectContext): Promise<Cast> => addCharacter(ctx, 'aaaaaaaaaa', 'Mina')
const zed = (ctx: ProjectContext): Promise<Cast> => addCharacter(ctx, 'bbbbbbbbbb', 'Zed')

const castOf = (c: Cast, extra: { variationId?: string; action?: string } = {}) => ({
  characterId: c.id,
  variationId: extra.variationId ?? c.varId,
  action: extra.action ?? '',
  expression: '',
  position: 'center' as const
})

const draft = (episodeId: string, over: Partial<PanelDraft> = {}): PanelDraft => ({
  episodeId,
  description: 'A door opens.',
  setting: 'Hallway',
  shot: 'medium',
  characters: [],
  dialogue: [],
  ...over
})

/** Writes a panel file by hand and appends it to its episode: for states the service itself never produces. */
async function plant(ctx: ProjectContext, episodes: EpisodeService, panel: Panel): Promise<void> {
  await writeJsonAtomic(ctx.paths.panelFile(panel.id), panel)
  await episodes.insertPanel(ctx, panel.episodeId, panel.id, undefined)
}

const version = (over: Partial<PanelVersion> = {}): PanelVersion => ({
  id: 'ver_0000000001',
  source: 'generate',
  status: 'ready',
  error: null,
  imagePath: null,
  prompt: 'p',
  referenceImagePaths: [],
  instruction: null,
  parentVersionId: null,
  drawnFrom: null,
  check: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  ...over
})

/** Like `plant`, with one ready image as the current version. */
async function plantWithImage(ctx: ProjectContext, episodes: EpisodeService, panel: Panel): Promise<void> {
  const rel = `panels/${panel.id}/ver_0000000001.png`
  await writeFileAtomic(ctx.paths.resolveAsset(rel), PNG)
  await plant(ctx, episodes, { ...panel, versions: [version({ source: 'upload', imagePath: rel })], currentVersionId: 'ver_0000000001' })
}

const panelImages = (ctx: ProjectContext, id: string): string[] => {
  try {
    return fs.readdirSync(ctx.paths.panelDir(id))
  } catch {
    return []
  }
}

/** A saved location with no picture, and a panel location in its base state. */
async function placeWithoutPicture(locations: LocationService, ctx: ProjectContext, name: string, layout = 'Back door at frame-left; shelves at frame-right.') {
  const location = await locations.create(ctx, { name, layout }, 'user', { generate: false })
  return { location, at: (camera = 'main'): PanelLocation => ({ locationId: location.id, stateId: location.states[0].id, camera }) }
}

describe('PanelService create and list', () => {
  it('auto-creates Episode 1 and inserts panels in order', async () => {
    const { svc, episodes, ctx } = await setup()
    const eps = await episodes.list(ctx)
    expect(eps).toHaveLength(1)
    const ep = eps[0]
    const p1 = (await svc.create(ctx, draft(ep.id, { description: 'one' }), USER)).panel
    const p2 = (await svc.create(ctx, draft(ep.id, { description: 'two' }), USER)).panel
    const p3 = (await svc.create(ctx, draft(ep.id, { description: 'three', afterPanelId: p1.id }), USER)).panel
    expect((await svc.list(ctx, ep.id)).map((p) => p.id)).toEqual([p1.id, p3.id, p2.id])
    const p0 = (await svc.create(ctx, draft(ep.id, { description: 'zero', afterPanelId: null }), USER)).panel
    expect((await svc.list(ctx, ep.id)).map((p) => p.description)).toEqual(['zero', 'one', 'three', 'two'])
    expect((await episodes.get(ctx, ep.id)).panelIds).toEqual([p0.id, p1.id, p3.id, p2.id])
  })

  it('stores a line without placement as automatic and keeps one that has it', async () => {
    const { svc, epi, ctx } = await setup()
    const { panel } = await svc.create(
      ctx,
      draft(epi.id, { dialogue: [{ speakerId: null, kind: 'narration', text: 'A' }, { speakerId: null, kind: 'narration', text: 'B', placement: { x: 0.2, y: 0.8 } }, { speakerId: null, kind: 'narration', text: 'C', placement: null }] }),
      USER
    )
    expect(panel.dialogue.map((d) => d.placement)).toEqual([null, { x: 0.2, y: 0.8 }, null])
    expect((await svc.get(ctx, panel.id)).dialogue.map((d) => d.placement)).toEqual([null, { x: 0.2, y: 0.8 }, null])
  })

  it('fills defaults: aspect from the project, dlg ids, empty history', async () => {
    const { svc, store, epi, ctx, events } = await setup()
    const m = await mina(ctx)
    await store.updateMeta(ctx, { defaultAspect: '16:9' })
    events.length = 0
    const { panel, warnings } = await svc.create(
      ctx,
      draft(epi.id, { characters: [castOf(m)], dialogue: [{ speakerId: m.id, kind: 'speech', text: 'Hi' }, { speakerId: null, kind: 'narration', text: 'Night.' }] }),
      AGENT
    )
    expect(warnings).toEqual([])
    expect(panel).toMatchObject({ episodeId: epi.id, aspect: '16:9', continuityNotes: '', offPanelMentions: [], versions: [], currentVersionId: null, createdBy: 'ai' })
    expect(panel.id).toMatch(/^pnl_[0-9a-f]{10}$/)
    expect(panel.dialogue.map((d) => d.id)).toEqual([expect.stringMatching(/^dlg_[0-9a-f]{10}$/), expect.stringMatching(/^dlg_[0-9a-f]{10}$/)])
    expect(panel.dialogue[0]).toMatchObject({ speakerId: m.id, kind: 'speech', text: 'Hi' })
    expect(await svc.get(ctx, panel.id)).toEqual(panel)
    expect(events).toEqual(expect.arrayContaining([{ type: 'panel.changed', projectId: ctx.id, panelId: panel.id }, { type: 'episode.changed', projectId: ctx.id, episodeId: epi.id }]))
    const explicit = (await svc.create(ctx, draft(epi.id, { aspect: '1:1' }), USER)).panel
    expect(explicit.aspect).toBe('1:1')
  })

  it('stores the layout fields it is given and defaults the rest', async () => {
    const { svc, epi, ctx } = await setup()
    const { panel } = await svc.create(ctx, draft(epi.id, { frame: 'slanted', beside: true }), USER)
    expect(panel).toMatchObject({ frame: 'slanted', beside: true, gapAfter: 'normal', gutter: 'white' })
    expect(await svc.get(ctx, panel.id)).toEqual(panel)
  })

  it('rejects invalid drafts with all issues and writes nothing', async () => {
    const { svc, epi, episodes, ctx } = await setup()
    const err = await svc
      .create(ctx, draft(epi.id, { characters: [castOf({ id: 'chr_ffffffffff', varId: 'var_ffffffffff' } as Cast)], dialogue: [{ speakerId: 'chr_eeeeeeeeee', kind: 'speech', text: 'x' }] }), USER)
      .catch((e: unknown) => e)
    expect(err).toBeInstanceOf(PanelValidationError)
    expect((err as PanelValidationError).issues).toEqual(['Unknown character: chr_ffffffffff', 'Unknown speaker: chr_eeeeeeeeee'])
    expect((err as Error).message).toBe('Unknown character: chr_ffffffffff\nUnknown speaker: chr_eeeeeeeeee')
    expect((err as Error).name).toBe('PanelValidationError')
    expect(fs.readdirSync(ctx.paths.panelsDir())).toEqual([])
    expect((await episodes.get(ctx, epi.id)).panelIds).toEqual([])
  })

  it('rejects archived characters and unready variations for new panels', async () => {
    const { svc, epi, ctx } = await setup()
    const m = await addCharacter(ctx, 'aaaaaaaaaa', 'Mina', { archived: true })
    const z = await addCharacter(ctx, 'bbbbbbbbbb', 'Zed', { ready: false })
    await expect(svc.create(ctx, draft(epi.id, { characters: [castOf(m)] }), USER)).rejects.toMatchObject({ issues: ['Character Mina is archived'] })
    await expect(svc.create(ctx, draft(epi.id, { characters: [castOf(z)] }), USER)).rejects.toMatchObject({ issues: ['Variation "Base" of Zed has no ready reference image'] })
  })

  it('turns the mention guard into a warning for the editor and an error for the agent', async () => {
    const { svc, epi, ctx } = await setup()
    await zed(ctx)
    const d = draft(epi.id, { description: 'Zed waits outside.' })
    const manual = await svc.create(ctx, d, USER)
    expect(manual.warnings).toHaveLength(1)
    expect(manual.warnings[0]).toMatch(/^Mentioned but not attached: Zed/)
    await expect(svc.create(ctx, d, AGENT)).rejects.toBeInstanceOf(PanelValidationError)
    expect(await svc.list(ctx, epi.id)).toHaveLength(1)
  })

  it('refuses an unknown episode or anchor panel and leaves no panel file behind', async () => {
    const { svc, epi, ctx } = await setup()
    await expect(svc.create(ctx, draft('epi_ffffffffff'), USER)).rejects.toBeInstanceOf(EntityNotFoundError)
    await expect(svc.create(ctx, draft(epi.id, { afterPanelId: 'pnl_ffffffffff' }), USER)).rejects.toThrow('Unknown panel: pnl_ffffffffff')
    expect(fs.readdirSync(ctx.paths.panelsDir())).toEqual([])
  })

  it('removes the panel file again when inserting it into the episode fails', async () => {
    const { svc, epi, episodes, ctx } = await setup()
    vi.spyOn(episodes, 'insertPanel').mockRejectedValueOnce(new Error('episode locked'))
    await expect(svc.create(ctx, draft(epi.id), USER)).rejects.toThrow('episode locked')
    expect(fs.readdirSync(ctx.paths.panelsDir())).toEqual([])
  })

  it('get throws EntityNotFoundError for an unknown panel', async () => {
    const { svc, ctx } = await setup()
    await expect(svc.get(ctx, 'pnl_ffffffffff')).rejects.toThrow('Unknown panel: pnl_ffffffffff')
  })

  it('list skips and reports a corrupt panel file, and skips a missing one', async () => {
    const { svc, epi, episodes, ctx } = await setup()
    const a = (await svc.create(ctx, draft(epi.id, { description: 'a' }), USER)).panel
    const b = (await svc.create(ctx, draft(epi.id, { description: 'b' }), USER)).panel
    const c = (await svc.create(ctx, draft(epi.id, { description: 'c' }), USER)).panel
    await episodes.insertPanel(ctx, epi.id, 'pnl_eeeeeeeeee', undefined)
    await fs.promises.writeFile(ctx.paths.panelFile(b.id), '{oops')
    expect((await svc.list(ctx, epi.id)).map((p) => p.id)).toEqual([a.id, c.id])
    expect(ctx.problems.map((p) => p.path)).toEqual([`panels/${b.id}.json`])
    await svc.list(ctx, epi.id)
    expect(ctx.problems).toHaveLength(1)
  })

  it('previousPanel is the panel before it in episode order, else null', async () => {
    const { svc, epi, ctx } = await setup()
    const p1 = (await svc.create(ctx, draft(epi.id), USER)).panel
    const p2 = (await svc.create(ctx, draft(epi.id), USER)).panel
    expect((await svc.previousPanel(ctx, p2.id))?.id).toBe(p1.id)
    expect(await svc.previousPanel(ctx, p1.id)).toBeNull()
    await expect(svc.previousPanel(ctx, 'pnl_ffffffffff')).rejects.toBeInstanceOf(EntityNotFoundError)
  })
})

describe('PanelService update', () => {
  it('concurrent updates do not lose fields', async () => {
    const { svc, epi, ctx } = await setup()
    const p = (await svc.create(ctx, draft(epi.id), USER)).panel
    await Promise.all([svc.update(ctx, p.id, { description: 'New description' }, USER), svc.update(ctx, p.id, { setting: 'New setting' }, USER)])
    expect(await svc.get(ctx, p.id)).toMatchObject({ description: 'New description', setting: 'New setting' })
  })

  it('changes only the named fields and gives replaced dialogue fresh ids', async () => {
    const { svc, epi, ctx, events } = await setup()
    const m = await mina(ctx)
    const p = (await svc.create(ctx, draft(epi.id, { characters: [castOf(m)], continuityNotes: 'rain', dialogue: [{ speakerId: null, kind: 'narration', text: 'old' }] }), USER)).panel
    events.length = 0
    const { panel } = await svc.update(ctx, p.id, { dialogue: [{ speakerId: m.id, kind: 'thought', text: 'new' }], shot: 'close-up' }, USER)
    expect(panel).toMatchObject({ shot: 'close-up', description: p.description, setting: p.setting, continuityNotes: 'rain', characters: p.characters })
    expect(panel.dialogue).toEqual([{ id: expect.stringMatching(/^dlg_/), speakerId: m.id, kind: 'thought', text: 'new', placement: null, style: null, tail: null }])
    expect(panel.dialogue[0].id).not.toBe(p.dialogue[0].id)
    expect(await svc.get(ctx, p.id)).toEqual(panel)
    expect(events).toEqual([{ type: 'panel.changed', projectId: ctx.id, panelId: p.id }])
    await expect(svc.update(ctx, 'pnl_ffffffffff', { shot: 'wide' }, USER)).rejects.toBeInstanceOf(EntityNotFoundError)
  })

  it('lets a line without placement inherit the stored placement at its index, and a new line start automatic', async () => {
    const { svc, epi, ctx } = await setup()
    const placed = { x: 0.3, y: 0.6 }
    const other = { x: 0.7, y: 0.2 }
    const p = (
      await svc.create(
        ctx,
        draft(epi.id, {
          dialogue: [
            { speakerId: null, kind: 'narration', text: 'one', placement: placed },
            { speakerId: null, kind: 'narration', text: 'two', placement: null },
            { speakerId: null, kind: 'narration', text: 'three', placement: other }
          ]
        }),
        USER
      )
    ).panel
    const lines = (await svc.update(
      ctx,
      p.id,
      { dialogue: [{ speakerId: null, kind: 'narration', text: 'ONE' }, { speakerId: null, kind: 'narration', text: 'TWO' }, { speakerId: null, kind: 'speech', text: 'THREE' }, { speakerId: null, kind: 'narration', text: 'four' }] },
      USER
    )).panel.dialogue
    expect(lines.map((d) => d.text)).toEqual(['ONE', 'TWO', 'THREE', 'four'])
    expect(lines.map((d) => d.placement)).toEqual([placed, null, other, null])
    expect((await svc.get(ctx, p.id)).dialogue.map((d) => d.placement)).toEqual([placed, null, other, null])
  })

  it("keeps a line's style and tail when an agent rewords it", async () => {
    const { svc, epi, ctx } = await setup()
    const style = { fill: '#ff0000' }
    const tail = { x: 0.2, y: 0.9 }
    const p = (await svc.create(ctx, draft(epi.id, { dialogue: [{ speakerId: null, kind: 'speech', text: 'Old', style, tail }] }), USER)).panel
    const { panel } = await svc.update(ctx, p.id, { dialogue: [{ speakerId: null, kind: 'speech', text: 'New' }] }, USER)
    expect(panel.dialogue[0]).toMatchObject({ text: 'New', style, tail })
  })

  it('clears them on an explicit null', async () => {
    const { svc, epi, ctx } = await setup()
    const p = (await svc.create(ctx, draft(epi.id, { dialogue: [{ speakerId: null, kind: 'speech', text: 'Old', style: { fill: '#ff0000' }, tail: { x: 0.2, y: 0.9 } }] }), USER)).panel
    const { panel } = await svc.update(ctx, p.id, { dialogue: [{ speakerId: null, kind: 'speech', text: 'New', style: null, tail: null }] }, USER)
    expect(panel.dialogue[0]).toMatchObject({ style: null, tail: null })
  })

  it('gives a created line no look', async () => {
    const { svc, epi, ctx } = await setup()
    const p = (await svc.create(ctx, draft(epi.id, { dialogue: [{ speakerId: null, kind: 'speech', text: 'Bare' }] }), USER)).panel
    expect(p.dialogue[0]).toMatchObject({ style: null, tail: null })
  })

  it('clears a placement on an explicit null and sets one on an explicit value', async () => {
    const { svc, epi, ctx } = await setup()
    const p = (await svc.create(ctx, draft(epi.id, { dialogue: [{ speakerId: null, kind: 'narration', text: 'one', placement: { x: 0.3, y: 0.6 } }, { speakerId: null, kind: 'narration', text: 'two' }] }), USER)).panel
    const { panel } = await svc.update(
      ctx,
      p.id,
      { dialogue: [{ speakerId: null, kind: 'narration', text: 'one', placement: null }, { speakerId: null, kind: 'narration', text: 'two', placement: { x: 0.9, y: 0.1 } }] },
      USER
    )
    expect(panel.dialogue.map((d) => d.placement)).toEqual([null, { x: 0.9, y: 0.1 }])
  })

  it('keeps the placements when the patch has no dialogue', async () => {
    const { svc, epi, ctx } = await setup()
    const p = (await svc.create(ctx, draft(epi.id, { dialogue: [{ speakerId: null, kind: 'narration', text: 'one', placement: { x: 0.3, y: 0.6 } }] }), USER)).panel
    const { panel } = await svc.update(ctx, p.id, { shot: 'wide' }, USER)
    expect(panel.dialogue).toEqual(p.dialogue)
  })

  it('changes the dialogue alone without adding a version or moving the current one', async () => {
    const { svc, epi, ctx } = await setup()
    const p = (await svc.create(ctx, draft(epi.id), USER)).panel
    const v = await svc.generate(ctx, p.id)
    const { panel } = await svc.update(ctx, p.id, { dialogue: [{ speakerId: null, kind: 'narration', text: 'Night.', placement: { x: 0.5, y: 0.5 } }] }, USER)
    expect(panel.versions).toHaveLength(1)
    expect(panel.currentVersionId).toBe(v.id)
  })

  it('changes the layout alone without touching the image history', async () => {
    const { svc, epi, ctx } = await setup()
    const p = (await svc.create(ctx, draft(epi.id), USER)).panel
    const v = await svc.generate(ctx, p.id)
    const { panel } = await svc.update(ctx, p.id, { gapAfter: 'long', frame: 'borderless' }, USER)
    expect(panel).toMatchObject({ gapAfter: 'long', frame: 'borderless', beside: false })
    expect(panel.currentVersionId).toBe(v.id)
    expect(panel.versions).toHaveLength(1)
  })

  it('stores a slanted cut, keeps it through other frames, and clears it with null', async () => {
    const { svc, epi, ctx } = await setup()
    const p = (await svc.create(ctx, draft(epi.id), USER)).panel
    expect(p.cut).toBeNull()
    expect((await svc.update(ctx, p.id, { frame: 'slanted', cut: 'top-down' }, USER)).panel).toMatchObject({ frame: 'slanted', cut: 'top-down' })
    expect((await svc.update(ctx, p.id, { frame: 'bordered' }, USER)).panel).toMatchObject({ frame: 'bordered', cut: 'top-down' })
    expect((await svc.update(ctx, p.id, { frame: 'slanted', cut: null }, USER)).panel).toMatchObject({ frame: 'slanted', cut: null })
  })

  it('validates the merged panel and leaves the file untouched on error', async () => {
    const { svc, epi, ctx } = await setup()
    const p = (await svc.create(ctx, draft(epi.id), USER)).panel
    const before = fs.readFileSync(ctx.paths.panelFile(p.id), 'utf8')
    await expect(svc.update(ctx, p.id, { dialogue: [{ speakerId: 'chr_eeeeeeeeee', kind: 'speech', text: 'x' }] }, USER)).rejects.toMatchObject({ issues: ['Unknown speaker: chr_eeeeeeeeee'] })
    expect(fs.readFileSync(ctx.paths.panelFile(p.id), 'utf8')).toBe(before)
    await zed(ctx)
    const warned = await svc.update(ctx, p.id, { description: 'Zed arrives.' }, USER)
    expect(warned.warnings[0]).toMatch(/Mentioned but not attached: Zed/)
    expect(warned.panel.description).toBe('Zed arrives.')
    await expect(svc.update(ctx, p.id, { description: 'Zed leaves.' }, AGENT)).rejects.toBeInstanceOf(PanelValidationError)
    expect((await svc.get(ctx, p.id)).description).toBe('Zed arrives.')
  })

  it('rejects casting the same character twice', async () => {
    const { svc, epi, ctx } = await setup()
    const m = await mina(ctx)
    const p = (await svc.create(ctx, draft(epi.id, { characters: [castOf(m)] }), USER)).panel
    await expect(svc.update(ctx, p.id, { characters: [castOf(m), castOf(m, { variationId: m.varId2 })] }, USER)).rejects.toMatchObject({ issues: ['Mina is cast twice'] })
  })

  it('keeps a since-archived character editable and regenerable, but rejects archived casts that are new or changed', async () => {
    const { svc, characters, epi, ctx, calls } = await setup()
    const m = await mina(ctx)
    const z = await zed(ctx)
    const p = (await svc.create(ctx, draft(epi.id, { characters: [castOf(m)] }), USER)).panel
    await characters.archive(ctx, m.id)
    await characters.archive(ctx, z.id)

    const dialogue = await svc.update(ctx, p.id, { dialogue: [{ speakerId: m.id, kind: 'speech', text: 'Still here.' }] }, AGENT)
    expect(dialogue.panel.dialogue[0].text).toBe('Still here.')
    const acted = await svc.update(ctx, p.id, { characters: [castOf(m, { action: 'runs' })] }, AGENT)
    expect(acted.panel.characters[0].action).toBe('runs')

    await expect(svc.update(ctx, p.id, { characters: [castOf(m), castOf(z)] }, AGENT)).rejects.toMatchObject({ issues: ['Character Zed is archived'] })
    await expect(svc.update(ctx, p.id, { characters: [castOf(m, { variationId: m.varId2 })] }, AGENT)).rejects.toMatchObject({ issues: ['Character Mina is archived'] })
    await expect(svc.update(ctx, p.id, { characters: [castOf(m), castOf(m, { variationId: m.varId2 })] }, AGENT)).rejects.toMatchObject({ issues: ['Character Mina is archived'] })
    await expect(svc.create(ctx, draft(epi.id, { characters: [castOf(m)] }), AGENT)).rejects.toMatchObject({ issues: ['Character Mina is archived'] })

    const v = await svc.generate(ctx, p.id)
    expect(v.status).toBe('ready')
    expect(v.referenceImagePaths).toEqual([m.imagePath])
    expect(calls).toHaveLength(1)
  })

  it('accepts an update of a panel whose unchanged cast variation later went failed, but still checks new or changed entries', async () => {
    const { svc, characters, epi, ctx } = await setup()
    const m = await mina(ctx)
    const p = (await svc.create(ctx, draft(epi.id, { characters: [castOf(m)] }), AGENT)).panel
    // Mina's base regeneration fails (the old image path is kept, as CharacterService does); her outfit never worked.
    const stored = await characters.get(ctx, m.id)
    await writeJsonAtomic(ctx.paths.characterFile(m.id), { ...stored, variations: stored.variations.map((v) => ({ ...v, status: 'failed', error: 'boom' })) })

    const dialogue = await svc.update(ctx, p.id, { dialogue: [{ speakerId: m.id, kind: 'speech', text: 'Still here.' }] }, AGENT)
    expect(dialogue.panel.dialogue[0].text).toBe('Still here.')
    const acted = await svc.update(ctx, p.id, { characters: [castOf(m, { action: 'runs' })] }, AGENT)
    expect(acted.panel.characters[0].action).toBe('runs')

    await expect(svc.update(ctx, p.id, { characters: [castOf(m, { variationId: m.varId2 })] }, AGENT)).rejects.toMatchObject({ issues: ['Variation "Outfit" of Mina has no ready reference image'] })
    await expect(svc.update(ctx, p.id, { characters: [castOf(m), castOf(m, { variationId: m.varId2 })] }, AGENT)).rejects.toMatchObject({
      issues: ['Mina is cast twice', 'Variation "Outfit" of Mina has no ready reference image']
    })
    expect((await svc.get(ctx, p.id)).characters.map((c) => c.variationId)).toEqual([m.varId])
  })

  it('update grandfathers an unchanged cast entry whose sheet failed its check', async () => {
    const { svc, characters, epi, ctx } = await setup()
    const m = await mina(ctx)
    const p = (await svc.create(ctx, draft(epi.id, { characters: [castOf(m)] }), AGENT)).panel
    const stored = await characters.get(ctx, m.id)
    const bad = { passed: false, issues: ['hair is black'], skipped: false }
    await writeJsonAtomic(ctx.paths.characterFile(m.id), { ...stored, variations: stored.variations.map((v) => ({ ...v, check: bad })) })
    const STRICT = { strictMentions: true, strictSheets: true }

    expect((await svc.update(ctx, p.id, { description: 'Mina waits.' }, STRICT)).panel.description).toBe('Mina waits.')
    await expect(svc.update(ctx, p.id, { characters: [castOf(m, { variationId: m.varId2 })] }, STRICT)).rejects.toMatchObject({
      issues: ['Variation "Outfit" of Mina failed its sheet check: hair is black. Regenerate it or ask the user.']
    })
  })

  it('update grandfathers an unchanged item entry whose sheet failed its check', async () => {
    const { svc, items, epi, ctx } = await setup()
    const b = await blaster(ctx)
    const p = (await svc.create(ctx, draft(epi.id, { items: [itemOf(b)] }), AGENT)).panel
    const stored = await items.get(ctx, b.id)
    const bad = { passed: false, issues: ['wrong barrel'], skipped: false }
    await writeJsonAtomic(ctx.paths.itemFile(b.id), { ...stored, usages: stored.usages.map((u) => ({ ...u, check: bad })) })
    const STRICT = { strictMentions: true, strictSheets: true }

    expect((await svc.update(ctx, p.id, { description: 'A door opens.' }, STRICT)).panel.description).toBe('A door opens.')
    await expect(svc.update(ctx, p.id, { items: [itemOf(b, { usageId: b.useId2 })] }, STRICT)).rejects.toMatchObject({
      issues: ['Usage "Charged" of Kestrel blaster failed its sheet check: wrong barrel. Regenerate it or ask the user.']
    })
  })

  it('keeps warning a person about an unchanged cast entry whose sheet failed its check, on every save', async () => {
    const { svc, characters, epi, ctx } = await setup()
    const m = await mina(ctx)
    const p = (await svc.create(ctx, draft(epi.id, { characters: [castOf(m)] }), USER)).panel
    const stored = await characters.get(ctx, m.id)
    const bad = { passed: false, issues: ['hair is black'], skipped: false }
    await writeJsonAtomic(ctx.paths.characterFile(m.id), { ...stored, variations: stored.variations.map((v) => ({ ...v, check: bad })) })

    for (const description of ['Mina waits.', 'Mina still waits.']) {
      const { panel, warnings } = await svc.update(ctx, p.id, { description }, USER)
      expect(panel.description).toBe(description)
      expect(warnings).toEqual([expect.stringContaining('failed its sheet check: hair is black')])
    }
  })

  it('keeps warning a person about an unchanged item entry whose sheet failed its check, on every save', async () => {
    const { svc, items, epi, ctx } = await setup()
    const b = await blaster(ctx)
    const p = (await svc.create(ctx, draft(epi.id, { items: [itemOf(b)] }), USER)).panel
    const stored = await items.get(ctx, b.id)
    const bad = { passed: false, issues: ['wrong barrel'], skipped: false }
    await writeJsonAtomic(ctx.paths.itemFile(b.id), { ...stored, usages: stored.usages.map((u) => ({ ...u, check: bad })) })

    for (const description of ['A door opens.', 'A door stays open.']) {
      const { panel, warnings } = await svc.update(ctx, p.id, { description }, USER)
      expect(panel.description).toBe(description)
      expect(warnings).toEqual([expect.stringContaining('failed its sheet check: wrong barrel')])
    }
  })

  it('still reports an unknown character or foreign variation in an unchanged cast entry', async () => {
    const { svc, episodes, epi, ctx } = await setup()
    const m = await mina(ctx)
    await plant(ctx, episodes, makePanel({ id: 'pnl_8888888888', episodeId: epi.id, characters: [{ characterId: 'chr_ffffffffff', variationId: 'var_ffffffffff' }] }))
    await plant(ctx, episodes, makePanel({ id: 'pnl_9999999999', episodeId: epi.id, characters: [{ characterId: m.id, variationId: 'var_ffffffffff' }] }))
    const dialogue = [{ speakerId: null, kind: 'narration' as const, text: 'x' }]
    await expect(svc.update(ctx, 'pnl_8888888888', { dialogue }, USER)).rejects.toMatchObject({ issues: ['Unknown character: chr_ffffffffff'] })
    await expect(svc.update(ctx, 'pnl_9999999999', { dialogue }, USER)).rejects.toMatchObject({ issues: ['Variation var_ffffffffff does not belong to Mina'] })
  })
})

describe('PanelService generate', () => {
  it('uses the previous ready panel as a reference and becomes current', async () => {
    const { svc, epi, ctx, calls } = await setup()
    const m = await mina(ctx)
    const p1 = (await svc.create(ctx, draft(epi.id, { characters: [castOf(m)] }), USER)).panel
    const p2 = (await svc.create(ctx, draft(epi.id, { characters: [castOf(m)] }), USER)).panel
    const v1 = await svc.generate(ctx, p1.id)
    const v2 = await svc.generate(ctx, p2.id)
    expect(v1.prompt).not.toContain('[CONTINUITY]')
    expect(v1.referenceImagePaths).toEqual([m.imagePath])
    expect(v2.referenceImagePaths).toContain(v1.imagePath)
    expect(v2.referenceImagePaths).toEqual([m.imagePath, v1.imagePath])
    expect(v2.prompt).toContain('[CONTINUITY]')
    expect((await svc.get(ctx, p2.id)).currentVersionId).toBe(v2.id)
    expect((await svc.get(ctx, p1.id)).currentVersionId).toBe(v1.id)
    expect(calls[1].req.references.map((r) => r.label)).toEqual(['Mina', 'previous panel'])
    expect(calls[1].req.prompt).toBe(v2.prompt)
    expect(calls[1].req.aspect).toBe('2:3')
  })

  it('records what the panel showed when the draw began', async () => {
    const { svc, epi, ctx } = await setup()
    const m = await mina(ctx)
    const p = (await svc.create(ctx, draft(epi.id, { aspect: '1:3', characters: [castOf(m)] }), USER)).panel
    const v = await svc.generate(ctx, p.id)
    expect(v.drawnFrom).toEqual(visualFields(p))
    expect((await svc.get(ctx, p.id)).versions[0].drawnFrom).toEqual(visualFields(p))
    // The panel changes after the draw: the next version records the new state, the old one keeps its own.
    const changed = (await svc.update(ctx, p.id, { description: 'A different door.', shot: 'wide' }, USER)).panel
    const v2 = await svc.generate(ctx, p.id)
    expect(v2.drawnFrom).toEqual(visualFields(changed))
    expect((await svc.get(ctx, p.id)).versions[0].drawnFrom).toEqual(visualFields(p))
  })

  it('records what the panel showed on a failed draw too', async () => {
    const { svc, epi, ctx, behavior } = await setup()
    behavior.generate = async () => {
      throw new Error('boom')
    }
    const p = (await svc.create(ctx, draft(epi.id), USER)).panel
    const v = await svc.generate(ctx, p.id)
    expect(v).toMatchObject({ status: 'failed', drawnFrom: visualFields(p) })
  })

  it('draws a tall panel at 9:16', async () => {
    const { svc, epi, ctx, calls } = await setup()
    const p = (await svc.create(ctx, draft(epi.id, { aspect: '1:3' }), USER)).panel
    await svc.generate(ctx, p.id)
    expect(calls[0].req.aspect).toBe('9:16')
    expect((await svc.get(ctx, p.id)).aspect).toBe('1:3')
  })

  it('records a complete version: every field set, image saved under the panel folder', async () => {
    const { svc, epi, ctx, behavior } = await setup()
    behavior.generate = async () => ({ mime: 'image/jpeg', data: PNG })
    const p = (await svc.create(ctx, draft(epi.id), USER)).panel
    const v = await svc.generate(ctx, p.id)
    expect(Object.keys(v).sort()).toEqual(VERSION_KEYS)
    expect(v).toMatchObject({ source: 'generate', status: 'ready', error: null, instruction: null, parentVersionId: null, check: null, referenceImagePaths: [] })
    expect(v.id).toMatch(/^ver_[0-9a-f]{10}$/)
    expect(v.imagePath).toBe(`panels/${p.id}/${v.id}.jpg`)
    expect(fs.readFileSync(ctx.paths.resolveAsset(v.imagePath!)).equals(PNG)).toBe(true)
    const stored = await svc.get(ctx, p.id)
    expect(stored.versions).toEqual([v])
    expect(stored.currentVersionId).toBe(v.id)
  })

  it('uses no continuity when the immediately previous panel has no ready image (does not skip back)', async () => {
    const { svc, epi, ctx } = await setup()
    const p1 = (await svc.create(ctx, draft(epi.id), USER)).panel
    await svc.create(ctx, draft(epi.id), USER)
    const p3 = (await svc.create(ctx, draft(epi.id), USER)).panel
    const v1 = await svc.generate(ctx, p1.id)
    const v3 = await svc.generate(ctx, p3.id)
    expect(v3.prompt).not.toContain('[CONTINUITY]')
    expect(v3.referenceImagePaths).not.toContain(v1.imagePath)
  })

  it('with a location, continues from the last open shot of that place, and from nothing in a new place', async () => {
    const { svc, locations, epi, ctx, calls } = await setup()
    const stockroom = await placeWithoutPicture(locations, ctx, 'Stockroom')
    const street = await placeWithoutPicture(locations, ctx, 'Street', 'Mart door at frame-right.')
    const wide = (await svc.create(ctx, draft(epi.id, { shot: 'wide', location: stockroom.at() }), USER)).panel
    const low = (await svc.create(ctx, draft(epi.id, { shot: 'worms-eye', location: stockroom.at('low, from the floor') }), USER)).panel
    const next = (await svc.create(ctx, draft(epi.id, { shot: 'wide', location: stockroom.at() }), USER)).panel
    const outside = (await svc.create(ctx, draft(epi.id, { shot: 'wide', location: street.at(), continuityNotes: 'Snow on the sign.' }), USER)).panel
    expect(low.location).toEqual(stockroom.at('low, from the floor'))
    const v1 = await svc.generate(ctx, wide.id)
    await svc.generate(ctx, low.id)
    const v3 = await svc.generate(ctx, next.id)
    expect(v3.referenceImagePaths).toEqual([v1.imagePath])
    expect(calls[2].req.references.map((r) => r.label)).toEqual(['earlier panel in the same place'])
    expect(v3.prompt).toContain('[CONTINUITY] Same place as an earlier panel (reference image 1).')
    const v4 = await svc.generate(ctx, outside.id)
    expect(v4.referenceImagePaths).toEqual([])
    expect(v4.prompt.split('\n').at(-1)).toBe('[CONTINUITY] Snow on the sign.')
    expect(v4.prompt).toContain('[LOCATION] Street (no reference image): Mart door at frame-right. Camera: its main angle')
  })

  it('keeps a location through an update that does not name it, and clears it with null', async () => {
    const { svc, locations, epi, ctx } = await setup()
    const stockroom = await placeWithoutPicture(locations, ctx, 'Stockroom')
    const p = (await svc.create(ctx, draft(epi.id, { location: stockroom.at() }), USER)).panel
    expect((await svc.update(ctx, p.id, { description: 'Snow blows in.' }, USER)).panel.location).toEqual(stockroom.at())
    expect((await svc.update(ctx, p.id, { location: stockroom.at('reverse') }, USER)).panel.location).toEqual(stockroom.at('reverse'))
    expect((await svc.update(ctx, p.id, { location: null }, USER)).panel.location).toBeNull()
    expect((await svc.create(ctx, draft(epi.id), USER)).panel.location).toBeNull()
  })

  it('refuses an unknown location or state, and an archived one only when it is new to the panel', async () => {
    const { svc, locations, epi, ctx } = await setup()
    const stockroom = await placeWithoutPicture(locations, ctx, 'Stockroom')
    await expect(svc.create(ctx, draft(epi.id, { location: { locationId: 'loc_0000000000', stateId: 'lst_0000000000', camera: 'main' } }), USER)).rejects.toThrow('Unknown location: loc_0000000000')
    await expect(svc.create(ctx, draft(epi.id, { location: { ...stockroom.at(), stateId: 'lst_0000000000' } }), USER)).rejects.toThrow('State lst_0000000000 does not belong to Stockroom')
    const { panel, warnings } = await svc.create(ctx, draft(epi.id, { location: stockroom.at() }), USER)
    expect(warnings).toContain('Stockroom has no ready picture yet: the panel is drawn from its layout in words only')
    await locations.archive(ctx, stockroom.location.id)
    expect((await svc.update(ctx, panel.id, { description: 'Still here.' }, USER)).panel.location).toEqual(stockroom.at())
    await expect(svc.create(ctx, draft(epi.id, { location: stockroom.at() }), USER)).rejects.toThrow('Location Stockroom is archived')
    expect(await svc.panelsUsingLocation(ctx, stockroom.location.id)).toEqual([panel.id])
    expect(await svc.panelsUsingLocationState(ctx, stockroom.location.states[0].id)).toEqual([panel.id])
  })

  it("sends the location's picture right after the cast, and an edit leaves it out", async () => {
    const { svc, locations, epi, ctx, calls } = await setup()
    const created = await locations.create(ctx, { name: 'Stockroom', layout: 'Back door at frame-left.' }, 'user')
    const base = await locations.generateStateImage(ctx, created.id, created.states[0].id)
    expect(base.status).toBe('ready')
    const night = await locations.addState(ctx, created.id, { name: 'Night', delta: 'only embers glowing' }, 'user', { generate: false })
    const p = (await svc.create(ctx, draft(epi.id, { location: { locationId: created.id, stateId: night.id, camera: 'reverse' } }), USER)).panel
    const v = await svc.generate(ctx, p.id)
    // A state with no picture of its own is drawn from the base picture.
    expect(v.referenceImagePaths).toEqual([base.imagePath])
    expect(calls.at(-1)!.req.references.map((r) => r.label)).toEqual(['Stockroom (the empty place, main camera angle)'])
    expect(v.prompt).toContain(
      '[LOCATION] Stockroom (reference image 1): Back door at frame-left. State: Night — only embers glowing. Camera: reverse angle, facing the other way, so the landmarks the layout puts on frame-left are on frame-right and the other way round.'
    )
    expect(v.drawnFrom?.location).toEqual(p.location)
    const edited = await svc.editImage(ctx, p.id, 'Add snow')
    expect(edited.referenceImagePaths).toEqual([])
  })

  it('references the previous panel’s current ready version, not its latest failed attempt', async () => {
    const { svc, epi, ctx, behavior } = await setup()
    const p1 = (await svc.create(ctx, draft(epi.id), USER)).panel
    const p2 = (await svc.create(ctx, draft(epi.id), USER)).panel
    const v1 = await svc.generate(ctx, p1.id)
    behavior.generate = async () => {
      throw new ProviderError('unknown', 'boom')
    }
    expect((await svc.generate(ctx, p1.id)).status).toBe('failed')
    behavior.generate = async () => ({ mime: 'image/png', data: nextPng() })
    const v2 = await svc.generate(ctx, p2.id)
    expect(v2.referenceImagePaths).toEqual([v1.imagePath])
  })

  it('caps references by the image role’s limit', async () => {
    const { svc, epi, ctx, maxRefs, roles } = await setup()
    const m = await mina(ctx)
    maxRefs.image = 1
    const p1 = (await svc.create(ctx, draft(epi.id), USER)).panel
    const p2 = (await svc.create(ctx, draft(epi.id, { characters: [castOf(m)] }), USER)).panel
    await svc.generate(ctx, p1.id)
    const v2 = await svc.generate(ctx, p2.id)
    expect(roles).toContain('image')
    expect(v2.referenceImagePaths).toEqual([m.imagePath])
    expect(v2.prompt).toContain('(no reference image)')
  })

  it('appends extraInstruction as a [FIX] line', async () => {
    const { svc, epi, ctx, calls } = await setup()
    const p = (await svc.create(ctx, draft(epi.id), USER)).panel
    const plain = await svc.generate(ctx, p.id)
    const fixed = await svc.generate(ctx, p.id, { extraInstruction: 'Fix these consistency issues: wrong hair' })
    expect(fixed.prompt).toBe(`${plain.prompt}\n[FIX] Fix these consistency issues: wrong hair`)
    expect(calls[1].req.prompt).toBe(fixed.prompt)
    const blank = await svc.generate(ctx, p.id, { extraInstruction: '  ' })
    expect(blank.prompt).toBe(plain.prompt)
  })

  it('a failed generation keeps the previous good version current', async () => {
    const { svc, epi, ctx, behavior, events } = await setup()
    const p = (await svc.create(ctx, draft(epi.id), USER)).panel
    const v1 = await svc.generate(ctx, p.id)
    behavior.generate = async () => {
      throw new ProviderError('unknown', 'boom')
    }
    events.length = 0
    const v2 = await svc.generate(ctx, p.id)
    expect(v2).toMatchObject({ status: 'failed', error: 'boom', imagePath: null, source: 'generate' })
    expect(Object.keys(v2).sort()).toEqual(VERSION_KEYS)
    const stored = await svc.get(ctx, p.id)
    expect(stored.currentVersionId).toBe(v1.id)
    expect(stored.versions.map((v) => [v.id, v.status])).toEqual([[v1.id, 'ready'], [v2.id, 'failed']])
    expect(stored.versions[1].error).toBe('boom')
    expect(fs.existsSync(ctx.paths.resolveAsset(v1.imagePath!))).toBe(true)
    expect(panelImages(ctx, p.id)).toEqual([`${v1.id}.png`])
    expect(events.filter((e) => e.type === 'panel.changed').length).toBeGreaterThan(0)
  })

  it('shows a pending version while generating and does not hold the panel lock across the image call', async () => {
    const { svc, epi, ctx, behavior } = await setup()
    let release!: () => void
    const gate = new Promise<void>((r) => {
      release = r
    })
    let started!: () => void
    const hasStarted = new Promise<void>((r) => {
      started = r
    })
    behavior.generate = async () => {
      started() // the provider only runs after the pending version has been appended
      await gate
      return { mime: 'image/png', data: PNG }
    }
    const p = (await svc.create(ctx, draft(epi.id), USER)).panel
    const running = svc.generate(ctx, p.id)
    await hasStarted
    const during = await svc.get(ctx, p.id)
    expect(during.versions).toHaveLength(1)
    expect(during.versions[0]).toMatchObject({ status: 'pending', error: null, imagePath: null })
    expect(during.versions[0].prompt).toContain('[ACTION] A door opens.')
    expect(during.currentVersionId).toBeNull()
    await svc.update(ctx, p.id, { description: 'Edited meanwhile' }, USER)
    release()
    expect((await running).status).toBe('ready')
    expect(await svc.get(ctx, p.id)).toMatchObject({ description: 'Edited meanwhile', versions: [{ status: 'ready' }] })
  })

  it('an unknown or foreign variation becomes a failed version without calling the model', async () => {
    const { svc, episodes, epi, ctx, calls } = await setup()
    const m = await mina(ctx)
    await plant(ctx, episodes, makePanel({ id: 'pnl_1111111111', episodeId: epi.id, characters: [{ characterId: 'chr_ffffffffff', variationId: 'var_ffffffffff' }] }))
    await plant(ctx, episodes, makePanel({ id: 'pnl_2222222222', episodeId: epi.id, characters: [{ characterId: m.id, variationId: 'var_ffffffffff' }] }))
    const unknown = await svc.generate(ctx, 'pnl_1111111111')
    expect(unknown).toMatchObject({ status: 'failed', error: 'Unknown character: chr_ffffffffff', imagePath: null, prompt: '', referenceImagePaths: [] })
    expect(Object.keys(unknown).sort()).toEqual(VERSION_KEYS)
    const foreign = await svc.generate(ctx, 'pnl_2222222222')
    expect(foreign).toMatchObject({ status: 'failed', error: 'Variation var_ffffffffff does not belong to Mina' })
    expect(calls).toEqual([])
    const stored = await svc.get(ctx, 'pnl_1111111111')
    expect(stored.versions).toEqual([unknown])
    expect(stored.currentVersionId).toBeNull()
  })

  it('a missing image model becomes a failed version, not a throw', async () => {
    const { svc, epi, ctx, noModel, calls } = await setup()
    const p = (await svc.create(ctx, draft(epi.id), USER)).panel
    const ok = await svc.generate(ctx, p.id)
    noModel.add('image')
    const out = await svc.generate(ctx, p.id)
    expect(out).toMatchObject({ status: 'failed', error: "No model assigned to role 'image'. Open Settings → Models." })
    expect(calls).toHaveLength(1)
    expect((await svc.get(ctx, p.id)).currentVersionId).toBe(ok.id)
  })

  it('an aborted generation ends failed Cancelled and passes the signal through', async () => {
    const { svc, epi, ctx, behavior } = await setup()
    let started!: () => void
    const hasStarted = new Promise<void>((r) => {
      started = r
    })
    behavior.generate = (req) =>
      new Promise((_, reject) => {
        req.signal.addEventListener('abort', () => reject(req.signal.reason))
        started()
      })
    const p = (await svc.create(ctx, draft(epi.id), USER)).panel
    const ac = new AbortController()
    const running = svc.generate(ctx, p.id, { signal: ac.signal })
    await hasStarted
    ac.abort()
    expect(await running).toMatchObject({ status: 'failed', error: 'Cancelled' })
    expect((await svc.get(ctx, p.id)).versions[0]).toMatchObject({ status: 'failed', error: 'Cancelled' })
  })

  it('two concurrent generations on one panel are both recorded and the last to finish becomes current', async () => {
    const { svc, epi, ctx, behavior } = await setup()
    const p = (await svc.create(ctx, draft(epi.id), USER)).panel
    let release!: () => void
    const gate = new Promise<void>((r) => {
      release = r
    })
    let firstStarted!: () => void
    const hasStarted = new Promise<void>((r) => {
      firstStarted = r
    })
    let calls = 0
    behavior.generate = async () => {
      if (++calls === 1) {
        firstStarted()
        await gate
      }
      return { mime: 'image/png', data: nextPng() }
    }
    const first = svc.generate(ctx, p.id)
    await hasStarted
    const second = await svc.generate(ctx, p.id)
    const mid = await svc.get(ctx, p.id)
    expect(mid.versions.map((v) => v.status)).toEqual(['pending', 'ready'])
    expect(mid.currentVersionId).toBe(second.id)
    release()
    const firstDone = await first
    const stored = await svc.get(ctx, p.id)
    expect(firstDone.id).not.toBe(second.id)
    expect(stored.versions.map((v) => [v.id, v.status])).toEqual([[firstDone.id, 'ready'], [second.id, 'ready']])
    expect(stored.currentVersionId).toBe(firstDone.id)
    expect(panelImages(ctx, p.id).sort()).toEqual([`${firstDone.id}.png`, `${second.id}.png`].sort())
  })

  it('generations started together all land in the history with consistent state', async () => {
    const { svc, epi, ctx } = await setup()
    const p = (await svc.create(ctx, draft(epi.id), USER)).panel
    const out = await Promise.all([svc.generate(ctx, p.id), svc.generate(ctx, p.id), svc.generate(ctx, p.id)])
    const stored = await svc.get(ctx, p.id)
    expect(stored.versions.map((v) => v.id).sort()).toEqual(out.map((v) => v.id).sort())
    expect(stored.versions.every((v) => v.status === 'ready' && v.imagePath && fs.existsSync(ctx.paths.resolveAsset(v.imagePath)))).toBe(true)
    expect(out.map((v) => v.id)).toContain(stored.currentVersionId)
    expect(panelImages(ctx, p.id)).toHaveLength(3)
  })

  it('throws only for an unknown panel', async () => {
    const { svc, ctx } = await setup()
    await expect(svc.generate(ctx, 'pnl_ffffffffff')).rejects.toBeInstanceOf(EntityNotFoundError)
  })
})


describe('PanelService generate with a vision consistency check', () => {
  /** A panel with Mina in the cast, ready to generate. */
  async function withPanel(opts: { vision?: boolean; visionTimeoutMs?: number } = { vision: true }) {
    const t = await setup(opts)
    const m = await mina(t.ctx)
    const p = (await t.svc.create(t.ctx, draft(t.epi.id, { characters: [castOf(m)] }), USER)).panel
    return { ...t, m, p }
  }

  it('retries once with fix instructions and keeps history', async () => {
    const { svc, ctx, p, m, vision, calls } = await withPanel()
    vision.replies.push(fail('Mina hair is black'), PASS)
    const v = await svc.generate(ctx, p.id)
    const panel = await svc.get(ctx, p.id)
    expect(panel.versions).toHaveLength(2)
    expect(panel.versions[1].prompt).toContain('[FIX] Fix these consistency issues: Mina hair is black')
    expect(panel.versions[1].prompt).toBe(`${panel.versions[0].prompt}\n[FIX] Fix these consistency issues: Mina hair is black`)
    expect(panel.versions[0].prompt).not.toContain('[FIX]')
    expect(panel.currentVersionId).toBe(v.id)
    expect(v.id).toBe(panel.versions[1].id)
    expect(v.check).toMatchObject({ passed: true })
    expect(panel.versions.map((x) => x.check)).toEqual([{ passed: false, issues: ['Mina hair is black'], skipped: false }, { passed: true, issues: [], skipped: false }])
    expect(panel.versions.every((x) => x.status === 'ready')).toBe(true)
    // Every attempt keeps its own image, and the redraw sees the same references as the first draw.
    expect(panel.versions[0].imagePath).not.toBe(panel.versions[1].imagePath)
    expect(panelImages(ctx, p.id)).toHaveLength(2)
    expect(calls).toHaveLength(2)
    expect(calls[1].req.prompt).toBe(panel.versions[1].prompt)
    expect(panel.versions[1].referenceImagePaths).toEqual([m.imagePath])
    // Each draw was judged on its own image, against the references.
    expect(vision.requests).toHaveLength(2)
    const sent = (i: number) => (vision.requests[i].messages[0] as { imagePaths: string[] }).imagePaths
    expect(sent(0)).toEqual([m.imagePath, panel.versions[0].imagePath])
    expect(sent(1)).toEqual([m.imagePath, panel.versions[1].imagePath])
  })

  it('stops after consistencyRetries and keeps the last attempt', async () => {
    const { svc, ctx, p, vision, calls } = await withPanel()
    vision.replies.push(fail('first'), fail('second'), fail('third'))
    const v = await svc.generate(ctx, p.id)
    const panel = await svc.get(ctx, p.id)
    expect(panel.versions).toHaveLength(2)
    expect(calls).toHaveLength(2)
    expect(vision.requests).toHaveLength(2)
    expect(panel.currentVersionId).toBe(panel.versions[1].id)
    expect(v.id).toBe(panel.versions[1].id)
    expect(v.check).toEqual({ passed: false, issues: ['second'], skipped: false })
    expect(panel.versions[0].check).toMatchObject({ passed: false, issues: ['first'] })
    expect(panel.versions[1].check).toMatchObject({ passed: false, issues: ['second'] })
    expect(vision.replies).toEqual([fail('third')])
  })

  it('counts retries as extra attempts: 0 means one version, 2 means at most three', async () => {
    const zero = await withPanel()
    await zero.store.updateMeta(zero.ctx, { consistencyRetries: 0 })
    zero.vision.replies.push(fail('only'))
    const v0 = await zero.svc.generate(zero.ctx, zero.p.id)
    expect((await zero.svc.get(zero.ctx, zero.p.id)).versions).toHaveLength(1)
    expect(v0.check).toMatchObject({ passed: false, issues: ['only'] })
    expect(zero.vision.requests).toHaveLength(1)
    await tp?.cleanup()

    const two = await withPanel()
    await two.store.updateMeta(two.ctx, { consistencyRetries: 2 })
    two.vision.replies.push(fail('a'), fail('b'), fail('c'), fail('d'))
    const v2 = await two.svc.generate(two.ctx, two.p.id)
    const panel = await two.svc.get(two.ctx, two.p.id)
    expect(panel.versions).toHaveLength(3)
    expect(panel.currentVersionId).toBe(v2.id)
    // Each redraw is told about the latest issues only, not the ones it already got.
    expect(panel.versions.map((x) => x.prompt.split('\n[FIX] ')[1])).toEqual([undefined, 'Fix these consistency issues: a', 'Fix these consistency issues: b'])
    await tp?.cleanup()

    const early = await withPanel()
    await early.store.updateMeta(early.ctx, { consistencyRetries: 3 })
    early.vision.replies.push(fail('a'), PASS)
    await early.svc.generate(early.ctx, early.p.id)
    expect((await early.svc.get(early.ctx, early.p.id)).versions).toHaveLength(2)
    expect(early.vision.requests).toHaveLength(2)
  })

  it('joins several issues with "; "', async () => {
    const { svc, ctx, p, vision } = await withPanel()
    vision.replies.push(fail('Mina hair is black', 'There is lettering on the window'), PASS)
    await svc.generate(ctx, p.id)
    expect((await svc.get(ctx, p.id)).versions[1].prompt).toContain('[FIX] Fix these consistency issues: Mina hair is black; There is lettering on the window')
  })

  it('redraws without a fix line when the checker failed the panel but named no issue', async () => {
    const { svc, ctx, p, vision } = await withPanel()
    vision.replies.push(fail(), PASS)
    await svc.generate(ctx, p.id)
    const panel = await svc.get(ctx, p.id)
    expect(panel.versions).toHaveLength(2)
    expect(panel.versions[1].prompt).toBe(panel.versions[0].prompt)
  })

  it('a first draw that passes is recorded and not redrawn', async () => {
    const { svc, ctx, p, vision, events } = await withPanel()
    events.length = 0
    const v = await svc.generate(ctx, p.id)
    const panel = await svc.get(ctx, p.id)
    expect(panel.versions).toHaveLength(1)
    expect(v.check).toEqual({ passed: true, issues: [], skipped: false })
    expect(panel.versions[0].check).toEqual({ passed: true, issues: [], skipped: false })
    expect(panel.currentVersionId).toBe(v.id)
    expect(vision.requests).toHaveLength(1)
    // pending append, image landed, check recorded
    expect(events.filter((e) => e.type === 'panel.changed')).toHaveLength(3)
  })

  it('records no check when no vision model is assigned', async () => {
    const { svc, ctx, p, vision } = await withPanel()
    vision.assigned = false
    const v = await svc.generate(ctx, p.id)
    expect(v.check).toBeNull()
    expect((await svc.get(ctx, p.id)).versions).toHaveLength(1)
    expect(vision.requests).toHaveLength(0)
  })

  it('records no check, and asks nobody, when no checker is configured', async () => {
    const { svc, ctx, p, vision } = await withPanel({ vision: false })
    const v = await svc.generate(ctx, p.id)
    expect(v.check).toBeNull()
    expect(vision.requests).toHaveLength(0)
  })

  it('each ready attempt becomes current as it lands', async () => {
    const { svc, ctx, p, vision, behavior } = await withPanel()
    const seen: { stage: string; current: string | null; statuses: string[] }[] = []
    const snap = async (stage: string): Promise<void> => {
      const panel = await svc.get(ctx, p.id)
      seen.push({ stage, current: panel.currentVersionId, statuses: panel.versions.map((v) => v.status) })
    }
    vision.replies.push(fail('x'), PASS)
    vision.onTurn = (n) => snap(`check ${n}`).then(() => undefined)
    const real = behavior.generate
    let draws = 0
    behavior.generate = async (req) => {
      if (++draws === 2) await snap('redraw')
      return real(req)
    }
    const v = await svc.generate(ctx, p.id)
    const panel = await svc.get(ctx, p.id)
    const [first, second] = panel.versions
    expect(seen).toEqual([
      { stage: 'check 1', current: first.id, statuses: ['ready'] },
      { stage: 'redraw', current: first.id, statuses: ['ready', 'pending'] },
      { stage: 'check 2', current: second.id, statuses: ['ready', 'ready'] }
    ])
    expect(v.id).toBe(second.id)
  })

  it('runs the check outside the panel lock, and records its result on top of edits made meanwhile', async () => {
    const { svc, ctx, p, vision } = await withPanel()
    vision.replies.push(fail('x'), PASS)
    vision.onTurn = async (n) => {
      // update takes the panel's file lock: it would hang here if generate held it across the vision call.
      if (n === 1) await svc.update(ctx, p.id, { description: 'Edited during the check' }, USER)
    }
    await svc.generate(ctx, p.id)
    const panel = await svc.get(ctx, p.id)
    expect(panel.description).toBe('Edited during the check')
    expect(panel.versions.map((v) => v.check?.passed)).toEqual([false, true])
    // The redraw reads the panel again, so it draws the edited description.
    expect(panel.versions[1].prompt).toContain('[ACTION] Edited during the check')
  })

  it('stops retrying when the user reverted to another version during the check, and returns that version', async () => {
    const { svc, ctx, p, vision, calls } = await withPanel()
    const first = await svc.generate(ctx, p.id) // v1: passes
    vision.replies.push(fail('Mina hair is black'), PASS)
    vision.onTurn = async (n) => {
      if (n === 2) await svc.revert(ctx, p.id, first.id) // the user goes back to v1 while v2 is being checked
    }
    const v = await svc.generate(ctx, p.id)
    const panel = await svc.get(ctx, p.id)
    expect(calls).toHaveLength(2) // no redraw on top of the user's choice
    expect(panel.versions).toHaveLength(2)
    expect(panel.currentVersionId).toBe(first.id)
    expect(v.id).toBe(first.id)
    expect(panel.versions[1].check).toMatchObject({ passed: false, issues: ['Mina hair is black'] })
  })

  it('stops retrying when the user uploaded an image during the check, and returns the upload', async () => {
    const { svc, ctx, p, vision, calls } = await withPanel()
    vision.replies.push(fail('wrong outfit'), PASS)
    let upload: PanelVersion | undefined
    vision.onTurn = async (n) => {
      if (n === 1) upload = await svc.uploadImage(ctx, p.id, PNG, 'png')
    }
    const v = await svc.generate(ctx, p.id)
    const panel = await svc.get(ctx, p.id)
    expect(calls).toHaveLength(1)
    expect(panel.currentVersionId).toBe(upload!.id)
    expect(v.id).toBe(upload!.id)
    expect(panel.versions.map((x) => x.source)).toEqual(['generate', 'upload'])
  })

  it('a redraw whose image fails keeps the first attempt current and returns it with its check', async () => {
    const { svc, ctx, p, vision, behavior } = await withPanel()
    vision.replies.push(fail('Mina hair is black'))
    const real = behavior.generate
    let draws = 0
    behavior.generate = (req) => (++draws === 2 ? Promise.reject(new ProviderError('network', 'connection reset')) : real(req))
    const v = await svc.generate(ctx, p.id)
    const panel = await svc.get(ctx, p.id)
    expect(panel.versions.map((x) => x.status)).toEqual(['ready', 'failed'])
    expect(panel.versions[1].error).toBe('connection reset')
    expect(panel.currentVersionId).toBe(panel.versions[0].id)
    expect(v.id).toBe(panel.versions[0].id)
    expect(v).toMatchObject({ status: 'ready', check: { passed: false, issues: ['Mina hair is black'] } })
    expect(vision.requests).toHaveLength(1)
  })

  it('a failed first draw is not checked and nothing is retried', async () => {
    const { svc, ctx, p, vision, behavior } = await withPanel()
    behavior.generate = () => Promise.reject(new ProviderError('network', 'down'))
    const v = await svc.generate(ctx, p.id)
    expect(v).toMatchObject({ status: 'failed', error: 'down', check: null })
    expect((await svc.get(ctx, p.id)).versions).toHaveLength(1)
    expect(vision.requests).toHaveLength(0)
  })

  it('a draw that fails before the model is called (no image model) is not checked either', async () => {
    const { svc, ctx, p, vision, noModel } = await withPanel()
    noModel.add('image')
    expect(await svc.generate(ctx, p.id)).toMatchObject({ status: 'failed', check: null })
    expect(vision.requests).toHaveLength(0)
  })

  it('does not redraw when the check could not run (the vision call failed) or could not be read', async () => {
    const down = await withPanel()
    down.vision.onTurn = () => {
      throw new Error('vision endpoint is down')
    }
    const v = await down.svc.generate(down.ctx, down.p.id)
    expect(v.check).toEqual({ passed: true, issues: ['Consistency check failed to run: vision endpoint is down'], skipped: true })
    expect((await down.svc.get(down.ctx, down.p.id)).versions).toHaveLength(1)
    expect((await down.svc.get(down.ctx, down.p.id)).versions[0].check).toEqual(v.check)
    await tp?.cleanup()

    const babble = await withPanel()
    babble.vision.replies.push('I think it looks fine!')
    const w = await babble.svc.generate(babble.ctx, babble.p.id)
    expect(w.check).toEqual({ passed: true, issues: ['Checker response could not be parsed'], skipped: true })
    expect((await babble.svc.get(babble.ctx, babble.p.id)).versions).toHaveLength(1)
  })

  it('treats a checker that throws as no check: generate still resolves with the ready version', async () => {
    const { svc, ctx, p, vision } = await withPanel()
    vi.spyOn(vision.checker, 'check').mockRejectedValue(new Error('boom'))
    const v = await svc.generate(ctx, p.id)
    expect(v).toMatchObject({ status: 'ready', check: null })
    expect((await svc.get(ctx, p.id)).versions).toHaveLength(1)
  })

  it('does not check edits or uploads', async () => {
    const { svc, ctx, p, vision } = await withPanel()
    await svc.generate(ctx, p.id)
    vision.requests.length = 0
    const edit = await svc.editImage(ctx, p.id, 'make her smile')
    const upload = await svc.uploadImage(ctx, p.id, PNG, 'png')
    expect(edit).toMatchObject({ status: 'ready', check: null })
    expect(upload.check).toBeNull()
    expect(vision.requests).toHaveLength(0)
  })

  it('records the check on the stored version and announces it', async () => {
    const { svc, ctx, p, vision, events } = await withPanel()
    vision.replies.push(fail('x'), PASS)
    await svc.generate(ctx, p.id)
    const stored = JSON.parse(fs.readFileSync(ctx.paths.panelFile(p.id), 'utf8')) as Panel
    expect(stored.versions.map((v) => v.check)).toEqual([{ passed: false, issues: ['x'], skipped: false }, { passed: true, issues: [], skipped: false }])
    expect(events.filter((e) => e.type === 'panel.changed' && e.panelId === p.id).length).toBeGreaterThanOrEqual(6)
  })

  it('ties the run signal to the checker', async () => {
    const { svc, ctx, p, vision } = await withPanel()
    const controller = new AbortController()
    await svc.generate(ctx, p.id, { signal: controller.signal })
    expect(vision.requests[0].signal.aborted).toBe(false)
    controller.abort()
    expect(vision.requests[0].signal.aborted).toBe(true)
  })

  it('a hung check times out into a skipped pass: generate resolves, the image stays current and nothing is redrawn', async () => {
    const { svc, ctx, p, vision, calls } = await withPanel({ vision: true, visionTimeoutMs: 40 })
    vision.replies.push(fail('x'), PASS)
    vision.onTurn = () => new Promise<never>(() => undefined)
    const v = await svc.generate(ctx, p.id)
    const panel = await svc.get(ctx, p.id)
    expect(v).toMatchObject({ status: 'ready', check: { passed: true, skipped: true, issues: ['Consistency check timed out after 0.04s'] } })
    expect(panel.versions).toHaveLength(1)
    expect(panel.versions[0].check).toEqual(v.check)
    expect(panel.currentVersionId).toBe(v.id)
    expect(calls).toHaveLength(1)
  })

  it('stopping the run during a hung check ends it as Cancelled, not as a timeout, and nothing is redrawn', async () => {
    const { svc, ctx, p, vision, calls } = await withPanel({ vision: true, visionTimeoutMs: 30_000 })
    const controller = new AbortController()
    vision.onTurn = () => {
      setTimeout(() => controller.abort(), 10)
      return new Promise<never>(() => undefined)
    }
    const v = await svc.generate(ctx, p.id, { signal: controller.signal })
    expect(v).toMatchObject({ status: 'ready', check: { passed: true, skipped: true, issues: ['Consistency check failed to run: Cancelled'] } })
    expect((await svc.get(ctx, p.id)).versions).toHaveLength(1)
    expect(calls).toHaveLength(1)
  })

  it('stops retrying when the run is aborted as the verdict arrives, and keeps what is recorded', async () => {
    const { svc, ctx, p, vision, calls } = await withPanel()
    const controller = new AbortController()
    // A verdict that lands together with the abort (the check itself finished): it is recorded, but nothing is redrawn.
    vi.spyOn(vision.checker, 'check').mockImplementation(async () => {
      controller.abort()
      return { passed: false, issues: ['x'], skipped: false }
    })
    const v = await svc.generate(ctx, p.id, { signal: controller.signal })
    const panel = await svc.get(ctx, p.id)
    expect(panel.versions).toHaveLength(1)
    expect(calls).toHaveLength(1)
    expect(panel.versions[0].check).toMatchObject({ passed: false, issues: ['x'] })
    expect(panel.currentVersionId).toBe(v.id)
  })

  it('a check that is cancelled mid-call is recorded as skipped and nothing is redrawn', async () => {
    const { svc, ctx, p, vision } = await withPanel()
    const controller = new AbortController()
    vision.onTurn = () => {
      controller.abort()
      throw Object.assign(new Error('The operation was aborted'), { name: 'AbortError' })
    }
    const v = await svc.generate(ctx, p.id, { signal: controller.signal })
    expect(v).toMatchObject({ status: 'ready', check: { passed: true, skipped: true, issues: ['Consistency check failed to run: Cancelled'] } })
    expect((await svc.get(ctx, p.id)).versions).toHaveLength(1)
  })

  it('does not start a check once the run was aborted while the image was landing', async () => {
    const { svc, ctx, p, vision, behavior } = await withPanel()
    const controller = new AbortController()
    behavior.generate = async () => {
      controller.abort()
      return { mime: 'image/png', data: nextPng() }
    }
    const v = await svc.generate(ctx, p.id, { signal: controller.signal })
    expect(v).toMatchObject({ status: 'ready', check: null })
    expect(vision.requests).toHaveLength(0)
    expect((await svc.get(ctx, p.id)).currentVersionId).toBe(v.id)
  })

  it('an abort during the redraw ends it as a failed Cancelled attempt and keeps the first one current', async () => {
    const { svc, ctx, p, vision, behavior } = await withPanel()
    const controller = new AbortController()
    vision.replies.push(fail('x'))
    const real = behavior.generate
    let draws = 0
    behavior.generate = (req) => {
      if (++draws === 1) return real(req)
      return new Promise((_, reject) => {
        req.signal.addEventListener('abort', () => reject(req.signal.reason))
        controller.abort()
      })
    }
    const v = await svc.generate(ctx, p.id, { signal: controller.signal })
    const panel = await svc.get(ctx, p.id)
    expect(panel.versions.map((x) => [x.status, x.error])).toEqual([['ready', null], ['failed', 'Cancelled']])
    expect(panel.currentVersionId).toBe(panel.versions[0].id)
    expect(v.id).toBe(panel.versions[0].id)
    expect(vision.requests).toHaveLength(1)
  })

  it('a panel deleted during the check ends the loop quietly: no redraw, no throw', async () => {
    const { svc, ctx, p, vision, calls } = await withPanel()
    vision.replies.push(fail('x'), PASS)
    vision.onTurn = (n) => (n === 1 ? svc.delete(ctx, p.id) : undefined)
    const v = await svc.generate(ctx, p.id)
    expect(v.status).toBe('ready')
    expect(calls).toHaveLength(1)
    await expect(svc.get(ctx, p.id)).rejects.toBeInstanceOf(EntityNotFoundError)
  })

  it('a panel that vanishes between the attempts ends the loop with what has landed', async () => {
    const { svc, ctx, p, vision } = await withPanel()
    vision.replies.push(fail('x'), PASS)
    const real = svc.get.bind(svc)
    vi.spyOn(svc, 'get').mockImplementationOnce(real).mockRejectedValueOnce(new EntityNotFoundError('panel', p.id))
    const v = await svc.generate(ctx, p.id)
    expect(v).toMatchObject({ status: 'ready', check: { passed: false, issues: ['x'] } })
    expect(vision.requests).toHaveLength(1)
  })

  it('still reports the check, and does not redraw, when it cannot be written down', async () => {
    const { svc, ctx, p, vision, calls } = await withPanel()
    vision.replies.push(fail('x'), PASS)
    vision.onTurn = () => {
      disk.failJsonWrites = 1
    }
    const v = await svc.generate(ctx, p.id)
    expect(v).toMatchObject({ status: 'ready', check: { passed: false, issues: ['x'] } })
    const panel = await svc.get(ctx, p.id)
    expect(panel.versions).toHaveLength(1)
    expect(panel.versions[0].check).toBeNull()
    expect(panel.currentVersionId).toBe(v.id)
    expect(calls).toHaveLength(1)
  })

  it('leaves a panel file that went corrupt during the check alone', async () => {
    const { svc, ctx, p, vision } = await withPanel()
    vision.replies.push(fail('x'))
    vision.onTurn = () => fs.writeFileSync(ctx.paths.panelFile(p.id), '{ not json')
    const v = await svc.generate(ctx, p.id)
    expect(v.status).toBe('ready')
    expect(fs.readFileSync(ctx.paths.panelFile(p.id), 'utf8')).toBe('{ not json')
  })

  it('checks a draw that carries an extraInstruction like any other, and redraws with the issues instead of it', async () => {
    const { svc, ctx, p, vision } = await withPanel()
    vision.replies.push(fail('x'), PASS)
    await svc.generate(ctx, p.id, { extraInstruction: 'Make it rainy' })
    const panel = await svc.get(ctx, p.id)
    expect(panel.versions[0].prompt).toContain('[FIX] Make it rainy')
    expect(panel.versions[1].prompt).toContain('[FIX] Fix these consistency issues: x')
    expect(panel.versions[1].prompt).not.toContain('Make it rainy')
  })
})

describe('PanelService recording failures', () => {
  it('records failed and removes the orphan image when the success write fails', async () => {
    const { svc, epi, ctx, behavior } = await setup()
    behavior.generate = async () => {
      disk.failJsonWrites = 1
      return { mime: 'image/png', data: PNG }
    }
    const p = (await svc.create(ctx, draft(epi.id), USER)).panel
    const out = await svc.generate(ctx, p.id)
    expect(out).toMatchObject({ status: 'failed', error: 'disk full', imagePath: null })
    const stored = await svc.get(ctx, p.id)
    expect(stored.versions).toMatchObject([{ status: 'failed', error: 'disk full', imagePath: null }])
    expect(stored.currentVersionId).toBeNull()
    expect(panelImages(ctx, p.id)).toEqual([])
  })

  it('records failed, keeps the previous version current and leaves no orphan when the image file cannot be written', async () => {
    const { svc, epi, ctx, behavior, events } = await setup()
    const p = (await svc.create(ctx, draft(epi.id), USER)).panel
    const v1 = await svc.generate(ctx, p.id)
    behavior.generate = async () => {
      disk.failFileWrites = 1
      return { mime: 'image/png', data: PNG }
    }
    events.length = 0
    const v2 = await svc.generate(ctx, p.id)
    expect(v2).toMatchObject({ status: 'failed', error: 'no space left on device', imagePath: null })
    const stored = await svc.get(ctx, p.id)
    expect(stored.versions.map((v) => [v.id, v.status])).toEqual([[v1.id, 'ready'], [v2.id, 'failed']])
    expect(stored.versions[1].error).toBe('no space left on device')
    expect(stored.currentVersionId).toBe(v1.id)
    expect(panelImages(ctx, p.id)).toEqual([`${v1.id}.png`])
    expect(fs.readdirSync(ctx.paths.panelDir(p.id)).filter((n) => n.includes('.tmp-'))).toEqual([])
    expect(events.filter((e) => e.type === 'panel.changed').length).toBeGreaterThan(0)
  })

  it('resolves failed, never throws, and leaves recoverInterrupted as the backstop when every write fails', async () => {
    const { svc, epi, ctx, behavior } = await setup()
    behavior.generate = async () => {
      disk.failJsonWrites = 2
      return { mime: 'image/png', data: PNG }
    }
    const p = (await svc.create(ctx, draft(epi.id), USER)).panel
    const out = await svc.generate(ctx, p.id)
    expect(out).toMatchObject({ status: 'failed', error: 'disk full' })
    expect(panelImages(ctx, p.id)).toEqual([])
    expect((await svc.get(ctx, p.id)).versions[0].status).toBe('pending')
    await svc.recoverInterrupted(ctx)
    expect((await svc.get(ctx, p.id)).versions[0]).toMatchObject({ status: 'failed', error: INTERRUPTED })
  })

  it('resolves failed without calling the model when the pending version cannot be saved', async () => {
    const { svc, epi, ctx, calls } = await setup()
    const p = (await svc.create(ctx, draft(epi.id), USER)).panel
    disk.failJsonWrites = 1
    const out = await svc.generate(ctx, p.id)
    expect(out).toMatchObject({ status: 'failed', error: 'disk full' })
    expect(calls).toEqual([])
    expect((await svc.get(ctx, p.id)).versions).toEqual([])
  })

  it('resolves failed and leaves a file corrupted mid-generation alone', async () => {
    const { svc, epi, ctx, behavior } = await setup()
    let file = ''
    behavior.generate = async () => {
      await fs.promises.writeFile(file, '{oops')
      return { mime: 'image/png', data: PNG }
    }
    const p = (await svc.create(ctx, draft(epi.id), USER)).panel
    file = ctx.paths.panelFile(p.id)
    const out = await svc.generate(ctx, p.id)
    expect(out.status).toBe('failed')
    expect(out.error).toMatch(/corrupt/i)
    expect(fs.readFileSync(file, 'utf8')).toBe('{oops')
    expect(panelImages(ctx, p.id)).toEqual([])
  })

  it('reports Panel was deleted, writing nothing, when the panel is deleted mid-generation', async () => {
    const { svc, epi, ctx, behavior, events } = await setup()
    let drop: () => Promise<void> = async () => undefined
    behavior.generate = async () => {
      await drop()
      return { mime: 'image/png', data: PNG }
    }
    const p = (await svc.create(ctx, draft(epi.id), USER)).panel
    drop = () => svc.delete(ctx, p.id)
    events.length = 0
    const out = await svc.generate(ctx, p.id)
    expect(out).toMatchObject({ status: 'failed', error: 'Panel was deleted' })
    expect(fs.existsSync(ctx.paths.panelFile(p.id))).toBe(false)
    expect(panelImages(ctx, p.id)).toEqual([])
    expect(fs.existsSync(ctx.paths.panelDir(p.id))).toBe(false)
  })

  it('reports Panel was deleted when the panel file vanishes before the pending version is saved', async () => {
    const { svc, epi, ctx, calls } = await setup()
    const p = (await svc.create(ctx, draft(epi.id), USER)).panel
    const real = svc.get.bind(svc)
    vi.spyOn(svc, 'get').mockImplementationOnce(async (c, id) => {
      const panel = await real(c, id)
      await fs.promises.rm(c.paths.panelFile(id))
      return panel
    })
    expect(await svc.generate(ctx, p.id)).toMatchObject({ status: 'failed', error: 'Panel was deleted' })
    expect(calls).toEqual([])
  })
})

describe('PanelService editImage', () => {
  it('creates a child version from the current image through the imageEdit role', async () => {
    const { svc, epi, ctx, calls, roles, behavior } = await setup()
    const m = await mina(ctx)
    const p = (await svc.create(ctx, draft(epi.id, { characters: [castOf(m)] }), USER)).panel
    const v1 = await svc.generate(ctx, p.id)
    roles.length = 0
    behavior.edit = async () => ({ mime: 'image/webp', data: PNG })
    const v2 = await svc.editImage(ctx, p.id, 'make it rain')
    expect(v2).toMatchObject({ source: 'edit', status: 'ready', parentVersionId: v1.id, instruction: 'make it rain', error: null, check: null, referenceImagePaths: [m.imagePath] })
    expect(Object.keys(v2).sort()).toEqual(VERSION_KEYS)
    expect(v2.drawnFrom).toEqual(visualFields(p))
    expect(v2.prompt).toContain('Edit the first image: make it rain')
    expect(v2.prompt).toContain('Mina: Slim build')
    expect(v2.imagePath).toBe(`panels/${p.id}/${v2.id}.webp`)
    expect(roles).toContain('imageEdit')
    expect(roles).not.toContain('image')
    const call = calls.find((c) => c.fn === 'edit')!
    expect((call.req as ImageEditRequest).source.data.equals(fs.readFileSync(ctx.paths.resolveAsset(v1.imagePath!)))).toBe(true)
    expect(call.req.references.map((r) => r.label)).toEqual(['Mina'])
    expect(call.req.prompt).toBe(v2.prompt)
    const stored = await svc.get(ctx, p.id)
    expect(stored.currentVersionId).toBe(v2.id)
    expect(stored.versions.map((v) => v.id)).toEqual([v1.id, v2.id])
  })

  it('a failed edit keeps the previous version current', async () => {
    const { svc, epi, ctx, behavior } = await setup()
    const p = (await svc.create(ctx, draft(epi.id), USER)).panel
    const v1 = await svc.generate(ctx, p.id)
    behavior.edit = async () => {
      throw new ProviderError('rate_limit', 'slow down')
    }
    const v2 = await svc.editImage(ctx, p.id, 'x')
    expect(v2).toMatchObject({ status: 'failed', error: 'slow down', source: 'edit', parentVersionId: v1.id, instruction: 'x' })
    expect((await svc.get(ctx, p.id)).currentVersionId).toBe(v1.id)
  })

  it('with no ready image, records a failed version without calling the model', async () => {
    const { svc, epi, ctx, calls } = await setup()
    const p = (await svc.create(ctx, draft(epi.id), USER)).panel
    const out = await svc.editImage(ctx, p.id, 'make it rain')
    expect(out).toMatchObject({ status: 'failed', error: 'No ready image to edit', source: 'edit', parentVersionId: null, instruction: 'make it rain' })
    expect(calls).toEqual([])
    expect((await svc.get(ctx, p.id)).versions).toEqual([out])
  })

  it('a missing imageEdit model becomes a failed version', async () => {
    const { svc, epi, ctx, noModel, calls } = await setup()
    const p = (await svc.create(ctx, draft(epi.id), USER)).panel
    const v1 = await svc.generate(ctx, p.id)
    noModel.add('imageEdit')
    const out = await svc.editImage(ctx, p.id, 'x')
    expect(out).toMatchObject({ status: 'failed', error: "No model assigned to role 'imageEdit'. Open Settings → Models.", parentVersionId: v1.id })
    expect(calls.filter((c) => c.fn === 'edit')).toEqual([])
    expect((await svc.get(ctx, p.id)).currentVersionId).toBe(v1.id)
  })

  it('an unknown character or a foreign variation becomes a failed version without calling the model', async () => {
    const { svc, episodes, epi, ctx, calls } = await setup()
    const m = await mina(ctx)
    await plantWithImage(ctx, episodes, makePanel({ id: 'pnl_3333333333', episodeId: epi.id, characters: [{ characterId: 'chr_ffffffffff', variationId: 'var_ffffffffff' }] }))
    await plantWithImage(ctx, episodes, makePanel({ id: 'pnl_4444444444', episodeId: epi.id, characters: [{ characterId: m.id, variationId: 'var_ffffffffff' }] }))
    expect(await svc.editImage(ctx, 'pnl_3333333333', 'x')).toMatchObject({ status: 'failed', error: 'Unknown character: chr_ffffffffff', parentVersionId: 'ver_0000000001' })
    expect(await svc.editImage(ctx, 'pnl_4444444444', 'x')).toMatchObject({ status: 'failed', error: 'Variation var_ffffffffff does not belong to Mina' })
    expect(calls).toEqual([])
    expect((await svc.get(ctx, 'pnl_3333333333')).currentVersionId).toBe('ver_0000000001')
  })
})

describe('PanelService items', () => {
  it('draws a panel with its item reference and [ITEMS] block', async () => {
    const { svc, epi, ctx, calls } = await setup()
    const m = await mina(ctx)
    const b = await blaster(ctx)
    const p = (await svc.create(ctx, draft(epi.id, { characters: [castOf(m)], items: [itemOf(b, { heldBy: m.id })] }), USER)).panel
    expect(p.items).toEqual([{ itemId: b.id, usageId: b.useId, heldBy: m.id, action: '' }])
    const v = await svc.generate(ctx, p.id)
    expect(v.status).toBe('ready')
    expect(v.referenceImagePaths).toEqual([m.imagePath, b.imagePath])
    expect(calls[0].req.references.map((r) => r.label)).toEqual(['Mina', 'Kestrel blaster'])
    expect(v.prompt).toContain('[ITEMS]')
    expect(v.prompt).toContain('Held by: Mina.')
  })

  it('stores no items for a draft without any', async () => {
    const { svc, epi, ctx } = await setup()
    expect((await svc.create(ctx, draft(epi.id), USER)).panel.items).toEqual([])
  })

  it('rejects create with an item usage that has no ready image, or an unknown item', async () => {
    const { svc, epi, ctx } = await setup()
    const g = await addItem(ctx, 'dddddddddd', 'Broken lamp', { ready: false })
    await expect(svc.create(ctx, draft(epi.id, { items: [itemOf(g)] }), USER)).rejects.toMatchObject({ issues: ['Usage "At rest" of Broken lamp has no ready reference image'] })
    await expect(svc.create(ctx, draft(epi.id, { items: [{ itemId: 'itm_ffffffffff', usageId: 'use_ffffffffff', heldBy: null, action: '' }] }), USER)).rejects.toMatchObject({
      issues: ['Unknown item: itm_ffffffffff']
    })
  })

  it('rejects an update that removes the holder from the cast', async () => {
    const { svc, epi, ctx } = await setup()
    const m = await mina(ctx)
    const b = await blaster(ctx)
    const p = (await svc.create(ctx, draft(epi.id, { characters: [castOf(m)], items: [itemOf(b, { heldBy: m.id })] }), USER)).panel
    await expect(svc.update(ctx, p.id, { characters: [] }, USER)).rejects.toThrow('Kestrel blaster is held by Mina, who is not in the cast')
    expect((await svc.get(ctx, p.id)).characters).toHaveLength(1)
    // A patch without items keeps the stored ones; one with items replaces them.
    expect((await svc.update(ctx, p.id, { setting: 'Roof' }, USER)).panel.items).toHaveLength(1)
    expect((await svc.update(ctx, p.id, { items: [] }, USER)).panel.items).toEqual([])
  })

  it('keeps a panel editable after its item is archived or its usage regeneration failed, but checks new or changed entries', async () => {
    const { svc, items, epi, ctx, calls } = await setup()
    const b = await blaster(ctx)
    const other = await addItem(ctx, 'eeeeeeeeee', 'Brass key')
    const p = (await svc.create(ctx, draft(epi.id, { items: [itemOf(b)] }), AGENT)).panel
    await items.archive(ctx, b.id)
    await items.archive(ctx, other.id)

    const acted = await svc.update(ctx, p.id, { items: [itemOf(b, { action: 'raised' })] }, AGENT)
    expect(acted.panel.items[0].action).toBe('raised')
    expect((await svc.update(ctx, p.id, { description: 'A door opens again.' }, AGENT)).panel.description).toBe('A door opens again.')
    await expect(svc.update(ctx, p.id, { items: [itemOf(b), itemOf(other)] }, AGENT)).rejects.toMatchObject({ issues: ['Item Brass key is archived'] })
    await expect(svc.update(ctx, p.id, { items: [itemOf(b, { usageId: b.useId2 })] }, AGENT)).rejects.toMatchObject({ issues: ['Item Kestrel blaster is archived'] })
    await expect(svc.create(ctx, draft(epi.id, { items: [itemOf(b)] }), AGENT)).rejects.toMatchObject({ issues: ['Item Kestrel blaster is archived'] })

    // The usage's regeneration fails later (the old image path is kept): still editable, and a new usage is checked.
    const stored = await items.get(ctx, b.id)
    await writeJsonAtomic(ctx.paths.itemFile(b.id), { ...stored, archived: false, usages: stored.usages.map((u) => ({ ...u, status: 'failed', error: 'boom' })) })
    expect((await svc.update(ctx, p.id, { items: [itemOf(b, { action: 'lowered' })] }, AGENT)).panel.items[0].action).toBe('lowered')
    await expect(svc.update(ctx, p.id, { items: [itemOf(b, { usageId: b.useId2 })] }, AGENT)).rejects.toMatchObject({ issues: ['Usage "Charged" of Kestrel blaster has no ready reference image'] })

    // Once the usage works again, an archived item still composes, so the panel regenerates.
    await writeJsonAtomic(ctx.paths.itemFile(b.id), { ...stored, archived: true })
    const v = await svc.generate(ctx, p.id)
    expect(v.status).toBe('ready')
    expect(v.referenceImagePaths).toEqual([b.imagePath])
    expect(calls).toHaveLength(1)
  })

  it('still reports an unknown item, a foreign usage or an absent holder in an unchanged item entry', async () => {
    const { svc, episodes, epi, ctx } = await setup()
    const b = await blaster(ctx)
    await plant(ctx, episodes, makePanel({ id: 'pnl_7777777771', episodeId: epi.id, items: [{ itemId: 'itm_ffffffffff', usageId: 'use_ffffffffff' }] }))
    await plant(ctx, episodes, makePanel({ id: 'pnl_7777777772', episodeId: epi.id, items: [{ itemId: b.id, usageId: 'use_ffffffffff' }] }))
    await plant(ctx, episodes, makePanel({ id: 'pnl_7777777773', episodeId: epi.id, items: [{ itemId: b.id, usageId: b.useId, heldBy: 'chr_ffffffffff' }] }))
    const patch = { dialogue: [{ speakerId: null, kind: 'narration' as const, text: 'x' }] }
    await expect(svc.update(ctx, 'pnl_7777777771', patch, USER)).rejects.toMatchObject({ issues: ['Unknown item: itm_ffffffffff'] })
    await expect(svc.update(ctx, 'pnl_7777777772', patch, USER)).rejects.toMatchObject({ issues: ['Usage use_ffffffffff does not belong to Kestrel blaster'] })
    await expect(svc.update(ctx, 'pnl_7777777773', patch, USER)).rejects.toMatchObject({ issues: ['Kestrel blaster is held by chr_ffffffffff, who is not in the cast'] })
  })

  it('lists panels using an item and a usage, and ItemService refuses to delete what a panel uses', async () => {
    const { svc, items, epi, ctx } = await setup()
    const b = await blaster(ctx)
    const p = (await svc.create(ctx, draft(epi.id, { items: [itemOf(b)] }), USER)).panel
    const q = (await svc.create(ctx, draft(epi.id, { items: [itemOf(b, { usageId: b.useId2 })] }), USER)).panel
    await svc.create(ctx, draft(epi.id), USER)
    expect((await svc.panelsUsingItem(ctx, b.id)).sort()).toEqual([p.id, q.id].sort())
    expect(await svc.panelsUsingItemUsage(ctx, b.useId)).toEqual([p.id])
    expect(await svc.panelsUsingItemUsage(ctx, b.useId2)).toEqual([q.id])
    expect(await svc.panelsUsingItem(ctx, 'itm_ffffffffff')).toEqual([])

    await expect(items.delete(ctx, b.id)).rejects.toBeInstanceOf(ItemInUseError)
    await expect(items.deleteUsage(ctx, b.id, b.useId2)).rejects.toBeInstanceOf(ItemInUseError)
    await svc.delete(ctx, p.id)
    await svc.delete(ctx, q.id)
    await items.delete(ctx, b.id)
  })

  it('wires the lookup in createServices: deleting an item that a panel attaches is refused', async () => {
    const s = await testServices()
    try {
      const ctx = await s.projects.create({ title: 'P' })
      const item = await s.items.create(ctx, { name: 'Kestrel blaster', appearanceLock: 'LOCK' }, 'user')
      const usage = item.usages[0]
      const rel = `items/${item.id}/${usage.id}.png`
      await writeFileAtomic(ctx.paths.resolveAsset(rel), PNG)
      await writeJsonAtomic(ctx.paths.itemFile(item.id), { ...item, usages: [{ ...usage, status: 'ready', imagePath: rel }] })
      const [episode] = await s.episodes.list(ctx)
      const { panel } = await s.panels.create(ctx, draft(episode.id, { items: [{ itemId: item.id, usageId: usage.id, heldBy: null, action: '' }] }), USER)
      await expect(s.items.delete(ctx, item.id)).rejects.toBeInstanceOf(ItemInUseError)
      await expect(s.items.delete(ctx, item.id)).rejects.toThrow(panel.id)
    } finally {
      await s.cleanup()
    }
  })

  it('passes items to the checker', async () => {
    const { svc, epi, ctx, vision } = await setup({ vision: true })
    const m = await mina(ctx)
    const b = await blaster(ctx)
    const p = (await svc.create(ctx, draft(epi.id, { characters: [castOf(m)], items: [itemOf(b, { heldBy: m.id })] }), USER)).panel
    const v = await svc.generate(ctx, p.id)
    expect(v.check).toMatchObject({ passed: true })
    const sent = vision.requests[0].messages[0] as { text: string; imagePaths: string[] }
    expect(sent.imagePaths.slice(0, 2)).toEqual([m.imagePath, b.imagePath])
    expect(sent.text).toContain('Items:')
    expect(sent.text).toContain('- Kestrel blaster — ')
    expect(sent.text).toContain('Held by: Mina')
    expect(sent.text).not.toContain('(no reference image)')
  })

  it('keeps items on-model in an edit and gives it their references', async () => {
    const { svc, epi, ctx, calls } = await setup()
    const m = await mina(ctx)
    const b = await blaster(ctx)
    const p = (await svc.create(ctx, draft(epi.id, { characters: [castOf(m)], items: [itemOf(b, { heldBy: m.id })] }), USER)).panel
    await svc.generate(ctx, p.id)
    const v = await svc.editImage(ctx, p.id, 'make it rain')
    expect(v).toMatchObject({ source: 'edit', status: 'ready', referenceImagePaths: [m.imagePath, b.imagePath] })
    expect(v.prompt).toContain('keep these items on-model: Kestrel blaster: Matte grey pistol')
    expect(calls.find((c) => c.fn === 'edit')!.req.references.map((r) => r.label)).toEqual(['Mina', 'Kestrel blaster'])
  })
})

describe('PanelService uploadImage and revert', () => {
  it('uploads an image as a ready upload version that becomes current', async () => {
    const { svc, epi, ctx, events } = await setup()
    const p = (await svc.create(ctx, draft(epi.id), USER)).panel
    const v1 = await svc.generate(ctx, p.id)
    events.length = 0
    const up = await svc.uploadImage(ctx, p.id, PNG, 'jpg')
    expect(up).toMatchObject({ source: 'upload', status: 'ready', error: null, prompt: '', referenceImagePaths: [], instruction: null, parentVersionId: null, check: null })
    expect(Object.keys(up).sort()).toEqual(VERSION_KEYS)
    expect(up.drawnFrom).toEqual(visualFields(p))
    expect(up.imagePath).toBe(`panels/${p.id}/${up.id}.jpg`)
    expect(fs.readFileSync(ctx.paths.resolveAsset(up.imagePath!)).equals(PNG)).toBe(true)
    const stored = await svc.get(ctx, p.id)
    expect(stored.currentVersionId).toBe(up.id)
    expect(stored.versions.map((v) => v.id)).toEqual([v1.id, up.id])
    expect(events).toEqual([{ type: 'panel.changed', projectId: ctx.id, panelId: p.id }])
  })

  it('rejects an unsupported extension and leaves the panel untouched when saving fails', async () => {
    const { svc, epi, ctx } = await setup()
    const p = (await svc.create(ctx, draft(epi.id), USER)).panel
    await expect(svc.uploadImage(ctx, p.id, PNG, 'gif' as 'png')).rejects.toThrow(/extension/i)
    disk.failJsonWrites = 1
    await expect(svc.uploadImage(ctx, p.id, PNG, 'png')).rejects.toThrow('disk full')
    expect((await svc.get(ctx, p.id)).versions).toEqual([])
    expect(panelImages(ctx, p.id)).toEqual([])
    await expect(svc.uploadImage(ctx, 'pnl_ffffffffff', PNG, 'png')).rejects.toBeInstanceOf(EntityNotFoundError)
  })

  it('crops a ready version into a new current PNG version that keeps what its source drew', async () => {
    const { svc, epi, ctx, events } = await setup()
    const p = (await svc.create(ctx, draft(epi.id), USER)).panel
    const v1 = await svc.generate(ctx, p.id)
    events.length = 0
    const areas: unknown[] = []
    const ops = { crop: (data: Buffer, area: unknown) => (areas.push(area), Buffer.from(`cropped ${data.length}`)) }
    const area = { x: 0.1, y: 0.2, width: 0.5, height: 0.6 }
    const cut = await svc.cropImage(ctx, p.id, v1.id, area, ops)
    expect(areas).toEqual([area])
    expect(cut).toMatchObject({ source: 'crop', status: 'ready', parentVersionId: v1.id, prompt: v1.prompt, referenceImagePaths: v1.referenceImagePaths, drawnFrom: v1.drawnFrom, instruction: null, check: null })
    expect(Object.keys(cut).sort()).toEqual(VERSION_KEYS)
    expect(cut.imagePath).toBe(`panels/${p.id}/${cut.id}.png`)
    expect(fs.readFileSync(ctx.paths.resolveAsset(cut.imagePath!)).toString()).toMatch(/^cropped \d+$/)
    const stored = await svc.get(ctx, p.id)
    expect(stored.currentVersionId).toBe(cut.id)
    expect(stored.versions.map((v) => v.id)).toEqual([v1.id, cut.id])
    expect(events).toEqual([{ type: 'panel.changed', projectId: ctx.id, panelId: p.id }])
  })

  it('a crop in another shape gives the panel that shape, and counts as drawn at it', async () => {
    const { svc, epi, ctx } = await setup()
    const p = (await svc.create(ctx, draft(epi.id), USER)).panel
    const v1 = await svc.generate(ctx, p.id)
    const cut = await svc.cropImage(ctx, p.id, v1.id, { x: 0, y: 0, width: 1, height: 0.5 }, { crop: () => Buffer.from('cropped') }, '16:9')
    expect(cut.drawnFrom).toEqual({ ...v1.drawnFrom, aspect: '16:9' })
    const stored = await svc.get(ctx, p.id)
    expect(stored.aspect).toBe('16:9')
    expect(staleVisualFields(stored)).toEqual([])
  })

  it('refuses to crop an unknown version, and leaves the panel untouched when the crop or the save fails', async () => {
    const { svc, epi, ctx } = await setup()
    const p = (await svc.create(ctx, draft(epi.id), USER)).panel
    const v1 = await svc.generate(ctx, p.id)
    const area = { x: 0, y: 0, width: 0.5, height: 0.5 }
    const ops = { crop: () => Buffer.from('cropped') }
    await expect(svc.cropImage(ctx, p.id, 'ver_ffffffffff', area, ops)).rejects.toBeInstanceOf(EntityNotFoundError)
    const refused = {
      crop: () => {
        throw new Error("A WEBP image can't be cropped: use png or jpg")
      }
    }
    await expect(svc.cropImage(ctx, p.id, v1.id, area, refused)).rejects.toThrow(/can't be cropped/)
    disk.failJsonWrites = 1
    await expect(svc.cropImage(ctx, p.id, v1.id, area, ops)).rejects.toThrow('disk full')
    const stored = await svc.get(ctx, p.id)
    expect(stored.versions.map((v) => v.id)).toEqual([v1.id])
    expect(panelImages(ctx, p.id)).toEqual([path.basename(v1.imagePath!)])
  })

  it('revert switches the current version without deleting any', async () => {
    const { svc, epi, ctx, events } = await setup()
    const p = (await svc.create(ctx, draft(epi.id), USER)).panel
    const v1 = await svc.generate(ctx, p.id)
    const v2 = await svc.generate(ctx, p.id)
    expect((await svc.get(ctx, p.id)).currentVersionId).toBe(v2.id)
    events.length = 0
    const reverted = await svc.revert(ctx, p.id, v1.id)
    expect(reverted.currentVersionId).toBe(v1.id)
    expect(reverted.versions.map((v) => v.id)).toEqual([v1.id, v2.id])
    expect((await svc.get(ctx, p.id)).currentVersionId).toBe(v1.id)
    expect(fs.existsSync(ctx.paths.resolveAsset(v2.imagePath!))).toBe(true)
    expect(events).toEqual([{ type: 'panel.changed', projectId: ctx.id, panelId: p.id }])
  })

  it('revert refuses an unknown or non-ready version', async () => {
    const { svc, epi, ctx, behavior } = await setup()
    const p = (await svc.create(ctx, draft(epi.id), USER)).panel
    const v1 = await svc.generate(ctx, p.id)
    behavior.generate = async () => {
      throw new Error('boom')
    }
    const failed = await svc.generate(ctx, p.id)
    await expect(svc.revert(ctx, p.id, 'ver_ffffffffff')).rejects.toBeInstanceOf(EntityNotFoundError)
    await expect(svc.revert(ctx, p.id, 'ver_ffffffffff')).rejects.toThrow('Unknown version: ver_ffffffffff')
    await expect(svc.revert(ctx, p.id, failed.id)).rejects.toBeInstanceOf(EntityNotFoundError)
    expect((await svc.get(ctx, p.id)).currentVersionId).toBe(v1.id)
  })
})

describe('PanelService layout sketch', () => {
  const sketchFiles = (ctx: ProjectContext, id: string): string[] => {
    const dir = ctx.paths.resolveAsset(`panels/${id}`)
    return fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.startsWith('sketch-')) : []
  }

  it('stores a sketch under a new name and forgets it with null, removing a file nothing was drawn from', async () => {
    const { svc, epi, ctx, events } = await setup()
    const p = (await svc.create(ctx, draft(epi.id, { description: '' }), USER)).panel
    events.length = 0
    const first = await svc.saveSketch(ctx, p.id, PNG)
    expect(first.sketchPath).toMatch(new RegExp(`^panels/${p.id}/sketch-[a-z0-9]+\.png$`))
    expect(fs.readFileSync(ctx.paths.resolveAsset(first.sketchPath!))).toEqual(PNG)
    expect(await svc.readSketch(ctx, p.id)).toEqual(PNG)
    expect(events.some((e) => e.type === 'panel.changed')).toBe(true)
    // A later sketch replaces it; the old file goes, as no version was drawn from it.
    await new Promise((r) => setTimeout(r, 2))
    const second = await svc.saveSketch(ctx, p.id, nextPng())
    expect(second.sketchPath).not.toBe(first.sketchPath)
    expect(sketchFiles(ctx, p.id)).toEqual([second.sketchPath!.split('/').at(-1)])
    const cleared = await svc.saveSketch(ctx, p.id, null)
    expect(cleared.sketchPath).toBeNull()
    expect(sketchFiles(ctx, p.id)).toEqual([])
    expect(await svc.readSketch(ctx, p.id)).toBeNull()
    // Nothing else about the panel changed.
    expect({ ...cleared, sketchPath: undefined, updatedAt: p.updatedAt }).toEqual({ ...p, sketchPath: undefined })
  })

  it('draws from the sketch, keeps a sketch a version was drawn from, and never shows it to the checker or to edits', async () => {
    const { svc, epi, ctx, calls, vision, behavior } = await setup({ vision: true })
    const m = await mina(ctx)
    const p = (await svc.create(ctx, draft(epi.id, { characters: [castOf(m)] }), USER)).panel
    const { sketchPath } = await svc.saveSketch(ctx, p.id, PNG)
    vision.replies.push(PASS)
    const v = await svc.generate(ctx, p.id)
    expect(v.referenceImagePaths).toEqual([m.imagePath, sketchPath])
    expect(v.prompt).toContain('[LAYOUT] Follow the rough composition of the sketch (reference image 2)')
    expect(calls[0].req.references.map((r) => r.label)).toEqual(['Mina', 'layout sketch'])
    expect((vision.requests[0].messages[0] as { imagePaths: string[] }).imagePaths).toEqual([m.imagePath, v.imagePath])
    // The version names the sketch, so a new sketch leaves that file in place.
    await new Promise((r) => setTimeout(r, 2))
    await svc.saveSketch(ctx, p.id, nextPng())
    expect(fs.existsSync(ctx.paths.resolveAsset(sketchPath!))).toBe(true)
    behavior.edit = async () => ({ mime: 'image/png', data: nextPng() })
    const edited = await svc.editImage(ctx, p.id, 'make it rain')
    expect(edited.referenceImagePaths).toEqual([m.imagePath])
    expect(edited.prompt).not.toContain('[LAYOUT]')
  })

  it('refuses an unknown panel', async () => {
    const { svc, ctx } = await setup()
    await expect(svc.saveSketch(ctx, 'pnl_ffffffffff', PNG)).rejects.toThrow()
  })
})

describe('PanelService chosen panels, style and prompt', () => {
  /** A panel to draw, and two panels with a ready image to choose from (created after it, so it has no previous panel). */
  async function withChoices(over: (ids: { a: string; b: string }) => Partial<PanelDraft> = () => ({}), opts: { vision?: boolean } = {}) {
    const rig = await setup(opts)
    const { svc, epi, ctx } = rig
    const chosen: Panel[] = []
    const target = (await svc.create(ctx, draft(epi.id), USER)).panel
    for (let i = 0; i < 2; i++) {
      const source = (await svc.create(ctx, draft(epi.id), USER)).panel
      await svc.uploadImage(ctx, source.id, nextPng(), 'png')
      chosen.push(await svc.get(ctx, source.id))
    }
    const [a, b] = chosen
    const panel = await svc.update(ctx, target.id, over({ a: a.id, b: b.id }), USER)
    const image = (x: Panel): string => x.versions[0].imagePath as string
    return { ...rig, a, b, panel: panel.panel, image }
  }

  it('sends the chosen panels as references, with a [REFERENCE PANELS] line', async () => {
    const { svc, ctx, calls, a, b, panel, image } = await withChoices(({ a, b }) => ({ referencePanelIds: [a, b] }))
    const v = await svc.generate(ctx, panel.id)
    expect(v.referenceImagePaths).toEqual([image(a), image(b)])
    expect(calls[0].req.references.map((r) => r.label)).toEqual(['panel the user chose', 'panel the user chose'])
    expect(v.prompt).toContain('[REFERENCE PANELS] Reference images 1 and 2 are panels the user chose')
  })

  it('skips a chosen panel that was deleted before drawing, or has no image', async () => {
    const { svc, epi, ctx, a, b, panel, image } = await withChoices(({ a, b }) => ({ referencePanelIds: [a, b] }))
    const bare = (await svc.create(ctx, draft(epi.id), USER)).panel
    await svc.update(ctx, panel.id, { referencePanelIds: [a.id, b.id, bare.id] }, USER)
    await svc.delete(ctx, a.id)
    const v = await svc.generate(ctx, panel.id)
    expect(v.status).toBe('ready')
    expect(v.referenceImagePaths).toEqual([image(b)])
    expect(v.prompt).toContain('[REFERENCE PANELS] Reference image 1 is a panel the user chose')
  })

  it('does not show the chosen panels to the checker', async () => {
    const { svc, ctx, vision, panel, image, a, b } = await withChoices(({ a, b }) => ({ referencePanelIds: [a, b] }), { vision: true })
    const v = await svc.generate(ctx, panel.id)
    expect(v.referenceImagePaths).toEqual([image(a), image(b)])
    expect((vision.requests[0].messages[0] as { imagePaths: string[] }).imagePaths).toEqual([v.imagePath])
  })

  it("replaces the project's style in [STYLE] with the panel's own, and clears it with null", async () => {
    const { svc, ctx, panel, store } = await withChoices(() => ({ styleOverride: 'ink wash, grey' }))
    const meta = await store.getMeta(ctx)
    expect((await svc.generate(ctx, panel.id)).prompt).toContain('[STYLE] ink wash, grey. ')
    await svc.update(ctx, panel.id, { styleOverride: null }, USER)
    expect((await svc.generate(ctx, panel.id)).prompt).toContain(`[STYLE] ${meta.stylePreset}. `)
  })

  it('sends a custom prompt instead of the composed one and keeps a [FIX] line', async () => {
    const { svc, ctx, panel, vision, store } = await withChoices(() => ({ promptOverride: 'A cat on a roof, at night.' }), { vision: true })
    await store.updateMeta(ctx, { consistencyRetries: 1 })
    vision.replies.push(fail('the cat is blue'), PASS)
    await svc.generate(ctx, panel.id)
    const { versions } = await svc.get(ctx, panel.id)
    expect(versions.map((v) => v.prompt)).toEqual(['A cat on a roof, at night.', 'A cat on a roof, at night.\n[FIX] Fix these consistency issues: the cat is blue'])
  })

  it('still sends the references with a custom prompt', async () => {
    const { svc, ctx, calls, a, b, panel, image } = await withChoices(({ a, b }) => ({ referencePanelIds: [a, b], promptOverride: 'A cat.' }))
    const v = await svc.generate(ctx, panel.id)
    expect(v.prompt).toBe('A cat.')
    expect(v.referenceImagePaths).toEqual([image(a), image(b)])
    expect(calls[0].req.references).toHaveLength(2)
  })

  it('treats a blank custom prompt as none, and a null one clears it', async () => {
    const { svc, ctx, panel } = await withChoices(() => ({ promptOverride: '   ' }))
    expect((await svc.generate(ctx, panel.id)).prompt).toContain('[ACTION] A door opens.')
    await svc.update(ctx, panel.id, { promptOverride: 'Mine.' }, USER)
    expect((await svc.generate(ctx, panel.id)).prompt).toBe('Mine.')
    expect((await svc.update(ctx, panel.id, { promptOverride: null }, USER)).panel.promptOverride).toBeNull()
  })

  describe('an edit by the agent', () => {
    const AGENT_EDIT = { ...AGENT, byAgent: true }

    it('clears the custom prompt when it changes what the picture shows, so the next draw uses the edit', async () => {
      const { svc, ctx, panel } = await withChoices(() => ({ promptOverride: 'A cat on a roof.' }))
      const next = (await svc.update(ctx, panel.id, { description: 'The cat smiles.' }, AGENT_EDIT)).panel
      expect(next.promptOverride).toBeNull()
      expect((await svc.generate(ctx, panel.id)).prompt).toContain('The cat smiles.')
    })

    it('clears it for each visual field, and says so in a warning', async () => {
      const { svc, ctx, panel } = await withChoices(() => ({ promptOverride: 'P' }))
      for (const patch of [{ setting: 'Roof' }, { shot: 'close-up' as const }, { aspect: '1:2' as const }]) {
        await svc.update(ctx, panel.id, { promptOverride: 'P' }, USER)
        const out = await svc.update(ctx, panel.id, patch, AGENT_EDIT)
        expect(out.panel.promptOverride, JSON.stringify(patch)).toBeNull()
        expect(out.warnings.join(' ')).toContain('custom prompt')
      }
    })

    it('keeps it for an edit that does not change the picture, or restates what is stored', async () => {
      const { svc, ctx, panel } = await withChoices(() => ({ promptOverride: 'P' }))
      expect((await svc.update(ctx, panel.id, { frame: 'borderless', continuityNotes: 'rain' }, AGENT_EDIT)).panel.promptOverride).toBe('P')
      const out = await svc.update(ctx, panel.id, { description: panel.description }, AGENT_EDIT)
      expect(out.panel.promptOverride).toBe('P')
      expect(out.warnings.join(' ')).not.toContain('custom prompt')
    })
  })

  it("keeps the custom prompt through the user's own visual edit", async () => {
    const { svc, ctx, panel } = await withChoices(() => ({ promptOverride: 'A cat on a roof.' }))
    const next = (await svc.update(ctx, panel.id, { description: 'The cat smiles.' }, USER)).panel
    expect(next.promptOverride).toBe('A cat on a roof.')
    expect((await svc.update(ctx, panel.id, { setting: 'Roof' }, USER)).panel.promptOverride).toBe('A cat on a roof.')
  })

  it('keeps these fields when another field is patched, and defaults them on an old file', async () => {
    const { svc, ctx, a, panel } = await withChoices(({ a }) => ({ referencePanelIds: [a], styleOverride: 'S', promptOverride: 'P' }))
    const next = (await svc.update(ctx, panel.id, { setting: 'Roof' }, USER)).panel
    expect(next).toMatchObject({ referencePanelIds: [a.id], styleOverride: 'S', promptOverride: 'P' })
    const { referencePanelIds, styleOverride, promptOverride, ...old } = next
    void [referencePanelIds, styleOverride, promptOverride]
    await writeJsonAtomic(ctx.paths.panelFile(panel.id), old)
    expect(await svc.get(ctx, panel.id)).toMatchObject({ referencePanelIds: [], styleOverride: null, promptOverride: null })
  })
})

describe('PanelService delete, move and usage', () => {
  it('delete trashes the JSON, image folder and side chat, and removes the panel from its episode', async () => {
    const { svc, episodes, epi, ctx, trashed, events } = await setup()
    const p1 = (await svc.create(ctx, draft(epi.id), USER)).panel
    const p2 = (await svc.create(ctx, draft(epi.id), USER)).panel
    await svc.generate(ctx, p1.id)
    await fs.promises.writeFile(ctx.paths.panelChatFile(p1.id), '{"id":"msg_0000000001"}\n')
    events.length = 0
    await svc.delete(ctx, p1.id)
    expect(trashed).toEqual([ctx.paths.panelFile(p1.id), ctx.paths.panelDir(p1.id), ctx.paths.panelChatFile(p1.id)])
    expect(fs.existsSync(ctx.paths.panelChatFile(p1.id))).toBe(false)
    expect((await episodes.get(ctx, epi.id)).panelIds).toEqual([p2.id])
    await expect(svc.get(ctx, p1.id)).rejects.toBeInstanceOf(EntityNotFoundError)
    expect(events).toEqual(expect.arrayContaining([{ type: 'panel.changed', projectId: ctx.id, panelId: p1.id }, { type: 'episode.changed', projectId: ctx.id, episodeId: epi.id }]))
    trashed.length = 0
    await svc.delete(ctx, p2.id)
    expect(trashed).toEqual([ctx.paths.panelFile(p2.id)])
    await expect(svc.delete(ctx, p2.id)).rejects.toBeInstanceOf(EntityNotFoundError)
  })

  it('delete still works when the episode is gone', async () => {
    const { svc, ctx, trashed } = await setup()
    await writeJsonAtomic(ctx.paths.panelFile('pnl_5555555555'), makePanel({ id: 'pnl_5555555555', episodeId: 'epi_ffffffffff' }))
    await svc.delete(ctx, 'pnl_5555555555')
    expect(trashed).toEqual([ctx.paths.panelFile('pnl_5555555555')])
  })

  describe('place', () => {
    const rects = (panels: Panel[]) => resolveStrip(panels).map((r) => ({ id: r.panel.id, x: r.x, y: r.y, width: r.width, height: r.height }))
    const intersects = (a: { x: number; y: number; width: number; height: number }, b: typeof a) =>
      a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height

    it('first move freezes every unplaced panel', async () => {
      const { svc, epi, ctx } = await setup()
      const [a, b, c] = [
        (await svc.create(ctx, draft(epi.id), USER)).panel,
        (await svc.create(ctx, draft(epi.id), USER)).panel,
        (await svc.create(ctx, draft(epi.id), USER)).panel
      ]
      const before = rects(await svc.list(ctx, epi.id))
      await svc.place(ctx, epi.id, [{ panelId: a.id, placement: { x: 10, y: 5, width: 200 } }])
      const after = await svc.list(ctx, epi.id)
      expect(after.every((p) => p.placement !== null)).toBe(true)
      for (const id of [b.id, c.id]) {
        const was = before.find((r) => r.id === id)!
        expect(after.find((p) => p.id === id)!.placement).toEqual({ x: was.x, y: was.y, width: was.width })
      }
      expect(after.find((p) => p.id === a.id)!.placement).toEqual({ x: 10, y: 5, width: 200 })
    })

    it('a move keeps a pushed-down panel where it was drawn', async () => {
      const { svc, epi, ctx } = await setup()
      const a = (await svc.create(ctx, draft(epi.id), USER)).panel
      const b = (await svc.create(ctx, draft(epi.id, { afterPanelId: a.id }), USER)).panel
      const c = (await svc.create(ctx, draft(epi.id), USER)).panel
      await writeJsonAtomic(ctx.paths.panelFile(a.id), { ...a, placement: { x: 0, y: 0, width: 220 } })
      await writeJsonAtomic(ctx.paths.panelFile(c.id), { ...c, placement: { x: 0, y: 300, width: 220 } })
      const drawn = rects(await svc.list(ctx, epi.id))
      expect(drawn.find((r) => r.id === c.id)!.y).toBeGreaterThan(300)
      await svc.place(ctx, epi.id, [{ panelId: a.id, placement: { x: 200, y: 0, width: 220 } }])
      const after = await svc.list(ctx, epi.id)
      expect(after.find((p) => p.id === c.id)!.placement!.y).toBe(drawn.find((r) => r.id === c.id)!.y)
      expect(after.find((p) => p.id === b.id)!.placement!.y).toBe(drawn.find((r) => r.id === b.id)!.y)
      const now = rects(after)
      for (const x of now) for (const y of now) if (x.id < y.id) expect(intersects(x, y), `${x.id} ${y.id}`).toBe(false)
    })

    it('rewrites episode order to reading order', async () => {
      const { svc, episodes, epi, ctx, events } = await setup()
      const [a, b, c] = [
        (await svc.create(ctx, draft(epi.id), USER)).panel,
        (await svc.create(ctx, draft(epi.id), USER)).panel,
        (await svc.create(ctx, draft(epi.id), USER)).panel
      ]
      events.length = 0
      await svc.place(ctx, epi.id, [{ panelId: a.id, placement: { x: 0, y: 5000, width: 100 } }])
      expect((await episodes.get(ctx, epi.id)).panelIds).toEqual([b.id, c.id, a.id])
      expect(events.filter((e) => e.type === 'panel.changed')).toHaveLength(1)
      expect(events).toContainEqual({ type: 'episode.changed', projectId: ctx.id, episodeId: epi.id })
    })

    it('freezing a long unplaced episode announces one change, not one per panel', async () => {
      const { svc, epi, ctx, events } = await setup()
      const made: Panel[] = []
      for (let i = 0; i < 20; i++) made.push((await svc.create(ctx, draft(epi.id), USER)).panel)
      events.length = 0
      await svc.place(ctx, epi.id, [{ panelId: made[0].id, placement: { x: 10, y: 5, width: 200 } }])
      expect((await svc.list(ctx, epi.id)).every((p) => p.placement !== null)).toBe(true)
      expect(events.filter((e) => e.type === 'panel.changed')).toHaveLength(1)
    })

    it('two overlapping moves on an unplaced episode both land and leave no overlap', async () => {
      const { svc, epi, ctx } = await setup()
      const made: Panel[] = []
      for (let i = 0; i < 4; i++) made.push((await svc.create(ctx, draft(epi.id), USER)).panel)
      const first = { x: 200, y: 6000, width: 200 }
      const second = { x: 0, y: 9000, width: 200 }
      await Promise.all([svc.place(ctx, epi.id, [{ panelId: made[0].id, placement: first }]), svc.place(ctx, epi.id, [{ panelId: made[1].id, placement: second }])])
      const after = await svc.list(ctx, epi.id)
      expect(after.find((p) => p.id === made[0].id)!.placement).toEqual(first)
      expect(after.find((p) => p.id === made[1].id)!.placement).toEqual(second)
      const now = rects(after)
      for (const x of now) for (const y of now) if (x.id < y.id) expect(intersects(x, y), `${x.id} ${y.id}`).toBe(false)
    })

    it('writes the moved panels last, so a reader sees the old picture of the strip until they land', async () => {
      const { svc, epi, ctx } = await setup()
      const [a, b, c] = [(await svc.create(ctx, draft(epi.id), USER)).panel, (await svc.create(ctx, draft(epi.id), USER)).panel, (await svc.create(ctx, draft(epi.id), USER)).panel]
      const order: string[] = []
      const original = ctx.mutex.run.bind(ctx.mutex)
      vi.spyOn(ctx.mutex, 'run').mockImplementation((key, fn) => {
        const hit = [a, b, c].find((p) => key === ctx.paths.panelFile(p.id))
        if (hit) order.push(hit.id)
        return original(key, fn)
      })
      await svc.place(ctx, epi.id, [{ panelId: a.id, placement: { x: 10, y: 5, width: 200 } }])
      expect(order[order.length - 1]).toBe(a.id)
    })

    it('clamps what it stores', async () => {
      const { svc, epi, ctx } = await setup()
      const a = (await svc.create(ctx, draft(epi.id), USER)).panel
      await svc.place(ctx, epi.id, [{ panelId: a.id, placement: { x: 900, y: -40, width: 10 } }])
      expect((await svc.get(ctx, a.id)).placement).toEqual({ x: 360, y: 0, width: 80 })
    })

    it('throws EntityNotFoundError for a panel outside the episode', async () => {
      const { svc, episodes, epi, ctx } = await setup()
      const other = await episodes.create(ctx, { title: 'Two' })
      const elsewhere = (await svc.create(ctx, draft(other.id), USER)).panel
      const a = (await svc.create(ctx, draft(epi.id), USER)).panel
      await expect(svc.place(ctx, epi.id, [{ panelId: elsewhere.id, placement: { x: 0, y: 0, width: 100 } }])).rejects.toBeInstanceOf(EntityNotFoundError)
      expect((await svc.get(ctx, a.id)).placement).toBeNull()
    })
  })

  it('reports which panels use a character or variation, including cast, speakers and panels outside any episode', async () => {
    const { svc, epi, ctx } = await setup()
    const m = await mina(ctx)
    const z = await zed(ctx)
    const cast = (await svc.create(ctx, draft(epi.id, { characters: [castOf(m, { variationId: m.varId2 })] }), USER)).panel
    const speaker = (await svc.create(ctx, draft(epi.id, { dialogue: [{ speakerId: m.id, kind: 'speech', text: 'hi' }] }), USER)).panel
    await writeJsonAtomic(ctx.paths.panelFile('pnl_6666666666'), makePanel({ id: 'pnl_6666666666', episodeId: epi.id, characters: [castOf(m)] }))
    await fs.promises.writeFile(ctx.paths.panelChatFile('pnl_6666666666'), `{"id":"${m.id}"}\n`)
    await fs.promises.writeFile(ctx.paths.panelFile('pnl_7777777777'), '{oops')
    expect((await svc.panelsUsingCharacter(ctx, m.id)).sort()).toEqual([cast.id, speaker.id, 'pnl_6666666666'].sort())
    expect(await svc.panelsUsingCharacter(ctx, z.id)).toEqual([])
    expect(await svc.panelsUsingVariation(ctx, m.varId2)).toEqual([cast.id])
    expect(await svc.panelsUsingVariation(ctx, m.varId)).toEqual(['pnl_6666666666'])
    expect(await svc.panelsUsingVariation(ctx, 'var_ffffffffff')).toEqual([])
  })

  it('a character or variation used by a panel cannot be deleted, only archived', async () => {
    const { svc, characters, epi, ctx, trashed } = await setup()
    const m = await mina(ctx)
    const p = (await svc.create(ctx, draft(epi.id, { characters: [castOf(m, { variationId: m.varId2 })] }), USER)).panel
    await expect(characters.delete(ctx, m.id)).rejects.toBeInstanceOf(CharacterInUseError)
    await expect(characters.delete(ctx, m.id)).rejects.toMatchObject({ panelIds: [p.id] })
    await expect(characters.deleteVariation(ctx, m.id, m.varId2)).rejects.toMatchObject({ name: 'CharacterInUseError', panelIds: [p.id] })
    expect(trashed).toEqual([])
    await characters.archive(ctx, m.id)
    expect((await characters.get(ctx, m.id)).archived).toBe(true)
    await svc.delete(ctx, p.id)
    await expect(characters.deleteVariation(ctx, m.id, m.varId2)).resolves.toBeUndefined()
    await expect(characters.delete(ctx, m.id)).resolves.toBeUndefined()
  })
})

describe('PanelService recoverInterrupted', () => {
  const pendingPanel = (id: string, epi: string): Panel =>
    makePanel({
      id,
      episodeId: epi,
      versions: [version({ imagePath: `panels/${id}/ver_0000000001.png` }), version({ id: 'ver_0000000002', status: 'pending' })],
      currentVersionId: 'ver_0000000001'
    })

  it('fails every pending version and keeps the current one', async () => {
    const { svc, epi, ctx, events } = await setup()
    await writeJsonAtomic(ctx.paths.panelFile('pnl_aaaaaaaaaa'), pendingPanel('pnl_aaaaaaaaaa', epi.id))
    events.length = 0
    await svc.recoverInterrupted(ctx)
    const p = await svc.get(ctx, 'pnl_aaaaaaaaaa')
    expect(p.versions.map((v) => [v.status, v.error])).toEqual([['ready', null], ['failed', INTERRUPTED]])
    expect(p.currentVersionId).toBe('ver_0000000001')
    expect(events).toEqual([{ type: 'panel.changed', projectId: ctx.id, panelId: 'pnl_aaaaaaaaaa' }])
  })

  it('skips a corrupt panel file, reports it, and still recovers the others', async () => {
    const { svc, epi, ctx } = await setup()
    await writeJsonAtomic(ctx.paths.panelFile('pnl_aaaaaaaaaa'), pendingPanel('pnl_aaaaaaaaaa', epi.id))
    await fs.promises.writeFile(ctx.paths.panelFile('pnl_ffffffffff'), '{oops')
    await expect(svc.recoverInterrupted(ctx)).resolves.toBeUndefined()
    expect((await svc.get(ctx, 'pnl_aaaaaaaaaa')).versions[1].status).toBe('failed')
    expect(ctx.problems.map((p) => p.path)).toEqual(['panels/pnl_ffffffffff.json'])
  })

  it('keeps going when one panel cannot be rewritten', async () => {
    const { svc, epi, ctx } = await setup()
    await writeJsonAtomic(ctx.paths.panelFile('pnl_aaaaaaaaaa'), pendingPanel('pnl_aaaaaaaaaa', epi.id))
    await writeJsonAtomic(ctx.paths.panelFile('pnl_bbbbbbbbbb'), pendingPanel('pnl_bbbbbbbbbb', epi.id))
    disk.failJsonWrites = 1
    await expect(svc.recoverInterrupted(ctx)).resolves.toBeUndefined()
    const states = [(await svc.get(ctx, 'pnl_aaaaaaaaaa')).versions[1].status, (await svc.get(ctx, 'pnl_bbbbbbbbbb')).versions[1].status]
    expect(states.sort()).toEqual(['failed', 'pending'])
    expect(ctx.problems).toHaveLength(1)
  })

  it('skips a panel whose internal id is malformed, reports it by file name, and still recovers the others', async () => {
    const { svc, epi, ctx } = await setup()
    await writeJsonAtomic(ctx.paths.panelFile('pnl_aaaaaaaaaa'), pendingPanel('pnl_aaaaaaaaaa', epi.id))
    await writeJsonAtomic(ctx.paths.panelFile('pnl_bbbbbbbbbb'), { ...pendingPanel('pnl_bbbbbbbbbb', epi.id), id: '../escape' })
    await expect(svc.recoverInterrupted(ctx)).resolves.toBeUndefined()
    expect((await svc.get(ctx, 'pnl_aaaaaaaaaa')).versions[1].status).toBe('failed')
    expect(ctx.problems.map((p) => p.path)).toEqual(['panels/pnl_bbbbbbbbbb.json'])
    expect(ctx.problems[0].message).toMatch(/does not match its file name/)
    expect(JSON.parse(fs.readFileSync(ctx.paths.panelFile('pnl_bbbbbbbbbb'), 'utf8')).versions[1].status).toBe('pending')
  })

  it('skips a panel file that holds another valid id instead of rewriting the wrong file', async () => {
    const { svc, epi, ctx } = await setup()
    await writeJsonAtomic(ctx.paths.panelFile('pnl_aaaaaaaaaa'), pendingPanel('pnl_bbbbbbbbbb', epi.id))
    await writeJsonAtomic(ctx.paths.panelFile('pnl_bbbbbbbbbb'), pendingPanel('pnl_bbbbbbbbbb', epi.id))
    await expect(svc.recoverInterrupted(ctx)).resolves.toBeUndefined()
    expect((await svc.get(ctx, 'pnl_bbbbbbbbbb')).versions[1].status).toBe('failed')
    expect(JSON.parse(fs.readFileSync(ctx.paths.panelFile('pnl_aaaaaaaaaa'), 'utf8')).versions[1].status).toBe('pending')
    expect(ctx.problems.map((p) => p.path)).toEqual(['panels/pnl_aaaaaaaaaa.json'])
  })

  it('reads, lists and counts usage by file-derived ids only', async () => {
    const { svc, episodes, epi, ctx } = await setup()
    const m = await mina(ctx)
    await plant(ctx, episodes, makePanel({ id: 'pnl_aaaaaaaaaa', episodeId: epi.id, characters: [castOf(m)] }))
    await writeJsonAtomic(ctx.paths.panelFile('pnl_bbbbbbbbbb'), makePanel({ id: 'pnl_aaaaaaaaaa', episodeId: epi.id, characters: [castOf(m)] }))
    await episodes.insertPanel(ctx, epi.id, 'pnl_bbbbbbbbbb', undefined)
    await expect(svc.get(ctx, 'pnl_bbbbbbbbbb')).rejects.toThrow(/does not match its file name/)
    expect((await svc.list(ctx, epi.id)).map((p) => p.id)).toEqual(['pnl_aaaaaaaaaa'])
    expect(await svc.panelsUsingCharacter(ctx, m.id)).toEqual(['pnl_aaaaaaaaaa'])
    expect(await svc.panelsUsingVariation(ctx, m.varId)).toEqual(['pnl_aaaaaaaaaa'])
    expect(ctx.problems.map((p) => p.path)).toEqual(['panels/pnl_bbbbbbbbbb.json'])
    await expect(svc.update(ctx, 'pnl_bbbbbbbbbb', { shot: 'wide' }, USER)).rejects.toThrow(/does not match its file name/)
    expect(JSON.parse(fs.readFileSync(ctx.paths.panelFile('pnl_bbbbbbbbbb'), 'utf8')).shot).toBe('medium')
  })

  it('never throws when the panels folder cannot be read', async () => {
    const { svc, ctx } = await setup()
    vi.spyOn(fs.promises, 'readdir').mockRejectedValueOnce(Object.assign(new Error('access denied'), { code: 'EACCES' }))
    await expect(svc.recoverInterrupted(ctx)).resolves.toBeUndefined()
    expect(ctx.problems).toEqual([{ path: 'panels', message: 'access denied' }])
  })
})

describe('createServices wiring', () => {
  const input = { name: 'Mina', role: 'protagonist' as const, appearanceLock: 'LOCK' }

  it('wires panels into character deletion and the full generate flow', async () => {
    const trashed: string[] = []
    const s = await testServices({
      trash: async (p) => {
        trashed.push(p)
        await fs.promises.rm(p, { recursive: true, force: true })
      }
    })
    try {
      const ctx = await s.projects.create({ title: 'P' })
      const ch = await s.characters.create(ctx, input, 'user')
      await s.characters.generateVariationImage(ctx, ch.id, ch.variations[0].id)
      const [ep] = await s.episodes.list(ctx)
      const cast = { characterId: ch.id, variationId: ch.variations[0].id, action: '', expression: '', position: 'center' as const }
      const { panel } = await s.panels.create(ctx, draft(ep.id, { description: 'Mina waits.', characters: [cast] }), AGENT)
      await expect(s.characters.delete(ctx, ch.id)).rejects.toMatchObject({ name: 'CharacterInUseError', panelIds: [panel.id] })
      const v = await s.panels.generate(ctx, panel.id)
      expect(v.status).toBe('ready')
      expect((await s.panels.get(ctx, panel.id)).currentVersionId).toBe(v.id)
      await s.panels.delete(ctx, panel.id)
      await s.characters.delete(ctx, ch.id)
      expect(trashed).toContain(ctx.paths.panelFile(panel.id))
    } finally {
      await s.cleanup()
    }
  })

  it('wires the consistency checker: with a vision model assigned, a failed check redraws and the redraw is checked again', async () => {
    const s = await testServices()
    try {
      const script = path.join(s.userDataDir, 'vision-script.json')
      await fs.promises.mkdir(s.userDataDir, { recursive: true })
      await fs.promises.writeFile(script, JSON.stringify({ turns: [{ text: fail('Mina hair is black') }, { text: PASS }] }))
      vi.stubEnv('WEBTOON_MOCK_SCRIPT', script)
      resetMockScripts()
      const ctx = await s.projects.create({ title: 'P' })
      const ch = await s.characters.create(ctx, input, 'user')
      await s.characters.generateVariationImage(ctx, ch.id, ch.variations[0].id)
      const [ep] = await s.episodes.list(ctx)
      const cast = { characterId: ch.id, variationId: ch.variations[0].id, action: '', expression: '', position: 'center' as const }
      const { panel } = await s.panels.create(ctx, draft(ep.id, { characters: [cast] }), AGENT)

      // The seeded registry has no vision role: no check, one version.
      const unchecked = await s.panels.generate(ctx, panel.id)
      expect(unchecked.check).toBeNull()
      expect((await s.panels.get(ctx, panel.id)).versions).toHaveLength(1)

      await s.registry.assignRole('vision', 'mdl_000000000a')
      const v = await s.panels.generate(ctx, panel.id)
      const stored = await s.panels.get(ctx, panel.id)
      expect(stored.versions).toHaveLength(3)
      expect(stored.versions[1].check).toEqual({ passed: false, issues: ['Mina hair is black'], skipped: false })
      expect(stored.versions[2].prompt).toContain('[FIX] Fix these consistency issues: Mina hair is black')
      expect(v).toMatchObject({ id: stored.versions[2].id, check: { passed: true, issues: [], skipped: false } })
      expect(stored.currentVersionId).toBe(v.id)
      expect(s.checker).toBeInstanceOf(ConsistencyChecker)
    } finally {
      vi.unstubAllEnvs()
      resetMockScripts()
      await s.cleanup()
    }
  })


  it('opens a project whose panel files hold a malformed or mismatched id, reporting them', async () => {
    const s1 = await testServices()
    let s2: Awaited<ReturnType<typeof testServices>> | undefined
    try {
      const ctx = await s1.projects.create({ title: 'P' })
      const [ep] = await s1.episodes.list(ctx)
      const pending = makePanel({ episodeId: ep.id, versions: [version({ status: 'pending' })] })
      await writeJsonAtomic(ctx.paths.panelFile('pnl_aaaaaaaaaa'), { ...pending, id: '../escape' })
      await writeJsonAtomic(ctx.paths.panelFile('pnl_bbbbbbbbbb'), { ...pending, id: 'pnl_cccccccccc' })
      await writeJsonAtomic(ctx.paths.panelFile('pnl_dddddddddd'), { ...pending, id: 'pnl_dddddddddd' })
      s2 = await testServices({ projectsRoot: s1.projectsRoot })
      const reopened = await s2.projects.open(ctx.id)
      expect(reopened.problems.map((p) => p.path).sort()).toEqual(['panels/pnl_aaaaaaaaaa.json', 'panels/pnl_bbbbbbbbbb.json'])
      expect((await s2.panels.get(reopened, 'pnl_dddddddddd')).versions[0]).toMatchObject({ status: 'failed', error: INTERRUPTED })
    } finally {
      await s2?.cleanup()
      await s1.cleanup()
    }
  })

  it('recovers interrupted panel versions when a project is first opened', async () => {
    const s1 = await testServices()
    let s2: Awaited<ReturnType<typeof testServices>> | undefined
    try {
      const ctx = await s1.projects.create({ title: 'P' })
      const [ep] = await s1.episodes.list(ctx)
      const { panel } = await s1.panels.create(ctx, draft(ep.id), USER)
      await writeJsonAtomic(ctx.paths.panelFile(panel.id), {
        ...panel,
        versions: [version({ status: 'pending' })]
      })
      s2 = await testServices({ projectsRoot: s1.projectsRoot })
      const reopened = await s2.projects.open(ctx.id)
      expect((await s2.panels.get(reopened, panel.id)).versions[0]).toMatchObject({ status: 'failed', error: INTERRUPTED })
    } finally {
      await s2?.cleanup()
      await s1.cleanup()
    }
  })
})

describe('PanelService reference packing', () => {
  /** Three cast members and the blaster on the second panel of an episode whose first has an image: one reference over the cap of 4. */
  async function crowded(opts: { vision?: boolean; packComposer?: PackComposer | null } = {}) {
    const packComposer = opts.packComposer === null ? undefined : (opts.packComposer ?? createFakePackComposer())
    const t = await setup({ vision: opts.vision, packComposer })
    const m = await mina(t.ctx)
    const z = await zed(t.ctx)
    const k = await addCharacter(t.ctx, 'dddddddddd', 'Kai')
    const b = await blaster(t.ctx)
    const first = (await t.svc.create(t.ctx, draft(t.epi.id), USER)).panel
    const v1 = await t.svc.generate(t.ctx, first.id)
    const p = (await t.svc.create(t.ctx, draft(t.epi.id, { characters: [castOf(m), castOf(z), castOf(k)], items: [itemOf(b, { heldBy: m.id })] }), USER)).panel
    t.calls.length = 0
    t.vision.requests.length = 0
    return { ...t, m, z, k, b, p, previousImage: v1.imagePath!, composer: packComposer as ReturnType<typeof createFakePackComposer> | undefined }
  }

  it('packs the last two cast sheets into one image in the panel folder and sends it in their place', async () => {
    const { svc, ctx, p, m, z, k, b, previousImage, composer, calls } = await crowded()
    const v = await svc.generate(ctx, p.id)
    expect(v.status).toBe('ready')
    const pack = v.referenceImagePaths[1]
    expect(pack).toMatch(new RegExp(`^panels/${p.id}/pack-[0-9a-f]{16}\.png$`))
    expect(v.referenceImagePaths).toEqual([m.imagePath, pack, b.imagePath, previousImage])
    expect(composer!.calls).toHaveLength(1)
    expect(composer!.calls[0].plan.cells.map((c) => [c.name, c.position])).toEqual([
      ['Zed', 'left'],
      ['Kai', 'right']
    ])
    expect(composer!.calls[0].sheets.map((s) => s.data)).toEqual([fs.readFileSync(ctx.paths.resolveAsset(z.imagePath)), fs.readFileSync(ctx.paths.resolveAsset(k.imagePath))])
    // The model got the drawn pack itself.
    expect(fs.readFileSync(ctx.paths.resolveAsset(pack)).equals(composer!.outputs[0])).toBe(true)
    expect(calls[0].req.references.map((r) => r.label)).toEqual(['Mina', 'character sheets', 'Kestrel blaster', 'previous panel'])
    expect(calls[0].req.references[1].data.equals(composer!.outputs[0])).toBe(true)
    expect(v.prompt).toContain("[CHARACTERS] Reference image 2 holds 2 character sheets, each labeled with the person's name")
    expect(v.prompt).toContain('- Zed (reference image 2, the sheet labeled Zed): ')
    expect(v.prompt).toContain('- Kai (reference image 2, the sheet labeled Kai): ')
    expect(v.prompt).not.toContain('(no reference image)')
  })

  it('draws a pack once: a redraw reuses the stored file', async () => {
    const { svc, ctx, p, composer } = await crowded()
    const v1 = await svc.generate(ctx, p.id)
    const v2 = await svc.generate(ctx, p.id)
    expect(v2.referenceImagePaths).toEqual(v1.referenceImagePaths)
    expect(composer!.calls).toHaveLength(1)
    expect(panelImages(ctx, p.id).filter((f) => f.startsWith('pack-'))).toHaveLength(1)
  })

  it('tells the checker whose sheet is where on the pack', async () => {
    const { svc, ctx, p, m, vision } = await crowded({ vision: true })
    const v = await svc.generate(ctx, p.id)
    const sent = vision.requests[0].messages[0] as { text: string; imagePaths: string[] }
    expect(sent.imagePaths).toEqual([...v.referenceImagePaths, v.imagePath])
    expect(sent.imagePaths[0]).toBe(m.imagePath)
    expect(sent.text).toContain("2. Reference: character sheets, each labeled with the person's name: Zed (left), Kai (right)\n")
    expect(sent.text).not.toContain('(no reference image)')
  })

  it("follows the image model's cap at every draw: a lower cap packs more of the cast", async () => {
    const { svc, ctx, p, m, b, previousImage, maxRefs, composer } = await crowded()
    const packed = (v: { referenceImagePaths: string[] }) => v.referenceImagePaths.map((r) => (r.startsWith(`panels/${p.id}/pack-`) ? 'pack' : r))
    const cells = () => composer!.calls.at(-1)!.plan.cells.map((c) => c.name)

    expect(packed(await svc.generate(ctx, p.id))).toEqual([m.imagePath, 'pack', b.imagePath, previousImage])
    expect(cells()).toEqual(['Zed', 'Kai'])
    maxRefs.image = 2
    expect(packed(await svc.generate(ctx, p.id))).toEqual(['pack', b.imagePath])
    expect(cells()).toEqual(['Mina', 'Zed', 'Kai'])
    maxRefs.image = 1
    const one = await svc.generate(ctx, p.id)
    expect(packed(one)).toEqual(['pack'])
    expect(one.prompt).toContain('- Kestrel blaster (no reference image): ')
    // The same three sheets: the pack drawn at a cap of 2 is reused.
    expect(composer!.calls).toHaveLength(2)
    maxRefs.image = 5
    expect(packed(await svc.generate(ctx, p.id))).not.toContain('pack')
    expect(composer!.calls).toHaveLength(2)
  })

  it('leaves a panel under the cap as it was', async () => {
    const { svc, ctx, epi, m, z, composer } = await crowded()
    const p = (await svc.create(ctx, draft(epi.id, { characters: [castOf(m), castOf(z)] }), USER)).panel
    const v = await svc.generate(ctx, p.id)
    expect(v.referenceImagePaths.slice(0, 2)).toEqual([m.imagePath, z.imagePath])
    expect(v.prompt).toContain(`\n[CHARACTERS] ${CAST_IDENTITY_NOTE}\n`)
    expect(composer!.calls).toEqual([])
  })

  it('never packs for an edit, which drops over its cap as before', async () => {
    const { svc, ctx, p, m, z, maxRefs, composer, calls } = await crowded()
    await svc.generate(ctx, p.id)
    maxRefs.imageEdit = 2
    const v = await svc.editImage(ctx, p.id, 'make it rain')
    expect(v.referenceImagePaths).toEqual([m.imagePath, z.imagePath])
    expect(calls.find((c) => c.fn === 'edit')!.req.references.map((r) => r.label)).toEqual(['Mina', 'Zed'])
    expect(composer!.calls).toHaveLength(1)
  })

  it('drops references as before when the pack cannot be drawn, or with no composer', async () => {
    const failing = createFakePackComposer()
    failing.failWith = new Error('no canvas')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const broken = await crowded({ packComposer: failing })
    const v = await broken.svc.generate(broken.ctx, broken.p.id)
    expect(v.status).toBe('ready')
    expect(v.referenceImagePaths).toEqual([broken.m.imagePath, broken.z.imagePath, broken.k.imagePath, broken.b.imagePath])
    expect(v.prompt).toContain('previous panel (no reference image)')
    expect(v.prompt).toContain(`\n[CHARACTERS] ${CAST_IDENTITY_NOTE}\n`)
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('the packed reference image could not be drawn'), failing.failWith)
    expect(panelImages(broken.ctx, broken.p.id).filter((f) => f.startsWith('pack-'))).toEqual([])
    await tp?.cleanup()

    const none = await crowded({ packComposer: null })
    const plain = await none.svc.generate(none.ctx, none.p.id)
    expect(plain.prompt).toBe(v.prompt)
  })
})

describe('PanelService previewPrompt and creation with a sketch', () => {
  /** Panels with a ready picture, to choose from or to follow. */
  async function withPictures(count: number) {
    const rig = await setup()
    const made: Panel[] = []
    for (let i = 0; i < count; i++) {
      const p = (await rig.svc.create(rig.ctx, draft(rig.epi.id), USER)).panel
      await rig.svc.uploadImage(rig.ctx, p.id, nextPng(), 'png')
      made.push(await rig.svc.get(rig.ctx, p.id))
    }
    rig.events.length = 0
    return { ...rig, made, image: (x: Panel): string => x.versions[0].imagePath as string }
  }

  it('previews without writing anything', async () => {
    const { svc, epi, ctx, events, episodes } = await withPictures(1)
    const files = fs.readdirSync(ctx.paths.panelsDir()).sort()
    const before = await episodes.get(ctx, epi.id)
    const m = await mina(ctx)
    const preview = await svc.previewPrompt(ctx, draft(epi.id, { characters: [castOf(m)], description: 'Mina waves.' }), true)
    expect(preview.prompt).toContain('[ACTION] Mina waves.')
    expect(preview.prompt).toContain('[LAYOUT]')
    expect(preview.references.map((r) => r.label)).toEqual(['Mina', 'layout sketch', 'previous panel'])
    expect(preview.droppedPanelIds).toEqual([])
    expect(events).toEqual([])
    expect(fs.readdirSync(ctx.paths.panelsDir()).sort()).toEqual(files)
    expect(await episodes.get(ctx, epi.id)).toEqual(before)
  })

  it('leaves the layout line out when there is no sketch', async () => {
    const { svc, epi, ctx } = await withPictures(0)
    expect((await svc.previewPrompt(ctx, draft(epi.id), false)).prompt).not.toContain('[LAYOUT]')
  })

  it('lists the chosen panels the model has no room for', async () => {
    const { svc, epi, ctx, made, maxRefs } = await withPictures(3)
    maxRefs.image = 2
    const preview = await svc.previewPrompt(ctx, draft(epi.id, { referencePanelIds: made.map((p) => p.id), afterPanelId: null }), false)
    expect(preview.references).toEqual([{ label: 'panel the user chose' }, { label: 'panel the user chose' }])
    expect(preview.droppedPanelIds).toEqual([made[2].id])
  })

  it('does not call a missing or pictureless chosen panel dropped', async () => {
    const { svc, epi, ctx, made } = await withPictures(1)
    const bare = (await svc.create(ctx, draft(epi.id), USER)).panel
    const preview = await svc.previewPrompt(ctx, draft(epi.id, { referencePanelIds: ['pnl_ffffffffff', bare.id, made[0].id], afterPanelId: null }), false)
    expect(preview.references).toEqual([{ label: 'panel the user chose' }])
    expect(preview.droppedPanelIds).toEqual([])
  })

  it('uses the panel it will follow for continuity', async () => {
    const { svc, epi, ctx, made, image } = await withPictures(2)
    const request = async (over: Partial<PanelDraft>) => {
      const { prompt } = await svc.previewPrompt(ctx, draft(epi.id, over), false)
      return prompt
    }
    // The strip's last panel by default, the anchor when there is one, nothing at the start.
    expect(await request({})).toContain('Continues directly from the previous panel')
    const after = await svc.previewPrompt(ctx, draft(epi.id, { afterPanelId: made[0].id }), false)
    expect(after.references).toEqual([{ label: 'previous panel' }])
    expect((await svc.previewPrompt(ctx, draft(epi.id, { afterPanelId: null }), false)).references).toEqual([])
    // The same prompt a real draw of a panel placed there would send.
    const placed = (await svc.create(ctx, draft(epi.id, { afterPanelId: made[0].id }), USER)).panel
    const v = await svc.generate(ctx, placed.id)
    expect(v.referenceImagePaths).toEqual([image(made[0])])
    expect(v.prompt).toBe(after.prompt)
  })

  it('follows an earlier panel in the same location, as a draw would', async () => {
    const { svc, epi, ctx, locations } = await withPictures(0)
    const stockroom = await placeWithoutPicture(locations, ctx, 'Stockroom')
    const street = await placeWithoutPicture(locations, ctx, 'Street')
    const wide = (await svc.create(ctx, draft(epi.id, { shot: 'wide', location: stockroom.at() }), USER)).panel
    await svc.uploadImage(ctx, wide.id, nextPng(), 'png')
    const cutaway = (await svc.create(ctx, draft(epi.id, { shot: 'wide', location: street.at() }), USER)).panel
    await svc.uploadImage(ctx, cutaway.id, nextPng(), 'png')
    const { prompt, references } = await svc.previewPrompt(ctx, draft(epi.id, { location: stockroom.at() }), false)
    expect(prompt).toContain('[CONTINUITY] Same place as an earlier panel (reference image 1).')
    expect(references).toEqual([{ label: 'earlier panel in the same place' }])
  })

  it('previews the composed prompt even when the draft has its own', async () => {
    const { svc, epi, ctx } = await withPictures(0)
    const plain = await svc.previewPrompt(ctx, draft(epi.id), false)
    const own = await svc.previewPrompt(ctx, draft(epi.id, { promptOverride: 'A cat on a roof.' }), false)
    expect(own.prompt).toBe(plain.prompt)
    expect(own.prompt).toContain('[ACTION] A door opens.')
  })

  it('refuses an anchor panel that is not in the episode, as create does', async () => {
    const { svc, epi, ctx } = await withPictures(1)
    await expect(svc.previewPrompt(ctx, draft(epi.id, { afterPanelId: 'pnl_ffffffffff' }), false)).rejects.toThrow('Unknown panel: pnl_ffffffffff')
  })

  it('leaves no panel file or folder when inserting into the episode fails after the sketch is stored', async () => {
    const { svc, epi, episodes, ctx } = await withPictures(0)
    vi.spyOn(episodes, 'insertPanel').mockRejectedValueOnce(new Error('episode locked'))
    await expect(svc.create(ctx, draft(epi.id), { ...USER, sketch: PNG })).rejects.toThrow('episode locked')
    expect(fs.readdirSync(ctx.paths.panelsDir())).toEqual([])
  })

  it('still removes the folder when removing the panel file fails', async () => {
    const { svc, epi, episodes, ctx } = await withPictures(0)
    vi.spyOn(episodes, 'insertPanel').mockRejectedValueOnce(new Error('episode locked'))
    const rm = fs.promises.rm
    vi.spyOn(fs.promises, 'rm').mockImplementation(async (p, o) => {
      if (String(p).endsWith('.json')) throw new Error('locked file')
      return rm(p, o)
    })
    await expect(svc.create(ctx, draft(epi.id), { ...USER, sketch: PNG })).rejects.toThrow('episode locked')
    const left = fs.readdirSync(ctx.paths.panelsDir())
    expect(left.filter((n) => !n.endsWith('.json'))).toEqual([])
  })

  it('reports a compose error as a rejection', async () => {
    const { svc, epi, ctx } = await withPictures(0)
    await expect(svc.previewPrompt(ctx, draft(epi.id, { characters: [{ ...castOf(await mina(ctx)), characterId: 'chr_ffffffffff' }] }), false)).rejects.toThrow('Unknown character')
  })

  it('stores the chosen panels once each, in the order first chosen', async () => {
    const { svc, epi, ctx, made, calls } = await withPictures(2)
    const [a, b] = made
    const { panel } = await svc.create(ctx, draft(epi.id, { referencePanelIds: [a.id, b.id, a.id, b.id] }), USER)
    expect(panel.referencePanelIds).toEqual([a.id, b.id])
    // A file written with a repeat still sends each picture once.
    await writeJsonAtomic(ctx.paths.panelFile(panel.id), { ...panel, referencePanelIds: [b.id, b.id, a.id] })
    const v = await svc.generate(ctx, panel.id)
    // The last picture is the previous panel (b again), which the draft's choices do not repeat.
    expect(v.referenceImagePaths).toEqual([b.versions[0].imagePath, a.versions[0].imagePath, b.versions[0].imagePath])
    expect(calls.at(-1)?.req.references.map((r) => r.label)).toEqual(['panel the user chose', 'panel the user chose', 'previous panel'])
  })

  it('create stores the sketch before drawing', async () => {
    const { svc, epi, ctx } = await withPictures(0)
    const { panel } = await svc.create(ctx, draft(epi.id), { ...USER, sketch: PNG })
    expect(panel.sketchPath).toMatch(new RegExp(`^panels/${panel.id}/sketch-.*\.png$`))
    expect(fs.existsSync(ctx.paths.resolveAsset(panel.sketchPath as string))).toBe(true)
    const v = await svc.generate(ctx, panel.id)
    expect(v.referenceImagePaths).toContain(panel.sketchPath)
    expect(await svc.get(ctx, panel.id)).toMatchObject({ sketchPath: panel.sketchPath })
  })

  it('create leaves nothing behind when the sketch is refused', async () => {
    const { svc, epi, ctx, episodes, trashed } = await withPictures(0)
    disk.failFileWrites = 1
    await expect(svc.create(ctx, draft(epi.id), { ...USER, sketch: PNG })).rejects.toThrow('no space left on device')
    expect(fs.readdirSync(ctx.paths.panelsDir())).toEqual([])
    expect((await episodes.get(ctx, epi.id)).panelIds).toEqual([])
    expect(trashed).toEqual([])
  })
})

describe('PanelService panel review', () => {
  const MAJOR = { severity: 'major' as const, area: 'camera' as const, problem: 'Asked low, drawn at eye level.', fix: 'The camera lies on the floor at her boots, pointing up.' }
  const fixReview = { verdict: 'fix' as const, issues: [MAJOR], skipped: false, note: '' }
  const passReview = { verdict: 'pass' as const, issues: [], skipped: false, note: '' }

  /**
   * A reviewer that answers from `replies` in order (pass when they run out) and records what it was asked. `during`,
   * when set, runs inside each review: what the user does while the model looks.
   */
  function stubReviewer(replies: ReviewResult[]) {
    const asked: Parameters<PanelReviewer['review']>[1][] = []
    const hooks: { during: (() => Promise<unknown>) | null } = { during: null }
    const reviewer = {
      review: vi.fn(async (_ctx: ProjectContext, input: Parameters<PanelReviewer['review']>[1]) => {
        asked.push(input)
        await hooks.during?.()
        return replies.shift() ?? passReview
      })
    }
    return { reviewer, asked, hooks }
  }

  async function withReviewer(replies: ReviewResult[], over: (m: Cast) => Partial<PanelDraft> = () => ({})) {
    const stub = stubReviewer(replies)
    const t = await setup({ reviewer: stub.reviewer })
    const m = await mina(t.ctx)
    const first = (await t.svc.create(t.ctx, draft(t.epi.id, { characters: [castOf(m)] }), USER)).panel
    await t.svc.generate(t.ctx, first.id)
    const p = (await t.svc.create(t.ctx, draft(t.epi.id, { characters: [castOf(m)], ...over(m) }), USER)).panel
    return { ...t, ...stub, first, p }
  }

  it('review() records the verdict on the current version and sends the panel before as context', async () => {
    const { svc, ctx, p, first, asked } = await withReviewer([fixReview])
    const drawn = await svc.generate(ctx, p.id)
    const v = await svc.review(ctx, p.id)
    expect(v).toMatchObject({ id: drawn.id, review: fixReview })
    expect((await svc.get(ctx, p.id)).versions.find((x) => x.id === drawn.id)?.review).toEqual(fixReview)
    expect(asked[0]).toMatchObject({ imageRelPath: drawn.imagePath, previous: { panel: { id: first.id } }, next: null })
    expect(asked[0].previous?.imageRelPath).toMatch(/^panels\//)
  })

  it("review() tells the reviewer the panel's share of its row, which sizes its bubbles", async () => {
    const alone = await withReviewer([])
    await alone.svc.generate(alone.ctx, alone.p.id)
    await alone.svc.review(alone.ctx, alone.p.id)
    expect(alone.asked[0].rowShare).toBe(1)
    const beside = await withReviewer([], () => ({ beside: true }))
    await beside.svc.generate(beside.ctx, beside.p.id)
    await beside.svc.review(beside.ctx, beside.p.id)
    // Two 2:3 panels share the row: about half of it each, less the gap between them.
    expect(beside.asked[0].rowShare).toBeGreaterThan(0.45)
    expect(beside.asked[0].rowShare).toBeLessThan(0.5)
  })

  it('review() refuses a panel without a ready image', async () => {
    const { svc, ctx, p } = await withReviewer([])
    await expect(svc.review(ctx, p.id)).rejects.toThrow(`Panel ${p.id} has no ready image to review`)
  })

  it('generate() reviews nothing while the project has autoReview off', async () => {
    const { svc, ctx, p, reviewer } = await withReviewer([fixReview])
    const v = await svc.generate(ctx, p.id)
    expect(reviewer.review).not.toHaveBeenCalled()
    expect(v.review).toBeUndefined()
  })

  it('with autoReview, a passing review keeps the drawing and is recorded on it', async () => {
    const { svc, ctx, p, store, reviewer } = await withReviewer([passReview])
    await store.updateMeta(ctx, { autoReview: true })
    const v = await svc.generate(ctx, p.id)
    expect(reviewer.review).toHaveBeenCalledTimes(1)
    expect(v.review).toEqual(passReview)
    expect((await svc.get(ctx, p.id)).versions).toHaveLength(1)
  })

  it("with autoReview, a review with a major issue redraws once with the issue's fix, and the redraw is reviewed too", async () => {
    const { svc, ctx, p, store, reviewer } = await withReviewer([fixReview, fixReview])
    await store.updateMeta(ctx, { autoReview: true })
    const v = await svc.generate(ctx, p.id)
    const panel = await svc.get(ctx, p.id)
    expect(panel.versions).toHaveLength(2)
    expect(panel.versions[1].prompt).toBe(`${panel.versions[0].prompt}
[FIX] Fix these problems with the last attempt: ${MAJOR.problem} Fix: ${MAJOR.fix}`)
    // The first review says its fix went into the redraw; the redraw's own review is as the reviewer gave it.
    expect(panel.versions.map((x) => x.review)).toEqual([{ ...fixReview, issues: [{ ...MAJOR, applied: 'redraw' }] }, fixReview])
    // One redraw at most, even when the redraw still has a major issue.
    expect(reviewer.review).toHaveBeenCalledTimes(2)
    expect(v.id).toBe(panel.versions[1].id)
    expect(panel.currentVersionId).toBe(panel.versions[1].id)
  })

  describe('routing by area', () => {
    /** Mina's face, high in the panel: a worm's-eye. */
    const FACE = { left: 0.3, top: 0.05, right: 0.7, bottom: 0.3 }
    const BUBBLES = { severity: 'major' as const, area: 'bubbles' as const, problem: 'Line 1 sits over her face.', fix: 'Move it to the dark canopy beside her head.', region: FACE }
    const ACTING = { severity: 'major' as const, area: 'acting' as const, problem: 'A stock neutral stare where the text says bored.', fix: 'expression: half-lidded, bored, looking past the reader' }
    const fix = (...issues: ReviewResult['issues']): ReviewResult => ({ verdict: 'fix', issues, skipped: false, note: '' })
    const lines = (m: Cast): Partial<PanelDraft> => ({
      dialogue: [
        { speakerId: m.id, kind: 'speech', text: 'Move.' },
        { speakerId: null, kind: 'narration', text: 'She did not slow down.' }
      ]
    })
    const clearOf = (panel: Panel, region: typeof FACE): boolean =>
      panel.dialogue.every((d) => {
        const b = placedBubbleBox(d, d.placement!, panel.aspect)
        return b.right <= region.left || b.left >= region.right || b.bottom <= region.top || b.top >= region.bottom
      })

    it('moves bubbles that cover a face instead of redrawing: every line is placed clear of it, in reading order', async () => {
      const { svc, ctx, p, store, reviewer } = await withReviewer([fix(BUBBLES)], lines)
      await store.updateMeta(ctx, { autoReview: true })
      const v = await svc.generate(ctx, p.id)
      const panel = await svc.get(ctx, p.id)
      expect(panel.versions).toHaveLength(1)
      expect(reviewer.review).toHaveBeenCalledTimes(1)
      expect(panel.dialogue.every((d) => d.placement !== null)).toBe(true)
      expect(panel.dialogue[0].placement!.y).toBeLessThan(panel.dialogue[1].placement!.y)
      expect(clearOf(panel, FACE)).toBe(true)
      expect(v.review).toEqual(fix({ ...BUBBLES, applied: 'bubbles' }))
      expect(panel.versions[0].review).toEqual(v.review)
    })

    it("keeps moved bubbles off every face in the review's keepClear, not only the covered one", async () => {
      // A second face just below the first, where the bubbles would otherwise go.
      const other = { left: 0, top: 0.3, right: 1, bottom: 0.5 }
      const { svc, ctx, p, store } = await withReviewer([{ ...fix(BUBBLES), keepClear: [FACE, other] }], lines)
      await store.updateMeta(ctx, { autoReview: true })
      const v = await svc.generate(ctx, p.id)
      const panel = await svc.get(ctx, p.id)
      expect(panel.dialogue.every((d) => d.placement !== null)).toBe(true)
      expect(clearOf(panel, FACE)).toBe(true)
      expect(clearOf(panel, other)).toBe(true)
      expect(v.review?.keepClear).toEqual([FACE, other])
      expect(v.review?.issues).toEqual([{ ...BUBBLES, applied: 'bubbles' }])
    })

    it("redraws once with only the redraw fixes, then moves the bubbles by the redraw's own review", async () => {
      const moved = { ...BUBBLES, region: { left: 0.55, top: 0, right: 0.95, bottom: 0.2 } }
      const { svc, ctx, p, store } = await withReviewer([fix(MAJOR, BUBBLES), fix(moved)], lines)
      await store.updateMeta(ctx, { autoReview: true })
      const v = await svc.generate(ctx, p.id)
      const panel = await svc.get(ctx, p.id)
      expect(panel.versions).toHaveLength(2)
      expect(panel.versions[1].prompt).toBe(`${panel.versions[0].prompt}
[FIX] Fix these problems with the last attempt: ${MAJOR.problem} Fix: ${MAJOR.fix}`)
      expect(panel.versions[0].review?.issues).toEqual([{ ...MAJOR, applied: 'redraw' }, BUBBLES])
      expect(v.review?.issues).toEqual([{ ...moved, applied: 'bubbles' }])
      expect(clearOf(panel, moved.region)).toBe(true)
    })

    it('leaves an acting issue for the director: no redraw, no bubble moved, nothing marked done', async () => {
      const { svc, ctx, p, store } = await withReviewer([fix(ACTING)], lines)
      await store.updateMeta(ctx, { autoReview: true })
      const v = await svc.generate(ctx, p.id)
      const panel = await svc.get(ctx, p.id)
      expect(panel.versions).toHaveLength(1)
      expect(panel.dialogue.map((d) => d.placement)).toEqual([null, null])
      expect(v.review).toEqual(fix(ACTING))
    })

    it('moves nothing for a bubbles issue without a region, and never redraws for it', async () => {
      const { region: _, ...blind } = BUBBLES
      const { svc, ctx, p, store } = await withReviewer([fix(blind)], lines)
      await store.updateMeta(ctx, { autoReview: true })
      const v = await svc.generate(ctx, p.id)
      const panel = await svc.get(ctx, p.id)
      expect(panel.versions).toHaveLength(1)
      expect(panel.dialogue.map((d) => d.placement)).toEqual([null, null])
      expect(v.review).toEqual(fix(blind))
    })

    it('keeps a line the user edited while the review ran: its bubbles are not moved over the edit', async () => {
      const { svc, ctx, p, store, hooks } = await withReviewer([fix(BUBBLES)], lines)
      await store.updateMeta(ctx, { autoReview: true })
      // As many lines as before, so only the dialogue itself tells the edit apart.
      const edited = [{ speakerId: null, kind: 'narration' as const, text: 'Later.' }, { speakerId: null, kind: 'narration' as const, text: 'Much later.' }]
      hooks.during = () => svc.update(ctx, p.id, { dialogue: edited }, USER)
      const v = await svc.generate(ctx, p.id)
      const panel = await svc.get(ctx, p.id)
      expect(panel.dialogue.map((d) => [d.text, d.placement])).toEqual([['Later.', null], ['Much later.', null]])
      expect(v.review).toEqual(fix(BUBBLES))
    })
  })
})

