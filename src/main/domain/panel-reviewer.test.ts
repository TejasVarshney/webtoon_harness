import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ChatMessage } from '@shared/types'
import { WorkflowDocs } from '../agent/workflow-docs'
import { encodeSolidPng } from '../models/providers/png'
import type { TextProvider, TextTurnRequest, TextTurnResult } from '../models/providers/types'
import type { ModelRegistry, ResolvedModel } from '../models/registry'
import { writeFileAtomic } from '../storage/atomic'
import { makeCharacter, makePanel } from '../test/factories'
import { tempProject, type TempProject } from '../test/temp-project'
import { createIdentityImageOps } from './image-ops'
import { buildReviewMessage, PanelReviewer, parseReviewResponse, REVIEW_CHECKLIST_DOC } from './panel-reviewer'

const ISSUE = { severity: 'major', area: 'camera', problem: 'Asked low, drawn at eye level.', fix: 'The camera lies on the floor at her boots, pointing up.' }

describe('parseReviewResponse', () => {
  it('reads the verdict from the issues: fix with a major, pass without', () => {
    expect(parseReviewResponse(JSON.stringify({ verdict: 'pass', issues: [ISSUE] }))).toEqual({ verdict: 'fix', issues: [ISSUE], skipped: false, note: '' })
    const minor = { ...ISSUE, severity: 'minor' }
    expect(parseReviewResponse(JSON.stringify({ verdict: 'fix', issues: [minor] }))).toEqual({ verdict: 'pass', issues: [minor], skipped: false, note: '' })
    expect(parseReviewResponse('```json\n{"verdict": "pass", "issues": []}\n```')).toEqual({ verdict: 'pass', issues: [], skipped: false, note: '' })
  })

  it('drops issues that are not in the checklist shape, and keeps at most 5', () => {
    const odd = { severity: 'critical', area: 'camera', problem: 'x', fix: 'y' }
    const many = Array.from({ length: 7 }, (_, i) => ({ ...ISSUE, problem: `p${i}` }))
    expect(parseReviewResponse(JSON.stringify({ verdict: 'fix', issues: [odd, 'text', ISSUE] })).issues).toEqual([ISSUE])
    expect(parseReviewResponse(JSON.stringify({ verdict: 'fix', issues: many })).issues.map((i) => i.problem)).toEqual(['p0', 'p1', 'p2', 'p3', 'p4'])
  })

  it("keeps a bubbles issue's region, clamped to the panel, and drops a region that doesn't fit without dropping its issue", () => {
    const bubbles = { severity: 'major', area: 'bubbles', problem: 'Line 1 covers her face.', fix: 'Move it to the sky at the upper right.' }
    const read = (region: unknown) => parseReviewResponse(JSON.stringify({ verdict: 'fix', issues: [{ ...bubbles, region }] })).issues
    expect(read({ left: 0.3, top: -0.1, right: 0.6, bottom: 0.3 })).toEqual([{ ...bubbles, region: { left: 0.3, top: 0, right: 0.6, bottom: 0.3 } }])
    expect(read({ left: 0.6, top: 0.1, right: 0.3, bottom: 0.3 })).toEqual([bubbles])
    expect(read({ x: 0.3, y: 0.1 })).toEqual([bubbles])
    expect(read('top left')).toEqual([bubbles])
  })

  it("keeps the review's keepClear boxes that fit, and leaves the field out when none do", () => {
    const face = { left: 0.3, top: 0.3, right: 0.8, bottom: 0.6 }
    const read = (keepClear: unknown) => parseReviewResponse(JSON.stringify({ verdict: 'pass', issues: [], keepClear }))
    expect(read([face, { left: 0.9, top: 0, right: 0.1, bottom: 0.2 }, 'her face', { left: -0.2, top: 0.1, right: 0.2, bottom: 0.3 }]).keepClear).toEqual([face, { left: 0, top: 0.1, right: 0.2, bottom: 0.3 }])
    expect(read(['nothing'])).not.toHaveProperty('keepClear')
    expect(read(undefined)).not.toHaveProperty('keepClear')
  })

  it('ignores an applied mark from the model: only the app says what it did', () => {
    expect(parseReviewResponse(JSON.stringify({ verdict: 'fix', issues: [{ ...ISSUE, applied: 'redraw' }] })).issues).toEqual([ISSUE])
  })

  it.each([['prose', 'Looks great!'], ['no issues list', '{"verdict": "pass"}'], ['issues not a list', '{"verdict": "fix", "issues": "hands"}']])('reads %s as a skipped pass', (_name, text) => {
    expect(parseReviewResponse(text)).toEqual({ verdict: 'pass', issues: [], skipped: true, note: 'The review answer could not be read' })
  })
})

