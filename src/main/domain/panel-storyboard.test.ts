import fs from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'
import type { PanelDraft } from '@shared/types'
import type { ModelRegistry } from '../models/registry'
import { ProviderError, type ImageProvider, type ImageRequest, type ImageResult } from '../models/providers/types'
import { encodeSolidPng } from '../models/providers/png'
import { tempProject, type TempProject } from '../test/temp-project'
import { CharacterService } from './character-service'
import { EpisodeService } from './episode-service'
import { createIdentityImageOps, type ImageOps } from './image-ops'
import { ImageService } from './image-service'
import { ItemService } from './item-service'
import { PanelService } from './panel-service'
import { STORYBOARD_LEAD } from './prompts'
import { SKETCHED_MEANWHILE, type StoryboardResult } from './panel-storyboard'

let tp: TempProject | undefined
afterEach(async () => {
  await tp?.cleanup()
  tp = undefined
})

let counter = 0
const nextPng = (w = 2, h = 3): Buffer => encodeSolidPng(w, h, [++counter % 250, 9, 9])

async function setup(opts: { imageOps?: Pick<ImageOps, 'crop' | 'size'> } = {}) {
  const t = await tempProject()
  tp = t
  const calls: ImageRequest[] = []
  const behavior = { generate: async (_req: ImageRequest): Promise<ImageResult> => ({ mime: 'image/png', data: nextPng() }) }
  const registry = { resolve: () => ({ endpoint: { kind: 'mock', options: {} }, model: { maxReferenceImages: 4 }, apiKey: null }) } as unknown as ModelRegistry
  const provider: ImageProvider = {
    generate: (req) => {
      calls.push(req)
      return behavior.generate(req)
    },
    edit: async () => ({ mime: 'image/png', data: nextPng() })
  }
  const images = new ImageService({ registry, imageOps: createIdentityImageOps(), createImageProvider: () => provider })
  const trash = async (p: string): Promise<void> => fs.promises.rm(p, { recursive: true, force: true })
  const episodes = new EpisodeService({ bus: t.bus })
  const none = { panelsUsingCharacter: async () => [], panelsUsingVariation: async () => [], panelsUsingItem: async () => [], panelsUsingItemUsage: async () => [] }
  const characters = new CharacterService({ bus: t.bus, images, projects: t.store, trash, usage: none })
  const items = new ItemService({ bus: t.bus, images, projects: t.store, trash, usage: none })
  const svc = new PanelService({ bus: t.bus, projects: t.store, episodes, characters, items, images, trash, imageOps: opts.imageOps })
  const [epi] = await episodes.list(t.ctx)
  const draft = (over: Partial<PanelDraft> = {}): PanelDraft => ({ episodeId: epi.id, description: 'Low angle: a door opens.', setting: 'Hallway', shot: 'medium', characters: [], dialogue: [], ...over })
  const created = async (over: Partial<PanelDraft> = {}) => (await svc.create(t.ctx, draft(over), { createdBy: 'ai', strictMentions: true, strictSheets: true })).panel
  const storyboardOn = () => t.store.updateMeta(t.ctx, { storyboard: true })
  return { svc, ctx: t.ctx, store: t.store, calls, behavior, created, storyboardOn }
}

describe('PanelService.drawStoryboard', () => {
  it('draws a pencil thumbnail with no references and keeps it as the panel sketch, with the fields it was drawn from', async () => {
    const { svc, ctx, calls, created } = await setup()
    const p = await created()
    const result = await svc.drawStoryboard(ctx, p.id, { note: 'door wide open' })
    expect(result.status).toBe('ready')
    expect(result.sketchPath).toMatch(new RegExp(`^panels/${p.id}/sketch-[a-z0-9]+\\.png$`))
    expect(calls).toHaveLength(1)
    expect(calls[0].references).toEqual([])
    expect(calls[0].prompt.startsWith(STORYBOARD_LEAD)).toBe(true)
    expect(calls[0].prompt).toContain('Also: door wide open.')
    const stored = await svc.get(ctx, p.id)
    expect(stored.sketchPath).toBe(result.sketchPath)
    expect(stored.sketchStoryboard?.description).toBe('Low angle: a door opens.')
    expect(stored.versions).toEqual([])
  })

  it('reports a failed thumbnail and keeps the sketch the panel had', async () => {
    const { svc, ctx, created, behavior } = await setup()
    const p = await created()
    behavior.generate = async () => {
      throw new ProviderError('bad_request', 'Gemini refused')
    }
    const result = await svc.drawStoryboard(ctx, p.id)
    expect(result).toMatchObject({ status: 'failed', sketchPath: null })
    expect(result.error).toContain('Gemini refused')
    expect((await svc.get(ctx, p.id)).sketchPath ?? null).toBeNull()
  })

  it('drops the thumbnail when the user saved a sketch while it was drawn', async () => {
    const { svc, ctx, created, behavior } = await setup()
    const p = await created()
    let userSketch: string | null = null
    behavior.generate = async () => {
      userSketch = (await svc.saveSketch(ctx, p.id, nextPng())).sketchPath ?? null
      return { mime: 'image/png', data: nextPng() }
    }
    const result = await svc.drawStoryboard(ctx, p.id)
    expect(result).toEqual({ status: 'failed', error: SKETCHED_MEANWHILE, sketchPath: userSketch })
    const stored = await svc.get(ctx, p.id)
    expect(stored.sketchPath).toBe(userSketch)
    expect(stored.sketchStoryboard ?? null).toBeNull()
  })

  it("cuts the model's image to the panel's shape, centred", async () => {
    const crops: unknown[] = []
    const ops = { size: () => ({ width: 300, height: 300 }), crop: (data: Buffer, area: unknown) => (crops.push(area), data) }
    const { svc, ctx, created } = await setup({ imageOps: ops })
    const p = await created({ aspect: '2:3' })
    await svc.drawStoryboard(ctx, p.id)
    expect(crops).toEqual([{ x: (1 - 2 / 3) / 2, y: 0, width: 2 / 3, height: 1 }])
  })
})

