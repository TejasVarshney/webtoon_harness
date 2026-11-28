import fs from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Panel, PanelDraft, ToolResult } from '@shared/types'
import { EntityNotFoundError } from '../../domain/errors'
import type { ProjectContext } from '../../storage/project-store'
import { testServices, type TestServices } from '../../test/test-services'
import { buildPanelChatTools } from './panel-chat-tools'
import type { ToolContext } from './registry'

let s: TestServices | undefined
afterEach(async () => {
  vi.restoreAllMocks()
  await s?.cleanup()
  s = undefined
})

let n = 0
const call = (name: string, input: unknown) => ({ id: `call_${++n}`, name, input })
const json = (r: ToolResult): Record<string, any> => JSON.parse(r.content)
const GHOST_VERSION = 'ver_ffffffffff'
const IMAGE_MODEL = 'mdl_000000000b'
const PLACEMENT_DOC = "placement is the bubble's centre as fractions of the panel (x across, y down), or null for automatic; leave it out to keep the line's current placement."

/** An image call that never answers on its own and rejects the way a provider does when its signal fires. */
function hangOnAbort(): (_ctx: ProjectContext, req: { signal?: AbortSignal }) => Promise<never> {
  return (_ctx, req) =>
    new Promise((_resolve, reject) => {
      req.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })))
    })
}

/** Three panels in one episode (p1, p2, p3), each with one ready image; the tools are bound to p2 unless said otherwise. */
async function setup(opts: { signal?: AbortSignal; vision?: boolean; realTrash?: boolean } = {}) {
  s = await testServices(opts.realTrash ? { trash: (p) => fs.promises.rm(p, { recursive: true, force: true }) } : {})
  const services = s
  const ctx = await services.projects.create({ title: 'Moon Diary' })
  const [episode] = await services.episodes.list(ctx)
  const made = await services.characters.create(ctx, { name: 'Mina', role: 'protagonist', appearanceLock: 'Mina LOCK' }, 'user')
  await services.characters.generateVariationImage(ctx, made.id, made.variations[0].id)
  const mina = await services.characters.get(ctx, made.id)
  const cast = [{ characterId: mina.id, variationId: mina.variations[0].id, action: '', expression: '', position: 'center' as const }]
  const draft = (description: string, o: Partial<PanelDraft> = {}): PanelDraft => ({ episodeId: episode.id, description, setting: 'Hall', shot: 'medium', characters: cast, dialogue: [], ...o })

  async function drawn(description: string, o: Partial<PanelDraft> = {}): Promise<Panel> {
    const { panel } = await services.panels.create(ctx, draft(description, o), { createdBy: 'ai', strictMentions: true, strictSheets: false })
    await services.panels.generate(ctx, panel.id)
    return services.panels.get(ctx, panel.id)
  }
  const p1 = await drawn('Mina waits.')
  const p2 = await drawn('Mina opens the door.')
  const p3 = await drawn('Mina steps outside.')

  const signal = opts.signal ?? new AbortController().signal
  const tools = (panelId = p2.id, vision = opts.vision ?? true) => buildPanelChatTools(panelId, { vision })
  const toolCtx: ToolContext = { project: ctx, services, signal, threadKey: `panel:${p2.id}` }
  const run = (name: string, input: unknown = {}, panelId = p2.id): Promise<ToolResult> => tools(panelId).execute(call(name, input), toolCtx)
  const panel = (id: string): Promise<Panel> => services.panels.get(ctx, id)
  return { s: services, ctx, episode, mina, cast, draft, drawn, p1, p2, p3, tools, toolCtx, run, panel }
}

describe('panel chat tools: the tool set', () => {
  it('offers exactly the seven panel-scoped tools, view_current_image only with vision', () => {
    // A dummy id is fine: building the registry does no I/O.
    expect(buildPanelChatTools('pnl_0000000000', { vision: true }).names()).toEqual([
      'get_panel_context',
      'view_current_image',
      'update_panel_fields',
      'regenerate_image',
      'draw_storyboard',
      'edit_image',
      'revert_to_version'
    ])
    expect(buildPanelChatTools('pnl_0000000000', { vision: false }).names()).toEqual(['get_panel_context', 'update_panel_fields', 'regenerate_image', 'draw_storyboard', 'edit_image', 'revert_to_version'])
  })

  it('takes no panel id in any input, and describes the inputs the model has to fill in', () => {
    const specs = buildPanelChatTools('pnl_0000000000', { vision: true }).specs()
    for (const spec of specs) {
      expect(spec.inputSchema, spec.name).not.toHaveProperty('properties.panelId')
      expect(spec.description.length, spec.name).toBeGreaterThan(20)
    }
    const schema = (name: string) => specs.find((t) => t.name === name)!.inputSchema as { required?: string[]; properties: Record<string, any> }
    expect(schema('edit_image').required).toEqual(['instruction'])
    expect(schema('revert_to_version').required).toEqual(['versionId'])
    expect(schema('update_panel_fields').required ?? []).toEqual([])
    expect(Object.keys(schema('update_panel_fields').properties)).toEqual(
      expect.arrayContaining(['description', 'setting', 'shot', 'aspect', 'frame', 'beside', 'gapAfter', 'characters', 'items', 'dialogue', 'continuityNotes', 'offPanelMentions'])
    )
    expect(Object.keys(schema('update_panel_fields').properties)).not.toContain('gutter')
    for (const key of ['referencePanelIds', 'styleOverride', 'promptOverride']) expect(Object.keys(schema('update_panel_fields').properties)).not.toContain(key)
    expect(schema('update_panel_fields').properties.shot.enum).toContain('close-up')
    for (const field of ['description', 'setting', 'frame', 'beside', 'gapAfter', 'characters', 'items', 'dialogue', 'continuityNotes', 'offPanelMentions']) {
      expect(schema('update_panel_fields').properties[field].description, field).toEqual(expect.any(String))
    }
    for (const field of ['frame', 'beside', 'gapAfter']) expect(schema('update_panel_fields').properties[field].description, field).toContain('No redraw needed.')
    expect(schema('update_panel_fields').properties.items.description).toContain('Removing a cast member who holds an item is rejected: change heldBy too.')
    expect(schema('update_panel_fields').properties.dialogue.description).toContain(PLACEMENT_DOC)
    expect(schema('update_panel_fields').properties.dialogue.description).toContain('leave either out to keep the one at the same position')
    expect(schema('update_panel_fields').properties.dialogue.description).toContain('when removing or reordering lines, send style and tail on every line kept')
    expect(schema('get_panel_context').properties ?? {}).toEqual({})
  })
})