describe('buildReviewMessage', () => {
  const hana = makeCharacter({ id: 'chr_hana000001', name: 'Hana' })
  const panel = makePanel({
    shot: 'worms-eye',
    camera: 'On the path at her boots, pointing up',
    description: 'Hana walks on.',
    setting: 'Forest, night',
    characters: [{ characterId: hana.id, variationId: hana.variations[0].id, action: 'walking', expression: 'bored', position: 'center' }],
    dialogue: [{ id: 'dlg_0000000001', speakerId: hana.id, kind: 'speech', text: 'Move.', placement: null, style: null, tail: null }]
  })

  it('says what the panel was meant to be, names the speakers, and lists the images with the panel last', () => {
    const before = makePanel({ id: 'pnl_0000000009', shot: 'wide', description: 'Two beasts block the path.' })
    const text = buildReviewMessage({ panel, roster: [hana], previous: { panel: before, imageRelPath: 'panels/b.png' }, next: null })
    expect(text).toContain('1. The panel before this one (for context only)\n2. The panel under review')
    expect(text).toContain('Shot: worms-eye\n')
    expect(text).toContain('Camera: On the path at her boots, pointing up\n')
    expect(text).toContain('- Hana: action: walking; expression: bored; position: center')
    expect(text).toContain('1. speech (Hana): Move. [automatic: in the stack the app letters from the top of the panel]')
    expect(text).toContain('Panel before: wide, 2:3. Description: Two beasts block the path.')
    expect(text).toContain('Panel after: none')
  })

  it('numbers the lines and says where each bubble sits: the box a placed one covers, or where the app letters it', () => {
    const dialogue = [
      { ...panel.dialogue[0], placement: { x: 0.8, y: 0.2 } },
      { id: 'dlg_0000000002', speakerId: null, kind: 'sfx' as const, text: 'CRACK', placement: null, style: null, tail: null }
    ]
    const text = buildReviewMessage({ panel: { ...panel, dialogue }, roster: [hana], previous: null, next: null })
    expect(text).toContain('Dialogue, in reading order. The app letters it over the image (the picture has no text). Where each bubble sits is in fractions of the panel: x across from the left edge, y down from the top:\n')
    expect(text).toMatch(/\n1\. speech \(Hana\): Move\. \[placed: covers about x 0\.\d\d-0\.\d\d, y 0\.1\d-0\.2\d\]\n/)
    expect(text).toContain('\n2. sfx: CRACK [automatic: over the middle of the panel]\n')
  })

  it('without a panel before, the reviewed panel is image 1 and an empty camera says so', () => {
    const text = buildReviewMessage({ panel: { ...panel, camera: '', dialogue: [] }, roster: [hana], previous: null, next: null })
    expect(text).toContain('1. The panel under review')
    expect(text).toContain('Camera: (not given: judge the shot and the description)')
    expect(text).toContain('Dialogue: none')
    expect(text).toContain('Panel before: none (this is the first panel)')
  })
})

let tp: TempProject | undefined
afterEach(async () => {
  await tp?.cleanup()
  tp = undefined
})