describe('PanelService.generate with Storyboard on', () => {
  it('draws the thumbnail first and the picture from it, as the layout sketch', async () => {
    const { svc, ctx, calls, created, storyboardOn } = await setup()
    await storyboardOn()
    const p = await created()
    const seen: StoryboardResult[] = []
    const v = await svc.generate(ctx, p.id, { onStoryboard: (r) => seen.push(r) })
    expect(calls).toHaveLength(2)
    expect(calls[0].prompt.startsWith(STORYBOARD_LEAD)).toBe(true)
    expect(v.status).toBe('ready')
    expect(seen).toEqual([{ status: 'ready', error: null, sketchPath: (await svc.get(ctx, p.id)).sketchPath }])
    expect(v.referenceImagePaths).toEqual([seen[0].sketchPath])
    expect(v.prompt).toContain('[LAYOUT] Follow the rough composition of the sketch (reference image 1)')
  })

  it('reuses a thumbnail drawn from the same fields, and draws a new one when they changed', async () => {
    const { svc, ctx, calls, created, storyboardOn } = await setup()
    await storyboardOn()
    const p = await created()
    await svc.generate(ctx, p.id)
    const first = (await svc.get(ctx, p.id)).sketchPath
    await svc.generate(ctx, p.id)
    expect(calls.map((c) => c.prompt.startsWith(STORYBOARD_LEAD))).toEqual([true, false, false])
    expect((await svc.get(ctx, p.id)).sketchPath).toBe(first)
    await svc.update(ctx, p.id, { description: 'High angle: a door opens.' }, { strictMentions: true, strictSheets: true })
    await svc.generate(ctx, p.id)
    expect(calls.map((c) => c.prompt.startsWith(STORYBOARD_LEAD))).toEqual([true, false, false, true, false])
    expect((await svc.get(ctx, p.id)).sketchPath).not.toBe(first)
  })

  it("never replaces a sketch the user drew, and draws no thumbnail with Storyboard off", async () => {
    const { svc, ctx, calls, created, storyboardOn } = await setup()
    const off = await created()
    await svc.generate(ctx, off.id)
    expect(calls.map((c) => c.prompt.startsWith(STORYBOARD_LEAD))).toEqual([false])
    await storyboardOn()
    const p = await created()
    const { sketchPath } = await svc.saveSketch(ctx, p.id, nextPng())
    const v = await svc.generate(ctx, p.id)
    expect(calls.map((c) => c.prompt.startsWith(STORYBOARD_LEAD))).toEqual([false, false])
    expect(v.referenceImagePaths).toContain(sketchPath)
  })

  it('still draws the picture, with no sketch, when the thumbnail fails', async () => {
    const { svc, ctx, calls, created, storyboardOn, behavior } = await setup()
    await storyboardOn()
    const p = await created()
    behavior.generate = async (req) => {
      if (req.prompt.startsWith(STORYBOARD_LEAD)) throw new ProviderError('bad_request', 'no thumbnail today')
      return { mime: 'image/png', data: nextPng() }
    }
    const seen: StoryboardResult[] = []
    const v = await svc.generate(ctx, p.id, { onStoryboard: (r) => seen.push(r) })
    expect(calls).toHaveLength(2)
    expect(v.status).toBe('ready')
    expect(v.prompt).not.toContain('[LAYOUT]')
    expect(seen[0].status).toBe('failed')
  })
})