describe('edit_image and regenerate_image', () => {
  it('edit_image acts only on the bound panel', async () => {
    const { run, s, ctx, p1, p2, tools, toolCtx } = await setup()
    const reg = tools(p2.id, false)
    const r = await reg.execute(call('edit_image', { instruction: 'make her smile' }), toolCtx)
    expect(JSON.parse(r.content)).toMatchObject({ label: 'v2', status: 'ready' })
    expect((await s.panels.get(ctx, p2.id)).versions).toHaveLength(2)
    expect((await s.panels.get(ctx, p1.id)).versions).toHaveLength(1)
    expect(reg.specs().find((spec) => spec.name === 'edit_image')!.inputSchema).not.toHaveProperty('properties.panelId')
    // A panel id smuggled into the input is not part of the schema, so it cannot redirect the call.
    const sneaky = await run('edit_image', { instruction: 'again', panelId: p1.id })
    expect(sneaky.ok, sneaky.content).toBe(true)
    expect((await s.panels.get(ctx, p1.id)).versions).toHaveLength(1)
    expect((await s.panels.get(ctx, p2.id)).versions).toHaveLength(3)
  })

  it('returns the version, its label, the status, the error and the image path, with the image attached', async () => {
    const { run, p2, panel } = await setup()
    const r = await run('edit_image', { instruction: 'make her smile' })
    expect(r.ok, r.content).toBe(true)
    const out = json(r)
    const stored = await panel(p2.id)
    // An edit is never consistency-checked, so its check is null.
    expect(out).toEqual({ versionId: stored.currentVersionId, label: 'v2', status: 'ready', error: null, imagePath: stored.versions[1].imagePath, warnings: [], check: null })
    expect(out.imagePath).toMatch(/^panels\/pnl_[0-9a-f]{10}\/ver_[0-9a-f]{10}\.png$/)
    expect(r.images).toEqual([out.imagePath])
    expect(stored.versions[1]).toMatchObject({ source: 'edit', instruction: 'make her smile', parentVersionId: p2.currentVersionId })
  })

  it('regenerate_image draws the panel again from its current fields as a new current version', async () => {
    const { run, s, p1, p2, panel } = await setup()
    const generate = vi.spyOn(s.images, 'generate')
    const r = await run('regenerate_image')
    expect(r.ok, r.content).toBe(true)
    const out = json(r)
    expect(out).toMatchObject({ label: 'v2', status: 'ready', error: null, check: null })
    expect(Object.keys(out).sort()).toEqual(['check', 'error', 'imagePath', 'label', 'status', 'versionId', 'warnings'])
    expect(r.images).toEqual([out.imagePath])
    expect(generate).toHaveBeenCalledTimes(1)
    const stored = await panel(p2.id)
    expect(stored).toMatchObject({ currentVersionId: out.versionId })
    expect(stored.versions).toHaveLength(2)
    expect((await panel(p1.id)).versions).toHaveLength(1)
  })

  it('regenerate_image reports the version that became current, with its check, after an automatic redraw', async () => {
    const { run, s, p2, panel } = await setup()
    const check = vi
      .spyOn(s.checker, 'check')
      .mockResolvedValueOnce({ passed: false, issues: ['Mina hair is black'], skipped: false })
      .mockResolvedValueOnce({ passed: true, issues: [], skipped: false })
    const r = await run('regenerate_image')
    expect(r.ok, r.content).toBe(true)
    const out = json(r)
    const stored = await panel(p2.id)
    expect(check).toHaveBeenCalledTimes(2)
    expect(stored.versions).toHaveLength(3)
    expect(stored.versions[2].prompt).toContain('[FIX] Fix these consistency issues: Mina hair is black')
    expect(stored.versions.map((v) => v.check?.passed)).toEqual([undefined, false, true])
    expect(stored.currentVersionId).toBe(stored.versions[2].id)
    expect(out).toEqual({ versionId: stored.versions[2].id, label: 'v3', status: 'ready', error: null, imagePath: stored.versions[2].imagePath, warnings: [], check: { passed: true, issues: [], skipped: false } })
    expect(r.images).toEqual([stored.versions[2].imagePath])
  })

  it('regenerate_image warns when the consistency check timed out', async () => {
    const { run, s } = await setup()
    vi.spyOn(s.checker, 'check').mockResolvedValueOnce({ passed: true, issues: ['Consistency check timed out after 180s'], skipped: true })
    const out = json(await run('regenerate_image'))
    expect(out.warnings).toEqual(['This image was not checked: consistency check timed out after 180s. Tell the user.'])
  })

  it('regenerate_image reports the last attempt and its failed check when the redraw does not pass either', async () => {
    const { run, s, p2, panel } = await setup()
    vi.spyOn(s.checker, 'check')
      .mockResolvedValueOnce({ passed: false, issues: ['Mina hair is black'], skipped: false })
      .mockResolvedValueOnce({ passed: false, issues: ['Mina hair is still black'], skipped: false })
    const out = json(await run('regenerate_image'))
    const stored = await panel(p2.id)
    expect(stored.versions).toHaveLength(3)
    expect(stored.currentVersionId).toBe(stored.versions[2].id)
    expect(out).toMatchObject({ versionId: stored.versions[2].id, label: 'v3', status: 'ready', check: { passed: false, issues: ['Mina hair is still black'] } })
  })

  it('counts ready versions only: a failed attempt has no label and the next ready one takes the next number', async () => {
    const { run, s, p2, panel } = await setup()
    await s.registry.assignRole('image', null)
    const failed = await run('edit_image', { instruction: 'make her smile' })
    expect(failed.ok).toBe(true)
    const out = json(failed)
    expect(out).toMatchObject({ label: null, status: 'failed', imagePath: null })
    // An edit runs on the imageEdit role, which falls back to the image role.
    expect(out.error).toContain("No model assigned to role 'imageEdit'")
    expect(failed.images).toEqual([])
    // The image that was good stays current.
    const after = await panel(p2.id)
    expect(after.currentVersionId).toBe(p2.currentVersionId)
    expect(after.versions).toMatchObject([{ status: 'ready' }, { id: out.versionId, status: 'failed' }])

    await s.registry.assignRole('image', IMAGE_MODEL)
    const retried = await run('edit_image', { instruction: 'make her smile' })
    expect(json(retried)).toMatchObject({ label: 'v2', status: 'ready' })
    expect((await panel(p2.id)).versions).toHaveLength(3)
  })

  it('reports a failed regeneration as a result, not an error', async () => {
    const { run, s, p2, panel } = await setup()
    await s.registry.assignRole('image', null)
    const r = await run('regenerate_image')
    expect(r.ok).toBe(true)
    expect(json(r)).toMatchObject({ label: null, status: 'failed' })
    expect((await panel(p2.id)).currentVersionId).toBe(p2.currentVersionId)
  })

  it('passes the run signal to the image call, so Stop ends an edit that is under way', async () => {
    const controller = new AbortController()
    const { run, s, p2, panel } = await setup({ signal: controller.signal })
    const edit = vi.spyOn(s.images, 'edit').mockImplementation(hangOnAbort())
    const pending = run('edit_image', { instruction: 'make her smile' })
    await vi.waitFor(() => expect(edit).toHaveBeenCalledTimes(1))
    expect(edit.mock.calls[0][1].signal).toBe(controller.signal)
    controller.abort()
    const r = await pending
    expect(r.ok).toBe(true)
    expect(json(r)).toMatchObject({ label: null, status: 'failed', error: 'Cancelled', imagePath: null })
    const stored = await panel(p2.id)
    expect(stored.currentVersionId).toBe(p2.currentVersionId)
    expect(stored.versions[1]).toMatchObject({ status: 'failed', error: 'Cancelled' })
  })

  it('edit_image needs an instruction', async () => {
    const { run } = await setup()
    expect(await run('edit_image', { instruction: '' })).toMatchObject({ ok: false })
    expect(await run('edit_image', {})).toMatchObject({ ok: false })
  })
})