const RESOLVED = { endpoint: { id: 'end_0000000000', kind: 'mock', options: {} }, model: { id: 'mdl_000000000a', modelId: 'mock-text' }, apiKey: null } as unknown as ResolvedModel

async function setup(opts: { model?: boolean; reply?: string; provider?: TextProvider } = {}) {
  const t = await tempProject()
  tp = t
  const docs = new WorkflowDocs(path.resolve('resources', 'agent-docs'))
  await docs.install(t.ctx)
  const png = encodeSolidPng(2, 3, [1, 2, 3])
  for (const rel of ['panels/a.png', 'panels/b.png']) await writeFileAtomic(path.join(t.ctx.paths.root, ...rel.split('/')), png)
  const turns: { req: TextTurnRequest; loaded: string[] }[] = []
  const provider: TextProvider = opts.provider ?? {
    async runTurn(req): Promise<TextTurnResult> {
      const message = req.messages.at(-1) as Extract<ChatMessage, { role: 'user' }>
      for (const p of message.imagePaths) await req.loadImage(p)
      turns.push({ req, loaded: message.imagePaths })
      return { text: opts.reply ?? '{"verdict": "pass", "issues": []}', toolCalls: [], stopReason: 'end', raw: null }
    }
  }
  const registry = { resolveOptional: vi.fn((role: string) => (role === 'review' && opts.model !== false ? RESOLVED : null)) } as unknown as ModelRegistry
  const reviewer = new PanelReviewer({ registry, docs, imageOps: createIdentityImageOps(), createTextProvider: () => provider, timeoutMs: 200 })
  return { ctx: t.ctx, reviewer, registry, turns }
}

describe('PanelReviewer.review', () => {
  const panel = makePanel({ description: 'Hana walks on.' })
  const before = makePanel({ id: 'pnl_0000000009' })

  it('asks the review model with the checklist as system prompt, the panel before first and the panel last', async () => {
    const { ctx, reviewer, registry, turns } = await setup({ reply: JSON.stringify({ verdict: 'fix', issues: [ISSUE] }) })
    const review = await reviewer.review(ctx, { panel, imageRelPath: 'panels/a.png', roster: [], previous: { panel: before, imageRelPath: 'panels/b.png' }, next: null })
    expect(review).toEqual({ verdict: 'fix', issues: [ISSUE], skipped: false, note: '' })
    expect(registry.resolveOptional).toHaveBeenCalledWith('review')
    expect(turns[0].loaded).toEqual(['panels/b.png', 'panels/a.png'])
    expect(turns[0].req.system).toBe(fs.readFileSync(path.resolve('resources', 'agent-docs', `${REVIEW_CHECKLIST_DOC}.md`), 'utf8'))
    expect(turns[0].req.tools).toEqual([])
  })

  it('is a skipped pass with a note when no model is assigned, and never calls a model', async () => {
    const { ctx, reviewer, turns } = await setup({ model: false })
    expect(await reviewer.review(ctx, { panel, imageRelPath: 'panels/a.png', roster: [], previous: null, next: null })).toEqual({
      verdict: 'pass',
      issues: [],
      skipped: true,
      note: 'No model is assigned to the review role (Settings → Models).'
    })
    expect(turns).toHaveLength(0)
  })

  it('never throws: a failing model or a timeout is a skipped pass', async () => {
    const failing = await setup({ provider: { runTurn: async () => Promise.reject(new Error('bridge down')) } })
    expect(await failing.reviewer.review(failing.ctx, { panel, imageRelPath: 'panels/a.png', roster: [], previous: null, next: null })).toMatchObject({ skipped: true, note: 'The review failed to run: bridge down' })
    const slow = await setup({ provider: { runTurn: () => new Promise(() => undefined) } })
    expect(await slow.reviewer.review(slow.ctx, { panel, imageRelPath: 'panels/a.png', roster: [], previous: null, next: null })).toMatchObject({ skipped: true, note: 'The review timed out after 0.2s' })
  })
})
