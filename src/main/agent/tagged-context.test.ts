import { afterEach, describe, expect, it } from 'vitest'
import type { ChatRef } from '@shared/types'
import { writeJsonAtomic } from '../storage/atomic'
import { makePanel } from '../test/factories'
import { testServices, type TestServices } from '../test/test-services'
import { projectStateText } from './project-state'
import { stateWithTags, taggedContextText } from './tagged-context'

let s: TestServices | undefined
afterEach(async () => {
  await s?.cleanup()
  s = undefined
})

async function setup() {
  s = await testServices()
  const ctx = await s.projects.create({ title: 'Moon Diary' })
  return { s, ctx }
}

/** The JSON after `: ` on the block's only entry line. */
function detailsOf(block: string): unknown {
  const line = block.split('\n').find((l) => l.startsWith('- '))
  return JSON.parse(line!.slice(line!.indexOf('): ') + 3))
}

const version = (id: string) => ({ id, source: 'generate' as const, status: 'ready' as const, error: null, imagePath: `panels/${id}.png`, prompt: `prompt ${id}`, check: null, createdAt: '2026-11-30T00:00:00.000Z' })

describe('taggedContextText', () => {
  it('is null with no refs', async () => {
    const { s, ctx } = await setup()
    expect(await taggedContextText(s, ctx, [])).toBeNull()
  })

  it('gives a tagged panel with only its current version', async () => {
    const { s, ctx } = await setup()
    const panel = makePanel({ id: 'pnl_tagged0001', versions: [version('ver_old0000001'), version('ver_new0000001')], currentVersionId: 'ver_new0000001' })
    await writeJsonAtomic(ctx.paths.panelFile(panel.id), panel)
    const block = (await taggedContextText(s, ctx, [{ kind: 'panel', id: panel.id, lookId: null, label: 'Panel 2' }]))!
    expect(block).toContain(`\n- Panel 2 (panel ${panel.id}): {`)
    const details = detailsOf(block) as { versions: { id: string }[] }
    expect(details.versions.map((v) => v.id)).toEqual(['ver_new0000001'])
  })

  it.each([
    {
      kind: 'character' as const,
      word: 'variation',
      looks: 'variations',
      make: async (t: TestServices, c: Awaited<ReturnType<typeof setup>>['ctx']) => {
        const entry = await t.characters.create(c, { name: 'Mira', role: 'protagonist', appearanceLock: 'LOCK' }, 'user', { generate: false })
        const look = await t.characters.addVariation(c, entry.id, { name: 'School uniform', kind: 'outfit', delta: 'navy blazer' }, 'user', { generate: false })
        return { id: entry.id, lookId: look.id }
      }
    },
    {
      kind: 'item' as const,
      word: 'usage',
      looks: 'usages',
      make: async (t: TestServices, c: Awaited<ReturnType<typeof setup>>['ctx']) => {
        const entry = await t.items.create(c, { name: 'Lantern', appearanceLock: 'LOCK' }, 'user', { generate: false })
        const look = await t.items.addUsage(c, entry.id, { name: 'Lit', kind: 'state', delta: 'glowing' }, 'user', { generate: false })
        return { id: entry.id, lookId: look.id }
      }
    },
    {
      kind: 'location' as const,
      word: 'state',
      looks: 'states',
      make: async (t: TestServices, c: Awaited<ReturnType<typeof setup>>['ctx']) => {
        const entry = await t.locations.create(c, { name: 'Rooftop', layout: 'LAYOUT' }, 'user', { generate: false })
        const look = await t.locations.addState(c, entry.id, { name: 'Night', delta: 'dark' }, 'user', { generate: false })
        return { id: entry.id, lookId: look.id }
      }
    }
  ])('names the tagged look of a $kind', async ({ kind, word, looks, make }) => {
    const { s, ctx } = await setup()
    const { id, lookId } = await make(s, ctx)
    const block = (await taggedContextText(s, ctx, [{ kind, id, lookId, label: 'Tagged' }]))!
    expect(block).toContain(`\n- Tagged (${kind} ${id}, ${word} ${lookId}): {`)
    const details = detailsOf(block) as Record<string, { id: string }[]>
    expect(details[looks]!.map((l) => l.id)).toEqual([lookId])
  })

  it('says when a tagged thing or its look is gone', async () => {
    const { s, ctx } = await setup()
    const mira = await s.characters.create(ctx, { name: 'Mira', role: 'protagonist', appearanceLock: 'LOCK' }, 'user', { generate: false })
    const refs: ChatRef[] = [
      { kind: 'panel', id: 'pnl_gone000001', lookId: null, label: 'Panel 9' },
      { kind: 'character', id: mira.id, lookId: 'var_gone000001', label: 'Mira · Gone' }
    ]
    const block = (await taggedContextText(s, ctx, refs))!
    expect(block).toContain('- Panel 9 (panel pnl_gone000001): no longer exists\n')
    expect(block).toContain(`- Mira · Gone (character ${mira.id}, variation var_gone000001): the tagged variation no longer exists; now: {`)
  })
})

describe('lean details, since every past block is replayed', () => {
  it('keeps the current version of a panel without its prompt, fields copy, references or check', async () => {
    const { s, ctx } = await setup()
    const panel = makePanel({ id: 'pnl_tagged0002', versions: [{ ...version('ver_new0000002'), referenceImagePaths: ['characters/x.png'] }], currentVersionId: 'ver_new0000002' })
    await writeJsonAtomic(ctx.paths.panelFile(panel.id), panel)
    const block = (await taggedContextText(s, ctx, [{ kind: 'panel', id: panel.id, lookId: null, label: 'Panel 1' }]))!
    const [current] = (detailsOf(block) as { versions: Record<string, unknown>[] }).versions
    expect(current).toMatchObject({ id: 'ver_new0000002', status: 'ready', imagePath: 'panels/ver_new0000002.png' })
    for (const key of ['prompt', 'drawnFrom', 'referenceImagePaths', 'check']) expect(current).not.toHaveProperty(key)
  })

  it("lists a whole entry's looks by id, name, kind and status only", async () => {
    const { s, ctx } = await setup()
    const mira = await s.characters.create(ctx, { name: 'Mira', role: 'protagonist', appearanceLock: 'LOCK' }, 'user', { generate: false })
    await s.characters.addVariation(ctx, mira.id, { name: 'School uniform', kind: 'outfit', delta: 'navy blazer' }, 'user', { generate: false })
    const block = (await taggedContextText(s, ctx, [{ kind: 'character', id: mira.id, lookId: null, label: 'Mira' }]))!
    const looks = (detailsOf(block) as { variations: Record<string, unknown>[] }).variations
    expect(looks).toHaveLength(2)
    for (const look of looks) expect(Object.keys(look).sort()).toEqual(['id', 'kind', 'name', 'status'])
  })
})

describe('stateWithTags', () => {
  it('appends the block after the project state', async () => {
    const { s, ctx } = await setup()
    const mira = await s.characters.create(ctx, { name: 'Mira', role: 'protagonist', appearanceLock: 'LOCK' }, 'user', { generate: false })
    const text = await stateWithTags(s, ctx, null, [{ kind: 'character', id: mira.id, lookId: null, label: 'Mira' }])
    expect(text.startsWith('<project_state>')).toBe(true)
    expect(text).toContain('</project_state>\n\n<tagged_by_user>\nThe user pointed at these with Add to Chat.')
    expect(text.endsWith('</tagged_by_user>')).toBe(true)
    expect(await stateWithTags(s, ctx, null, [])).toBe(await projectStateText(s, ctx, null))
  })
})