describe('revert_to_version', () => {
  it('never warns about the old check of the version it goes back to', async () => {
    const { run, s } = await setup()
    vi.spyOn(s.checker, 'check').mockResolvedValueOnce({ passed: true, issues: ['Consistency check failed to run: 402 Insufficient Balance'], skipped: true })
    const drawn = json(await run('regenerate_image'))
    expect(drawn.warnings).toHaveLength(1)
    await run('edit_image', { instruction: 'make her smile' })
    const back = json(await run('revert_to_version', { versionId: drawn.versionId }))
    expect(back).toMatchObject({ versionId: drawn.versionId, warnings: [], check: { skipped: true } })
  })

  it('makes an earlier ready version current and returns it with its label and image', async () => {
    const { run, p2, panel } = await setup()
    await run('edit_image', { instruction: 'make her smile' })
    const first = p2.versions[0]
    const r = await run('revert_to_version', { versionId: first.id })
    expect(r.ok, r.content).toBe(true)
    expect(json(r)).toEqual({ versionId: first.id, label: 'v1', status: 'ready', error: null, imagePath: first.imagePath, warnings: [], check: null })
    expect(r.images).toEqual([first.imagePath])
    const stored = await panel(p2.id)
    expect(stored.currentVersionId).toBe(first.id)
    expect(stored.versions).toHaveLength(2) // nothing is deleted
  })

  it('revert_to_version rejects unknown versions', async () => {
    const { run, p1, p2, panel } = await setup()
    const r = await run('revert_to_version', { versionId: GHOST_VERSION })
    expect(r.ok).toBe(false)
    expect(r.content).toContain('Unknown version')
    // A version of another panel is unknown to this panel's chat.
    const foreign = await run('revert_to_version', { versionId: p1.versions[0].id })
    expect(foreign).toMatchObject({ ok: false })
    expect(foreign.content).toContain('Unknown version')
    expect((await panel(p2.id)).currentVersionId).toBe(p2.currentVersionId)
  })

  it('refuses a version that is not ready, and says why', async () => {
    const { run, s, p2, panel } = await setup()
    await s.registry.assignRole('image', null)
    const failedId = json(await run('regenerate_image')).versionId
    const r = await run('revert_to_version', { versionId: failedId })
    expect(r.ok).toBe(false)
    expect(r.content).toContain(failedId)
    expect(r.content).toContain('failed')
    expect((await panel(p2.id)).currentVersionId).toBe(p2.currentVersionId)
  })
})

