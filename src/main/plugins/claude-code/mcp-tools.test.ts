import fs from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { loadImageForTextModel } from '../../domain/image-ops'
import { buildAgentTools } from '../../agent/tools'
import { defineTool, ToolRegistry } from '../../agent/tools/registry'
import { encodeSolidPng } from '../../models/providers/png'
import { testServices, type TestServices } from '../../test/test-services'
import { CONNECTION_INSTRUCTIONS, McpToolAdapter, NO_PROJECT } from './mcp-tools'

let s: TestServices | undefined
afterEach(async () => {
  vi.restoreAllMocks()
  await s?.cleanup()
  s = undefined
})

async function setup(registry?: ToolRegistry) {
  s = await testServices()
  const ctx = await s.projects.create({ title: 'Moon Diary' })
  const adapter = new McpToolAdapter({ services: s, activeContext: s.activeContext, ...(registry ? { registry } : {}) })
  const opts = { signal: new AbortController().signal, threadKey: 'ses_0000000001' }
  return { s, ctx, adapter, opts }
}

describe('McpToolAdapter', () => {
  it('lists the agent tools plus get_project_state, with the registry schemas', async () => {
    const { adapter } = await setup()
    const registry = buildAgentTools({ vision: true })
    const tools = adapter.listTools()
    expect(tools.map((t) => t.name)).toEqual([...registry.names(), 'get_project_state'])
    for (const spec of registry.specs()) expect(tools.find((t) => t.name === spec.name)?.inputSchema).toEqual(spec.inputSchema)
    expect(tools.at(-1)).toEqual({
      name: 'get_project_state',
      description: 'The current <project_state> snapshot: project, style, characters, items, current episode and its last panels. Call it before planning or drawing.',
      inputSchema: { type: 'object', properties: {} }
    })
  })

  it('makeCall builds a call with a call_ id', async () => {
    const { adapter } = await setup()
    expect(adapter.makeCall('list_characters', { a: 1 })).toEqual({ id: expect.stringMatching(/^call_[0-9a-f]{10}$/), name: 'list_characters', input: { a: 1 } })
  })

  it('runs a tool against the project', async () => {
    const { adapter, ctx, opts, s } = await setup()
    const toolCall = adapter.makeCall('create_character', { name: 'Mina', role: 'protagonist', appearanceLock: 'LOCK', generateBaseImage: false })
    const { result, toolResult } = await adapter.call(ctx, toolCall, opts)
    expect(result.isError).toBeUndefined()
    expect(result.content).toHaveLength(1)
    expect(result.content[0]).toMatchObject({ type: 'text' })
    expect(toolResult).toMatchObject({ toolCallId: toolCall.id, name: 'create_character', ok: true })
    expect(await s.characters.list(ctx)).toHaveLength(1)
  })

  it('maps a failed call to isError with the registry message', async () => {
    const { adapter, ctx, opts } = await setup()
    const { result, toolResult } = await adapter.call(ctx, adapter.makeCall('create_character', {}), opts)
    expect(result.isError).toBe(true)
    expect(toolResult.ok).toBe(false)
    expect(result.content).toHaveLength(1)
    const first = result.content[0]
    expect(first.type === 'text' && first.text).toMatch(/^Invalid input for create_character: /)
  })

  it('returns tool images as image content after the text', async () => {
    const png = encodeSolidPng(2, 2, [10, 20, 30])
    const stub = defineTool({
      name: 'draw',
      description: 'stub',
      input: z.object({}),
      handler: async (_input, ctx) => {
        await fs.promises.mkdir(ctx.project.paths.resolveAsset('characters'), { recursive: true })
        await fs.promises.writeFile(ctx.project.paths.resolveAsset('characters/x.png'), png)
        return { content: 'drew it', images: ['characters/x.png', 'characters/gone.png'] }
      }
    })
    const { adapter, ctx, opts, s } = await setup(new ToolRegistry([stub]))
    const { result, toolResult } = await adapter.call(ctx, adapter.makeCall('draw', {}), opts)
    const expected = await loadImageForTextModel(ctx, s.imageOps, 'characters/x.png')
    expect(toolResult.images).toEqual(['characters/x.png', 'characters/gone.png'])
    expect(result.isError).toBeUndefined()
    expect(result.content).toEqual([
      { type: 'text', text: 'drew it' },
      { type: 'image', data: expected.base64, mimeType: expected.mime },
      { type: 'text', text: '[image no longer available: characters/gone.png]' }
    ])
  })

  it('keeps the tool result when an image cannot be loaded', async () => {
    const stub = defineTool({
      name: 'draw',
      description: 'stub',
      input: z.object({}),
      handler: async () => ({ content: 'drew it', images: ['characters/x.png'] })
    })
    const { adapter, ctx, opts, s } = await setup(new ToolRegistry([stub]))
    s.imageOps.downscale = async () => {
      throw new Error('EBUSY')
    }
    await fs.promises.mkdir(ctx.paths.resolveAsset('characters'), { recursive: true })
    await fs.promises.writeFile(ctx.paths.resolveAsset('characters/x.png'), encodeSolidPng(2, 2, [1, 2, 3]))
    const { result, toolResult } = await adapter.call(ctx, adapter.makeCall('draw', {}), opts)
    expect(toolResult.ok).toBe(true)
    expect(result).toEqual({ content: [{ type: 'text', text: 'drew it' }, { type: 'text', text: '[image could not be loaded: characters/x.png]' }] })
  })

  it('turns a failure to gather the project state into an error result', async () => {
    const { adapter, ctx, opts, s } = await setup()
    s.characters.list = async () => {
      throw new Error('characters.json is locked')
    }
    const toolCall = adapter.makeCall('get_project_state', {})
    const { result, toolResult } = await adapter.call(ctx, toolCall, opts)
    expect(toolResult).toEqual({ toolCallId: toolCall.id, name: 'get_project_state', ok: false, content: 'characters.json is locked', images: [] })
    expect(result).toEqual({ content: [{ type: 'text', text: 'characters.json is locked' }], isError: true })
  })

  it('returns the project state snapshot for get_project_state', async () => {
    const { adapter, ctx, opts } = await setup()
    const toolCall = adapter.makeCall('get_project_state', {})
    const { result, toolResult } = await adapter.call(ctx, toolCall, opts)
    expect(toolResult).toMatchObject({ toolCallId: toolCall.id, name: 'get_project_state', ok: true, images: [] })
    expect(toolResult.content.startsWith('<project_state>')).toBe(true)
    expect(result).toEqual({ content: [{ type: 'text', text: toolResult.content }] })
  })

  it('get_project_state names the episode the window shows', async () => {
    const { adapter, ctx, opts, s } = await setup()
    await s.episodes.create(ctx, { title: 'First Light' })
    const second = await s.episodes.create(ctx, { title: 'Second Moon' })
    s.activeContext.set({ projectId: ctx.id, episodeId: second.id })
    const { toolResult } = await adapter.call(ctx, adapter.makeCall('get_project_state', {}), opts)
    expect(toolResult.content).toContain('Second Moon')
    expect(toolResult.content).not.toContain('First Light')
  })

  it('hands the request signal and thread key to the handler', async () => {
    const seen: { aborted: boolean; threadKey: string }[] = []
    const stub = defineTool({
      name: 'probe',
      description: 'stub',
      input: z.object({}),
      handler: async (_input, ctx) => {
        seen.push({ aborted: ctx.signal.aborted, threadKey: ctx.threadKey })
        return { content: 'ok' }
      }
    })
    const { adapter, ctx } = await setup(new ToolRegistry([stub]))
    const controller = new AbortController()
    controller.abort()
    await adapter.call(ctx, adapter.makeCall('probe', {}), { signal: controller.signal, threadKey: 'ses_000000abcd' })
    expect(seen).toEqual([{ aborted: true, threadKey: 'ses_000000abcd' }])
  })

  it("get_project_state names the episode it is given over the window's", async () => {
    const { adapter, ctx, opts, s } = await setup()
    const first = await s.episodes.create(ctx, { title: 'First Light' })
    const second = await s.episodes.create(ctx, { title: 'Second Moon' })
    s.activeContext.set({ projectId: ctx.id, episodeId: second.id })
    const { toolResult } = await adapter.call(ctx, adapter.makeCall('get_project_state', {}), { ...opts, episodeId: first.id })
    expect(toolResult.content).toContain('First Light')
    expect(toolResult.content).not.toContain('Second Moon')
  })

  describe('target', () => {
    const none = { projectId: null, episodeId: null }

    it('is null with no project named and none in the window', async () => {
      const { adapter } = await setup()
      expect(await adapter.target(none)).toBeNull()
    })

    it('is the project and episode the window shows when none is named', async () => {
      const { adapter, ctx, s } = await setup()
      s.activeContext.set({ projectId: ctx.id, episodeId: 'epi_0000000001' })
      const target = await adapter.target(none)
      expect(target?.ctx.id).toBe(ctx.id)
      expect(target?.episodeId).toBe('epi_0000000001')
    })

    it("is null when the window's project no longer opens", async () => {
      const { adapter, s } = await setup()
      s.activeContext.set({ projectId: 'prj_0000000000', episodeId: null })
      expect(await adapter.target(none)).toBeNull()
    })

    it('is the named project and episode, whatever the window shows', async () => {
      const { adapter, ctx, s } = await setup()
      const other = await s.projects.create({ title: 'Other' })
      s.activeContext.set({ projectId: other.id, episodeId: 'epi_0000000009' })
      const target = await adapter.target({ projectId: ctx.id, episodeId: 'epi_0000000001' })
      expect(target?.ctx.id).toBe(ctx.id)
      expect(target?.episodeId).toBe('epi_0000000001')
      expect((await adapter.target({ projectId: ctx.id, episodeId: null }))?.episodeId).toBeNull()
    })

    it('throws when the named project does not open, rather than falling back to the window', async () => {
      const { adapter, ctx, s } = await setup()
      s.activeContext.set({ projectId: ctx.id, episodeId: null })
      await expect(adapter.target({ projectId: 'prj_0000000000', episodeId: null })).rejects.toThrow(
        /^The project this run belongs to \(prj_0000000000\) could not be opened: /
      )
    })
  })

  describe('instructions', () => {
    const paragraph =
      'You are connected to the Webtoon AI Harness through MCP. Call `get_project_state` before you plan or draw, and again after the user may have changed things. Read workflow docs with `read_workflow_doc`.'

    const pointer =
      'The agent guide is too long to send as MCP instructions: read it whole before your first task with `read_workflow_doc` {"name": "AGENTS"}. It has the operating loop, the tool catalog, failure handling and the Workflow Docs Index, which says which doc to read with `read_workflow_doc` before which task. Your messages carry no `<project_state>` block: where the guide relies on one, call `get_project_state`.'
    const head = `${paragraph}\n\n${pointer}`
    const cutNote = '[The digest is cut here to fit. The full guide has the rest.]'

    it('exports the connection paragraph, which backend runs get', () => {
      expect(CONNECTION_INSTRUCTIONS).toBe(paragraph)
    })

    it('is the paragraph and the pointer to the guide without a project', async () => {
      const { adapter } = await setup()
      expect(await adapter.instructions(null)).toBe(head)
    })

    it("is a digest of the project's guide within 4,096 characters, pointing to the whole guide", async () => {
      const { adapter, ctx, s } = await setup()
      const text = await adapter.instructions(ctx)
      // Claude Code keeps only the first 4,096 characters of a server's instructions.
      expect(text.length).toBeLessThanOrEqual(4096)
      expect(text.startsWith(`${head}\n\n## Mission\n\nYou co-create one vertical-scroll webtoon`)).toBe(true)
      // The Mission up to its first subsection, then each rule's headline without its details.
      expect(text).toContain('The user works in the same project at the same time')
      expect(text).not.toContain('How to read the examples')
      const agentsMd = await s.docs.agentsMd(ctx)
      const headlines = agentsMd.split(/\r?\n/).filter((line) => /^\*\*R\d+\b/.test(line))
      expect(headlines).toHaveLength(12)
      for (const line of headlines) expect(text).toContain(line)
      expect(text).toContain('## Hard Rules\n\nThese rules hold in every chat')
      expect(text).not.toContain('Unnamed extras')
      expect(text).not.toContain('## Tool Catalog')
      // The shipped guide fits whole: a Mission that grows past the room left would cut the last rules.
      expect(text).not.toContain(cutNote)
    })

    it('reads a guide with Windows line endings the same way', async () => {
      const { adapter, ctx, s } = await setup()
      const expected = await adapter.instructions(ctx)
      const agentsMd = await s.docs.agentsMd(ctx)
      vi.spyOn(s.docs, 'agentsMd').mockResolvedValue(agentsMd.replace(/\r?\n/g, '\r\n'))
      expect(await adapter.instructions(ctx)).toBe(expected)
    })

    it('cuts a guide too long to fit at a line, and never the head', async () => {
      const { adapter, ctx, s } = await setup()
      vi.spyOn(s.docs, 'agentsMd').mockResolvedValue(`# Webtoon Agent\n\n## Mission\n\n${'Draw one beat per panel.\n'.repeat(400)}\n## Hard Rules\n\n**R1 Roster first** — create them first.\n`)
      const text = await adapter.instructions(ctx)
      expect(text.length).toBeLessThanOrEqual(4096)
      expect(text.startsWith(`${head}\n\n## Mission\n\nDraw one beat per panel.\n`)).toBe(true)
      expect(text.endsWith(`Draw one beat per panel.\n\n${cutNote}`)).toBe(true)
      expect(text).not.toContain('R1 Roster first')
    })

    it('leaves out a heading whose first line does not fit', async () => {
      const { adapter, ctx, s } = await setup()
      vi.spyOn(s.docs, 'agentsMd').mockResolvedValue(`# Webtoon Agent\n\n## Mission\n\n${'x'.repeat(5000)}\n`)
      expect(await adapter.instructions(ctx)).toBe(`${head}\n\n${cutNote}`)
    })

    it('is the head alone for a guide with neither a Mission nor Hard Rules', async () => {
      const { adapter, ctx, s } = await setup()
      vi.spyOn(s.docs, 'agentsMd').mockResolvedValue('# My guide\n\nDraw nicely.\n')
      expect(await adapter.instructions(ctx)).toBe(head)
    })
  })

  it('exports the no-project message', () => {
    expect(NO_PROJECT).toBe('Open a project in the Webtoon AI Harness window first.')
  })
})
