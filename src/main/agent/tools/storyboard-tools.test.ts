import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Panel, ToolResult } from '@shared/types'
import { STORYBOARD_LEAD } from '../../domain/prompts'
import { testServices, type TestServices } from '../../test/test-services'
import { buildAgentTools } from '.'
import { buildPanelChatTools } from './panel-chat-tools'
import type { ToolContext } from './registry'
import { DRAW_STORYBOARD_NEXT, storyboardFailedWarning, userSketchRefusal } from './storyboard-tools'

let s: TestServices | undefined
afterEach(async () => {
  vi.restoreAllMocks()
  await s?.cleanup()
  s = undefined
})

let n = 0
const call = (name: string, input: unknown) => ({ id: `call_${++n}`, name, input })
const json = (r: ToolResult): Record<string, any> => JSON.parse(r.content)

async function setup() {
  s = await testServices()
  const services = s
  const ctx = await services.projects.create({ title: 'Moon Diary' })
  const toolCtx: ToolContext = { project: ctx, services, signal: new AbortController().signal, threadKey: 'ses_0000000001' }
  const run = (name: string, input: unknown): Promise<ToolResult> => buildAgentTools({ vision: true }).execute(call(name, input), toolCtx)
  const chat = (panelId: string, name: string, input: unknown = {}): Promise<ToolResult> => buildPanelChatTools(panelId, { vision: true }).execute(call(name, input), { ...toolCtx, threadKey: `panel:${panelId}` })
  const [episode] = await services.episodes.list(ctx)
  const prompts: string[] = []
  const generate = services.images.generate.bind(services.images)
  vi.spyOn(services.images, 'generate').mockImplementation((c, req) => {
    prompts.push(req.prompt)
    return generate(c, req)
  })
  const draft = { episodeId: episode.id, description: 'Low angle from the floor: the door swings open.', setting: 'Hallway, night', shot: 'wide', characters: [], dialogue: [] }
  const panel = (id: string): Promise<Panel> => services.panels.get(ctx, id)
  const storyboardOn = () => services.projects.updateMeta(ctx, { storyboard: true })
  return { services, ctx, run, chat, draft, panel, prompts, storyboardOn }
}

describe('create_panel with Storyboard on', () => {
  it('draws the thumbnail, then the picture from it, and shows the agent both', async () => {
    const { run, draft, panel, prompts, storyboardOn } = await setup()
    await storyboardOn()
    const r = await run('create_panel', draft)
    expect(r.ok, r.content).toBe(true)
    const out = json(r)
    const stored = await panel(out.panelId)
    expect(prompts.map((p) => p.startsWith(STORYBOARD_LEAD))).toEqual([true, false])
    expect(out.storyboard).toEqual({ status: 'ready', error: null, sketchPath: stored.sketchPath })
    expect(stored.versions[0].referenceImagePaths).toEqual([stored.sketchPath])
    expect(r.images).toEqual([stored.sketchPath, stored.versions[0].imagePath])
  })

  it('warns when the thumbnail failed and the picture was drawn without it', async () => {
    const { services, run, draft, storyboardOn } = await setup()
    await storyboardOn()
    const generate = services.images.generate
    vi.mocked(generate).mockRejectedValueOnce(new Error('Gemini says no'))
    const out = json(await run('create_panel', draft))
    expect(out.status).toBe('ready')
    expect(out.storyboard).toMatchObject({ status: 'failed', sketchPath: null })
    expect(out.warnings).toContain(storyboardFailedWarning('Gemini says no'))
  })

  it('says nothing of a storyboard with the switch off', async () => {
    const { run, draft, prompts } = await setup()
    const out = json(await run('create_panel', draft))
    expect(out).not.toHaveProperty('storyboard')
    expect(prompts.map((p) => p.startsWith(STORYBOARD_LEAD))).toEqual([false])
  })
})

describe('draw_storyboard', () => {
  it("keeps a thumbnail as the panel's sketch without drawing a picture, and regenerate_panel draws from it", async () => {
    const { run, draft, panel, prompts } = await setup()
    const made = json(await run('create_panel', draft))
    const r = await run('draw_storyboard', { panelId: made.panelId, note: 'camera on the floor' })
    expect(r.ok, r.content).toBe(true)
    const stored = await panel(made.panelId)
    expect(json(r)).toEqual({ panelId: made.panelId, storyboard: 'ready', error: null, sketchPath: stored.sketchPath, next: DRAW_STORYBOARD_NEXT })
    expect(r.images).toEqual([stored.sketchPath])
    expect(stored.versions).toHaveLength(1)
    expect(prompts[1]).toContain('Also: camera on the floor.')
    const again = json(await run('regenerate_panel', { panelId: made.panelId }))
    expect((await panel(made.panelId)).versions.at(-1)?.referenceImagePaths).toEqual([stored.sketchPath])
    expect(again.status).toBe('ready')
  })

  it("refuses to replace a sketch the user drew", async () => {
    const { services, ctx, run, draft } = await setup()
    const made = json(await run('create_panel', draft))
    const png = await services.images.generate(ctx, { prompt: 'x', references: [], aspect: '2:3' })
    await services.panels.saveSketch(ctx, made.panelId, png.data)
    expect(await run('draw_storyboard', { panelId: made.panelId })).toMatchObject({ ok: false, content: userSketchRefusal(made.panelId) })
  })

  it('is in the panel chat too, and its redraw shows the thumbnail it drew first', async () => {
    const { run, chat, draft, panel, storyboardOn } = await setup()
    const made = json(await run('create_panel', draft))
    const drawn = await chat(made.panelId, 'draw_storyboard')
    expect(drawn.ok, drawn.content).toBe(true)
    expect(json(drawn)).toMatchObject({ storyboard: 'ready', next: DRAW_STORYBOARD_NEXT.replace('regenerate_panel', 'regenerate_image') })
    await storyboardOn()
    await run('update_panel', { panelId: made.panelId, patch: { description: 'High angle: the door swings open.' } })
    const redrawn = await chat(made.panelId, 'regenerate_image')
    const stored = await panel(made.panelId)
    expect(json(redrawn).storyboard).toEqual({ status: 'ready', error: null, sketchPath: stored.sketchPath })
    expect(redrawn.images?.[0]).toBe(stored.sketchPath)
  })
})