describe('update_panel_fields', () => {
  it('changes only the named fields of the bound panel and never touches an image', async () => {
    const { run, s, p1, p2, panel } = await setup()
    const generate = vi.spyOn(s.images, 'generate')
    const edit = vi.spyOn(s.images, 'edit')
    const r = await run('update_panel_fields', { description: 'Mina steps out.', shot: 'wide', panelId: p1.id })
    expect(r.ok, r.content).toBe(true)
    expect(json(r)).toMatchObject({ updated: ['description', 'shot'], warnings: [], fields: { description: 'Mina steps out.', shot: 'wide', setting: 'Hall' } })
    expect(r.images).toEqual([])
    expect(generate).not.toHaveBeenCalled()
    expect(edit).not.toHaveBeenCalled()
    expect(await panel(p2.id)).toMatchObject({ description: 'Mina steps out.', shot: 'wide', setting: 'Hall', currentVersionId: p2.currentVersionId })
    expect((await panel(p2.id)).versions).toHaveLength(1)
    expect(await panel(p1.id)).toMatchObject({ description: 'Mina waits.', shot: 'medium' })
  })

  it('sets the layout fields without drawing, and shows them in fields', async () => {
    const { run, s, p2, panel } = await setup()
    const generate = vi.spyOn(s.images, 'generate')
    const r = await run('update_panel_fields', { gapAfter: 'long' })
    expect(r.ok, r.content).toBe(true)
    expect(json(r)).toMatchObject({ updated: ['gapAfter'], fields: { gapAfter: 'long', frame: 'bordered', beside: false } })
    expect(generate).not.toHaveBeenCalled()
    expect(await panel(p2.id)).toMatchObject({ gapAfter: 'long' })
    expect((await panel(p2.id)).versions).toHaveLength(1)
  })

  it('replaces the dialogue and gives the new lines ids', async () => {
    const { run, mina, p2, panel } = await setup()
    const r = await run('update_panel_fields', {
      dialogue: [
        { speakerId: mina.id, kind: 'speech', text: 'Hello?' },
        { speakerId: null, kind: 'narration', text: 'Silence.' }
      ]
    })
    expect(r.ok, r.content).toBe(true)
    const stored = await panel(p2.id)
    expect(stored.dialogue).toMatchObject([
      { speakerId: mina.id, kind: 'speech', text: 'Hello?' },
      { speakerId: null, kind: 'narration', text: 'Silence.' }
    ])
    expect(stored.dialogue[0].id).toMatch(/^dlg_[0-9a-f]{10}$/)
    expect(stored.versions).toHaveLength(1)
  })

  it('keeps a line\'s placement when the patch leaves it out, and shows it back', async () => {
    const { run, s, ctx, mina, p2 } = await setup()
    await s.panels.update(ctx, p2.id, { dialogue: [{ speakerId: mina.id, kind: 'speech', text: 'Old text', placement: { x: 0.62, y: 0.18 } }] }, { strictMentions: true, strictSheets: false })
    const r = await run('update_panel_fields', { dialogue: [{ speakerId: mina.id, kind: 'speech', text: 'New text' }] })
    expect(r.ok, r.content).toBe(true)
    expect(json(r).fields.dialogue[0]).toMatchObject({ text: 'New text', placement: { x: 0.62, y: 0.18 } })
  })

  it('update_panel_fields keeps a look it was not sent', async () => {
    const { run, s, ctx, mina, p2, panel } = await setup()
    const look = { style: { shape: 'whisper' as const, italic: true }, tail: { x: 0.3, y: 0.7 } }
    await s.panels.update(ctx, p2.id, { dialogue: [{ speakerId: mina.id, kind: 'speech', text: 'Old text', ...look }] }, { strictMentions: true, strictSheets: false })
    const r = await run('update_panel_fields', { dialogue: [{ speakerId: mina.id, kind: 'speech', text: 'New text' }] })
    expect(r.ok, r.content).toBe(true)
    expect((await panel(p2.id)).dialogue[0]).toMatchObject({ text: 'New text', ...look })
  })

  it('refuses a pixel-sized placement and accepts one just off the panel', async () => {
    const { run, mina, panel, p2 } = await setup()
    const line = { speakerId: mina.id, kind: 'speech', text: 'A' }
    expect((await run('update_panel_fields', { dialogue: [{ ...line, placement: { x: 320, y: 0.5 } }] })).ok).toBe(false)
    const off = await run('update_panel_fields', { dialogue: [{ ...line, placement: { x: 1.4, y: 0.5 } }] })
    expect(off.ok, off.content).toBe(true)
    expect((await panel(p2.id)).dialogue[0].placement).toEqual({ x: 1.4, y: 0.5 })
  })

  it('clears a placement with an explicit null and sets one when given', async () => {
    const { run, s, ctx, mina, p2 } = await setup()
    await s.panels.update(ctx, p2.id, { dialogue: [{ speakerId: mina.id, kind: 'speech', text: 'A', placement: { x: 0.62, y: 0.18 } }] }, { strictMentions: true, strictSheets: false })
    const cleared = await run('update_panel_fields', { dialogue: [{ speakerId: mina.id, kind: 'speech', text: 'A', placement: null }] })
    expect(json(cleared).fields.dialogue[0].placement).toBeNull()
    const set = await run('update_panel_fields', { dialogue: [{ speakerId: mina.id, kind: 'speech', text: 'A', placement: { x: 0.3, y: 0.7 } }] })
    expect(json(set).fields.dialogue[0].placement).toEqual({ x: 0.3, y: 0.7 })
  })

  it('joins every validation issue with newlines and writes nothing', async () => {
    const { run, p2, panel } = await setup()
    const r = await run('update_panel_fields', {
      description: 'The hallway is empty.',
      characters: [{ characterId: 'chr_ffffffffff', variationId: 'var_ffffffffff' }],
      dialogue: [{ speakerId: 'chr_eeeeeeeeee', kind: 'speech', text: 'Hi' }]
    })
    expect(r).toMatchObject({ ok: false, content: 'Unknown character: chr_ffffffffff\nUnknown speaker: chr_eeeeeeeeee' })
    expect(await panel(p2.id)).toMatchObject({ description: 'Mina opens the door.', characters: p2.characters, dialogue: [] })
  })

  it('applies the mention guard to the description (strictMentions)', async () => {
    const { run, s, ctx, p2, panel } = await setup()
    const jin = await s.characters.create(ctx, { name: 'Jin', role: 'supporting', appearanceLock: 'Jin LOCK' }, 'user')
    await s.characters.generateVariationImage(ctx, jin.id, jin.variations[0].id)
    const rejected = await run('update_panel_fields', { description: 'Mina meets Jin.' })
    expect(rejected.ok).toBe(false)
    expect(rejected.content).toContain('Mentioned but not attached: Jin')
    expect((await panel(p2.id)).description).toBe('Mina opens the door.')

    const ok = await run('update_panel_fields', { description: 'Mina meets Jin.', offPanelMentions: ['Jin'] })
    expect(ok.ok, ok.content).toBe(true)
    expect(json(ok).warnings).toEqual([])
  })

  // As for the main agent, the mention guard is strict only when the description changes.
  describe('a panel saved with an unattached-mention warning', () => {
    async function warned() {
      const h = await setup()
      const jin = await h.s.characters.create(h.ctx, { name: 'Jin', role: 'supporting', appearanceLock: 'Jin LOCK' }, 'user')
      await h.s.characters.generateVariationImage(h.ctx, jin.id, jin.variations[0].id)
      const { panel, warnings } = await h.s.panels.create(h.ctx, h.draft('Mina waits while Jin watches.'), { createdBy: 'user', strictMentions: false, strictSheets: false })
      expect(warnings).toHaveLength(1)
      return { ...h, id: panel.id }
    }

    it('still accepts an edit that does not touch the description, and passes the warning on', async () => {
      const { run, mina, id, panel } = await warned()
      const r = await run('update_panel_fields', { dialogue: [{ speakerId: mina.id, kind: 'speech', text: 'Hello?' }] }, id)
      expect(r.ok, r.content).toBe(true)
      const out = json(r)
      expect(out.updated).toEqual(['dialogue'])
      expect(out.warnings).toEqual([expect.stringContaining('Mentioned but not attached: Jin')])
      expect(out.fields.dialogue).toMatchObject([{ speakerId: mina.id, text: 'Hello?' }])
      expect((await panel(id)).dialogue).toMatchObject([{ text: 'Hello?' }])
    })

    it('accepts a change of shot or setting the same way', async () => {
      const { run, id, panel } = await warned()
      const r = await run('update_panel_fields', { shot: 'wide', setting: 'Rooftop' }, id)
      expect(r.ok, r.content).toBe(true)
      expect(json(r).warnings).toHaveLength(1)
      expect(await panel(id)).toMatchObject({ shot: 'wide', setting: 'Rooftop' })
    })

    it('rejects a description edit that leaves the character unattached', async () => {
      const { run, id, panel } = await warned()
      const r = await run('update_panel_fields', { description: 'Mina waits while Jin watches from the stairs.' }, id)
      expect(r.ok).toBe(false)
      expect(r.content).toContain('Mentioned but not attached: Jin')
      expect((await panel(id)).description).toBe('Mina waits while Jin watches.')
    })

    it('accepts a description edit once the mention is listed as off-panel', async () => {
      const { run, id } = await warned()
      const r = await run('update_panel_fields', { description: 'Mina waits while Jin watches from the stairs.', offPanelMentions: ['Jin'] }, id)
      expect(r.ok, r.content).toBe(true)
      expect(json(r).warnings).toEqual([])
    })
  })
})

describe('view_current_image', () => {
  it('returns the current image for the model to look at', async () => {
    const { run, p2 } = await setup()
    const r = await run('view_current_image')
    expect(r.ok, r.content).toBe(true)
    expect(json(r)).toEqual({ versionId: p2.currentVersionId, label: 'v1', imagePath: p2.versions[0].imagePath })
    expect(r.images).toEqual([p2.versions[0].imagePath])
  })

  it('shows the image that is current after a revert', async () => {
    const { run, p2 } = await setup()
    await run('edit_image', { instruction: 'make her smile' })
    await run('revert_to_version', { versionId: p2.versions[0].id })
    expect(json(await run('view_current_image'))).toMatchObject({ versionId: p2.versions[0].id, label: 'v1' })
  })

  it('says so when the panel has no ready image', async () => {
    const { run, s, ctx, draft } = await setup()
    const { panel: bare } = await s.panels.create(ctx, draft('Nothing drawn yet.'), { createdBy: 'ai', strictMentions: true, strictSheets: false })
    expect(await run('view_current_image', {}, bare.id)).toMatchObject({ ok: false, content: 'This panel has no ready image', images: [] })
  })
})

describe('get_panel_context', () => {
  it('describes the bound panel: fields, cast with variation names, versions, and its neighbors', async () => {
    const { run, s, mina, p1, p2, p3, panel } = await setup()
    await run('edit_image', { instruction: 'make her smile' })
    await s.registry.assignRole('image', null)
    await run('regenerate_image') // a failed attempt in the history
    const stored = await panel(p2.id)

    const r = await run('get_panel_context')
    expect(r.ok, r.content).toBe(true)
    expect(r.images).toEqual([])
    const out = json(r)
    expect(out).toMatchObject({
      panelId: p2.id,
      episodeId: p2.episodeId,
      shot: 'medium',
      aspect: '2:3',
      setting: 'Hall',
      description: 'Mina opens the door.',
      continuityNotes: '',
      offPanelMentions: [],
      dialogue: [],
      currentVersionId: stored.versions[1].id
    })
    expect(out.cast).toEqual([
      { characterId: mina.id, name: 'Mina', variationId: mina.variations[0].id, variationName: 'Base', action: '', expression: '', position: 'center' }
    ])
    expect(out.versions).toEqual([
      { id: stored.versions[0].id, label: 'v1', status: 'ready', source: 'generate' },
      { id: stored.versions[1].id, label: 'v2', status: 'ready', source: 'edit' },
      { id: stored.versions[2].id, label: null, status: 'failed', source: 'generate' }
    ])
    expect(out.previous).toMatchObject({ id: p1.id, shot: 'medium', description: 'Mina waits.', cast: [{ name: 'Mina', variationName: 'Base' }] })
    expect(out.next).toMatchObject({ id: p3.id, description: 'Mina steps outside.' })
  })

  it('shows a custom prompt and style when the panel has them, and nothing otherwise', async () => {
    const { run, s, ctx, p2 } = await setup()
    expect(json(await run('get_panel_context'))).not.toHaveProperty('customPrompt')
    await s.panels.update(ctx, p2.id, { promptOverride: 'A cat on a roof.', styleOverride: 'ink wash' }, { strictMentions: false, strictSheets: false })
    expect(json(await run('get_panel_context'))).toMatchObject({ customPrompt: 'A cat on a roof.', styleOverride: 'ink wash' })
  })

  it('update_panel_fields clears the custom prompt on a visual edit, and keeps it for a layout edit', async () => {
    const { run, s, ctx, p2, panel } = await setup()
    await s.panels.update(ctx, p2.id, { promptOverride: 'A cat on a roof.' }, { strictMentions: false, strictSheets: false })
    const layout = json(await run('update_panel_fields', { frame: 'borderless' }))
    expect(layout.fields.customPrompt).toBe('A cat on a roof.')
    expect((await panel(p2.id)).promptOverride).toBe('A cat on a roof.')
    const visual = json(await run('update_panel_fields', { description: 'Mina smiles.' }))
    expect(visual.fields).not.toHaveProperty('customPrompt')
    expect(visual.warnings.join(' ')).toContain('custom prompt')
    expect((await panel(p2.id)).promptOverride).toBeNull()
  })

  it('has no previous panel for the first one and no next panel for the last', async () => {
    const { run, p1, p3 } = await setup()
    expect(json(await run('get_panel_context', {}, p1.id))).toMatchObject({ previous: null, next: { id: expect.any(String) } })
    expect(json(await run('get_panel_context', {}, p3.id))).toMatchObject({ previous: { id: expect.any(String) }, next: null })
  })

  it('names the speakers of the dialogue, archived characters included', async () => {
    const { run, s, ctx, mina, p2 } = await setup()
    await s.panels.update(ctx, p2.id, { dialogue: [{ speakerId: mina.id, kind: 'speech', text: 'Hi' }, { speakerId: null, kind: 'sfx', text: 'Click' }] }, { strictMentions: true, strictSheets: false })
    await s.characters.archive(ctx, mina.id)
    const out = json(await run('get_panel_context'))
    expect(out.dialogue).toMatchObject([
      { speakerId: mina.id, speaker: 'Mina', kind: 'speech', text: 'Hi' },
      { speakerId: null, speaker: null, kind: 'sfx', text: 'Click' }
    ])
    expect(out.cast[0]).toMatchObject({ name: 'Mina' })
  })

  it('lists the placement of every line, null for an automatic one', async () => {
    const { run, s, ctx, mina, p2 } = await setup()
    await s.panels.update(
      ctx,
      p2.id,
      { dialogue: [{ speakerId: mina.id, kind: 'speech', text: 'Hi', placement: { x: 0.62, y: 0.18 } }, { speakerId: null, kind: 'sfx', text: 'Click' }] },
      { strictMentions: true, strictSheets: false }
    )
    const out = json(await run('get_panel_context'))
    expect(out.dialogue.map((line: { placement: unknown }) => line.placement)).toEqual([{ x: 0.62, y: 0.18 }, null])
  })

  it('the panel context shows a line\'s style and tail', async () => {
    const { run, s, ctx, mina, p2 } = await setup()
    await s.panels.update(
      ctx,
      p2.id,
      { dialogue: [{ speakerId: mina.id, kind: 'speech', text: 'Hi', style: { shape: 'shout', bold: true }, tail: { x: 0.3, y: 0.7 } }, { speakerId: null, kind: 'sfx', text: 'Click' }] },
      { strictMentions: true, strictSheets: false }
    )
    const out = json(await run('get_panel_context'))
    expect(out.dialogue[0]).toMatchObject({ style: { shape: 'shout', bold: true }, tail: { x: 0.3, y: 0.7 } })
    expect(out.dialogue[1]).toMatchObject({ style: null, tail: null })
  })
})

describe('the panel side chat sees the panel items', () => {
  /** A Kestrel blaster with a ready "At rest" and a ready "Firing" usage, attached to p2 and held by Mina. */
  async function armed() {
    const t = await setup()
    const item = await t.s.items.create(t.ctx, { name: 'Kestrel blaster', appearanceLock: 'Matte grey pistol' }, 'user')
    await t.s.items.generateUsageImage(t.ctx, item.id, item.usages[0].id)
    const firing = await t.s.items.addUsage(t.ctx, item.id, { name: 'Firing', kind: 'action', delta: 'Both hands grip it' }, 'user')
    await t.s.items.generateUsageImage(t.ctx, item.id, firing.id)
    const entry = { itemId: item.id, usageId: firing.id, heldBy: t.mina.id, action: 'aimed down the hall' }
    return { ...t, item, firing, entry }
  }

  it('get_panel_context shows the items with their usage names and holders, and the items of the neighbors', async () => {
    const { run, s, ctx, p2, p3, item, firing, entry, mina } = await armed()
    await s.panels.update(ctx, p2.id, { items: [entry] }, { strictMentions: true, strictSheets: false })
    await s.panels.update(ctx, p3.id, { items: [{ ...entry, heldBy: null, action: '' }] }, { strictMentions: true, strictSheets: false })
    const out = json(await run('get_panel_context'))
    expect(out.items).toEqual([{ itemId: item.id, name: 'Kestrel blaster', usageId: firing.id, usageName: 'Firing', heldBy: mina.id, action: 'aimed down the hall' }])
    expect(out.next.items).toEqual([{ name: 'Kestrel blaster', usageName: 'Firing' }])
    expect(out.previous.items).toEqual([])
  })

  it('still names an archived item', async () => {
    const { run, s, ctx, p2, item, entry } = await armed()
    await s.panels.update(ctx, p2.id, { items: [entry] }, { strictMentions: true, strictSheets: false })
    await s.items.archive(ctx, item.id)
    expect(json(await run('get_panel_context')).items[0]).toMatchObject({ name: 'Kestrel blaster', usageName: 'Firing' })
  })

  it('update_panel_fields replaces the items and reads them back', async () => {
    const { run, p2, panel, entry, mina } = await armed()
    const r = await run('update_panel_fields', { items: [entry] })
    expect(r.ok, r.content).toBe(true)
    expect(json(r)).toMatchObject({ updated: ['items'], fields: { items: [{ name: 'Kestrel blaster', usageName: 'Firing', heldBy: mina.id }] } })
    expect((await panel(p2.id)).items).toEqual([entry])
    const cleared = await run('update_panel_fields', { items: [] })
    expect(json(cleared).fields.items).toEqual([])
  })

  it('update_panel_fields rejects a holder who is not in the cast', async () => {
    const { run, entry, panel, p2 } = await armed()
    const r = await run('update_panel_fields', { items: [{ ...entry, heldBy: 'chr_ffffffffff' }] })
    expect(r.ok).toBe(false)
    expect(r.content).toContain('who is not in the cast')
    expect((await panel(p2.id)).items).toEqual([])
  })
})

describe('get_panel_context: neighbors that cannot be shown', () => {
  it('leaves out a neighbor whose file is gone, which is not a problem to report', async () => {
    const { run, ctx, p3 } = await setup()
    await fs.promises.rm(ctx.paths.panelFile(p3.id)) // the episode still lists it
    const out = json(await run('get_panel_context'))
    expect(out.next).toBeNull()
    expect(out.previous).toMatchObject({ description: 'Mina waits.' })
    expect(ctx.problems).toEqual([])
  })

  it('says a corrupt neighbor is unreadable, keeps the other neighbor, and reports the file once', async () => {
    const { run, ctx, p1, p3 } = await setup()
    await fs.promises.writeFile(ctx.paths.panelFile(p1.id), '{ not json', 'utf8')
    const out = json(await run('get_panel_context'))
    expect(out.previous).toEqual({ unreadable: true })
    expect(out.next).toMatchObject({ id: p3.id })
    await run('get_panel_context')
    expect(ctx.problems).toEqual([{ path: `panels/${p1.id}.json`, message: expect.stringContaining('invalid JSON') }])
  })

  it('does not hide any other failure: the tool fails with its message instead of showing no neighbor', async () => {
    const { run, s, p1 } = await setup()
    const real = s.panels.get.bind(s.panels)
    vi.spyOn(s.panels, 'get').mockImplementation((ctx, id) => (id === p1.id ? Promise.reject(new Error('disk on fire')) : real(ctx, id)))
    expect(await run('get_panel_context')).toMatchObject({ ok: false, content: 'disk on fire' })
  })
})

describe('image results never claim a ready version without its label', () => {
  /** Lets the image call finish and be recorded, then makes the service's next read of the panel go wrong. */
  function breakReadAfter(services: TestServices, method: 'generate' | 'editImage', fail: () => Promise<never>) {
    let armed = false
    const real = services.panels[method].bind(services.panels) as (...args: unknown[]) => Promise<unknown>
    vi.spyOn(services.panels, method).mockImplementation((async (...args: unknown[]) => {
      const version = await real(...args)
      armed = true
      return version
    }) as never)
    const get = services.panels.get.bind(services.panels)
    vi.spyOn(services.panels, 'get').mockImplementation((ctx, id) => (armed ? fail() : get(ctx, id)))
  }

  it('fails the call when the panel cannot be read back, instead of returning ready with a null label', async () => {
    const { run, s } = await setup()
    breakReadAfter(s, 'editImage', () => Promise.reject(new Error('disk on fire')))
    const r = await run('edit_image', { instruction: 'make her smile' })
    expect(r).toMatchObject({ ok: false, content: 'disk on fire', images: [] })
  })

  it('fails the call when the panel no longer lists the new version as ready', async () => {
    const { run, s, ctx } = await setup()
    const real = s.panels.editImage.bind(s.panels)
    vi.spyOn(s.panels, 'editImage').mockImplementation(async (c, id, instruction, o) => {
      const version = await real(c, id, instruction, o)
      const file = ctx.paths.panelFile(id)
      const stored = JSON.parse(await fs.promises.readFile(file, 'utf8')) as { versions: { id: string }[] }
      stored.versions = stored.versions.map((x) => (x.id === version.id ? { ...x, status: 'failed', imagePath: null, error: 'gone' } : x))
      await fs.promises.writeFile(file, JSON.stringify(stored))
      return version
    })
    const r = await run('edit_image', { instruction: 'make her smile' })
    expect(r).toMatchObject({ ok: false, images: [] })
    expect(r.content).toContain('is no longer a ready version of this panel')
  })

  it('reports an unknown panel when it was deleted right after the image was recorded', async () => {
    const { run, s, p2 } = await setup()
    breakReadAfter(s, 'generate', () => Promise.reject(new EntityNotFoundError('panel', p2.id)))
    expect(await run('regenerate_image')).toMatchObject({ ok: false, content: `Unknown panel: ${p2.id}` })
  })
})

describe('a panel that is gone', () => {
  it('reports it as unknown from every tool, and draws nothing', async () => {
    const { run, s, ctx, p2 } = await setup({ realTrash: true })
    await s.panels.delete(ctx, p2.id)
    const generate = vi.spyOn(s.images, 'generate')
    const edit = vi.spyOn(s.images, 'edit')
    for (const [name, input] of [
      ['get_panel_context', {}],
      ['view_current_image', {}],
      ['update_panel_fields', { description: 'x' }],
      ['regenerate_image', {}],
      ['edit_image', { instruction: 'x' }],
      ['revert_to_version', { versionId: GHOST_VERSION }]
    ] as const) {
      expect(await run(name, input), name).toMatchObject({ ok: false, content: `Unknown panel: ${p2.id}` })
    }
    expect(generate).not.toHaveBeenCalled()
    expect(edit).not.toHaveBeenCalled()
  })
})
