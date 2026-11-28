import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { buildCheckMessage } from '../domain/consistency-checker'
import { listSections } from '../domain/markdown-sections'
import { CAMERA_CUES, STORYBOARD_PUSH, baseReferencePrompt, composePanelPrompt, editPanelPrompt, itemReferencePrompt, itemUsagePrompt, locationReferencePrompt, locationStatePrompt, storyboardPrompt, variationPrompt } from '../domain/prompts'
import { makeCharacter, makeItem, makeItemUsage, makeLocation, makeLocationState, makePanel, makeVariation } from '../test/factories'
import { extractSection } from './system-prompt'
import { ALL_TOOL_NAMES, buildAgentTools } from './tools'
import { buildPanelChatTools } from './tools/panel-chat-tools'
import type { ToolContext, ToolRegistry } from './tools/registry'

// Lints the shipped workflow docs against the code they describe: required sections, the hard
// rules, the tool catalog, tool names, example tool calls and the prompt templates.

const DOCS_DIR = path.resolve('resources', 'agent-docs')
const read = (name: string): string => fs.readFileSync(path.join(DOCS_DIR, ...`${name}.md`.split('/')), 'utf8')

const REQUIRED: Record<string, string[]> = {
  AGENTS: ['Mission', 'Operating Loop', 'Story Direction', 'Hard Rules', 'Tool Catalog', 'Workflow Docs Index', 'Communication Style', 'Failure Handling'],
  'workflows/story-direction': ['Purpose', 'Directing the Story', 'Story Bible', 'Beats and Outline', 'Episode Structure', 'Vertical Pacing', 'Continuity Across Sessions', 'Conflicts and Retcons', 'Examples'],
  'workflows/character-creation': ['Purpose', 'Character Sheet', 'Writing the Appearance Lock', 'Base Reference Image', 'Variations', 'Variation Naming', 'When Not to Create a Variation', 'Automating Creation from Chat', 'Updating Characters', 'Examples'],
  'workflows/item-creation': ['Purpose', 'Item Sheet', 'Writing the Item Lock', 'Base Reference Image', 'Usages', 'Reusing Usages', 'When to Create an Item', 'Using Items in Panels', 'Examples'],
  'workflows/location-creation': ['Purpose', 'Location Sheet', 'Writing the Layout', 'Base Picture', 'States', 'Cameras', 'When to Create a Location', 'Using Locations in Panels', 'Examples'],
  'workflows/panel-generation': ['Purpose', 'Pipeline', 'Selecting the Cast', 'Choosing Variations', 'Using the Previous Panel', 'Shot and Aspect Selection', 'Attaching Items', 'Writing the Description', 'Dialogue and SFX', 'Off-Panel Mentions', 'Reading the Consistency Check', 'Storyboards', 'Examples'],
  'workflows/style-setup': ['Purpose', 'Choosing a Style', 'Writing a Style', 'When the Style Is Locked', 'Examples'],
  'workflows/panel-editing': ['Purpose', 'Scope', 'Edit vs Regenerate', 'Preserving Identity', 'Versions and Revert', 'Dialogue-Only Changes', 'Reporting Changes', 'Examples'],
  'reference/webtoon-style-guide': ['Format', 'Panel Aspects', 'Panel Layout', 'Shot Vocabulary', 'Pacing and Gutters', 'Dialogue Conventions', 'Color and Lighting Continuity', 'Genre Notes'],
  'reference/prompt-templates': ['Panel Prompt', 'Base Reference Prompt', 'Variation Prompt', 'Item Reference Prompt', 'Item Usage Prompt', 'Location Reference Prompt', 'Location State Prompt', 'Storyboard Thumbnail Prompt', 'Panel Edit Prompt', 'Consistency Check Prompt'],
  'reference/consistency-checklist': ['Checklist', 'Output Format', 'Severity', 'Retry Guidance'],
  'reference/sheet-checklist': ['Checklist', 'Output Format', 'Severity', 'Retry Guidance']
}
const DOCS = Object.keys(REQUIRED)

/** Snake-case keys the code itself writes into `<project_state>` / `<panel_context>`: the only backticked snake_case that is not a tool. */
const NON_TOOL_TOKENS = ['current_episode', 'recent_panels', 'continuity_notes', 'off_panel_mentions', 'custom_prompt', 'style_override']

const CHECK_CONTRACT = 'Respond with only one JSON object: {"passed": true|false, "issues": ["…"]}'

/** The fenced code blocks whose text is `<tool_name> {…}`: the docs' example tool calls. */
function exampleCalls(md: string): { tool: string; json: string }[] {
  const out: { tool: string; json: string }[] = []
  for (const block of md.matchAll(/^```[^\n]*\n([\s\S]*?)^```/gm)) {
    const call = /^([a-z]+(?:_[a-z]+)+) (\{[\s\S]*\})\s*$/.exec(block[1])
    if (call) out.push({ tool: call[1], json: call[2] })
  }
  return out
}

type JsonSchema = { properties?: Record<string, JsonSchema>; items?: JsonSchema; anyOf?: JsonSchema[]; oneOf?: JsonSchema[]; type?: string | string[] }

/** Paths of object keys in `value` that `schema` does not declare (zod would strip them silently). */
function undeclaredKeys(value: unknown, schema: JsonSchema, at: string): string[] {
  const variants = schema.anyOf ?? schema.oneOf
  if (variants) return variants.map((v) => undeclaredKeys(value, v, at)).reduce((best, next) => (next.length < best.length ? next : best))
  if (Array.isArray(value)) return schema.items ? value.flatMap((v, i) => undeclaredKeys(v, schema.items!, `${at}[${i}]`)) : []
  if (value !== null && typeof value === 'object') {
    const props = schema.properties ?? {}
    return Object.entries(value).flatMap(([key, v]) => (key in props ? undeclaredKeys(v, props[key], `${at}.${key}`) : [`${at}.${key}`]))
  }
  return []
}

const NOT_RUN = 'example input accepted'
/** A context whose services refuse every use: a handler that gets past input validation stops with NOT_RUN. */
const stubContext = {
  services: new Proxy({}, { get: () => { throw new Error(NOT_RUN) } }),
  project: {},
  signal: new AbortController().signal,
  threadKey: 'lint'
} as unknown as ToolContext

const registries: ToolRegistry[] = [buildAgentTools({ vision: true }), buildPanelChatTools('pnl_0000000000', { vision: true })]

describe('workflow docs lint', () => {
  it.each(Object.entries(REQUIRED))('%s has its required sections', (name, sections) => expect(listSections(read(name))).toEqual(expect.arrayContaining(sections)))

  it.each(DOCS)('%s starts with a "# " title for the doc index', (name) => expect(read(name)).toMatch(/^# \S/))

  it('AGENTS.md states R1–R12', () => {
    for (let i = 1; i <= 12; i++) expect(read('AGENTS')).toMatch(new RegExp(`\\*\\*R${i}\\b`))
  })

  it('the Hard Rules section alone carries R1–R12 (the panel side chat sees only that section)', () => {
    const rules = extractSection(read('AGENTS'), 'Hard Rules')
    for (let i = 1; i <= 12; i++) expect(rules).toMatch(new RegExp(`\\*\\*R${i}\\b`))
  })

  it('every tool is in the Tool Catalog', () => {
    const cat = extractSection(read('AGENTS'), 'Tool Catalog')
    for (const t of ALL_TOOL_NAMES) expect(cat).toContain('`' + t + '`')
  })

  it('every tool has its own bullet in the Tool Catalog', () => {
    const cat = extractSection(read('AGENTS'), 'Tool Catalog')
    for (const t of ALL_TOOL_NAMES) expect(cat).toMatch(new RegExp('^- `' + t + '`', 'm'))
  })

  it('docs reference only real tools', () => {
    for (const name of DOCS) {
      for (const [, tok] of read(name).matchAll(/`([a-z]+(?:_[a-z]+)+)`/g)) expect([...ALL_TOOL_NAMES, ...NON_TOOL_TOKENS], `${name}: ${tok}`).toContain(tok)
    }
  })

  it('every example tool call names a real tool and uses only its real input fields', async () => {
    let checked = 0
    for (const name of DOCS) {
      for (const { tool, json } of exampleCalls(read(name))) {
        const where = `${name}: ${tool} ${json.slice(0, 80)}`
        let input: unknown
        expect(() => (input = JSON.parse(json)), where).not.toThrow()
        const registry = registries.find((r) => r.names().includes(tool))
        expect(registry, `${where}: unknown tool`).toBeDefined()
        const spec = registry!.specs().find((s) => s.name === tool)!
        expect(undeclaredKeys(input, spec.inputSchema as JsonSchema, 'input'), where).toEqual([])
        const result = await registry!.execute({ id: 'lint', name: tool, input }, stubContext)
        expect(result.content, where).toBe(NOT_RUN)
        checked++
      }
    }
    expect(checked).toBeGreaterThanOrEqual(25)
  })

  it('prompt templates mirror the code markers', () => {
    const s = extractSection(read('reference/prompt-templates'), 'Panel Prompt')
    for (const m of ['[STYLE]', '[SETTING]', '[ACTION]', '[CHARACTERS]', '[CONTINUITY]']) expect(s).toContain(m)
  })

  it('prompt templates reproduce the prompt builders verbatim', () => {
    const doc = read('reference/prompt-templates')
    const character = makeCharacter({
      name: '{name}',
      appearanceLock: '{appearanceLock}',
      variations: [makeVariation({ name: '{variation.name}', delta: '{variation.delta}', status: 'ready', imagePath: 'characters/a.png' })]
    })
    const panel = composePanelPrompt({
      stylePreset: '{stylePreset}',
      panel: {
        description: '{description}',
        setting: '{setting}',
        shot: '{shot}' as never,
        aspect: '{aspect}' as never,
        frame: 'bordered',
        characters: [{ characterId: character.id, variationId: character.variations[0].id, action: '{action}', expression: '{expression}', position: '{position}' as never }],
        items: [],
        continuityNotes: '{continuityNotes}'
      },
      roster: new Map([[character.id, character]]),
      itemRoster: new Map(),
      previous: { panelId: 'pnl_0000000002', imagePath: 'panels/b.png' },
      maxReferences: 4
    }).prompt.replace('(reference image 1)', '(reference image {n})').replace('(reference image 2)', '(reference image {m})')
    expect(extractSection(doc, 'Panel Prompt')).toContain(panel)

    expect(extractSection(doc, 'Base Reference Prompt')).toContain(baseReferencePrompt(character, '{stylePreset}'))
    const variation = makeVariation({ name: '{variation.name}', kind: 'outfit', delta: '{variation.delta}' })
    expect(extractSection(doc, 'Variation Prompt')).toContain(variationPrompt(character, variation, '{stylePreset}'))
    expect(extractSection(doc, 'Panel Edit Prompt')).toContain(editPanelPrompt('{instruction}', [{ name: '{name}', appearanceLock: '{appearanceLock}' }]))
  })

  const placeholderItem = () => makeItem({ name: '{item.name}', appearanceLock: '{item.appearanceLock}' })
  const placeholderUsage = (kind: 'state' | 'action') => makeItemUsage({ name: '{usage.name}', kind, delta: '{usage.delta}' })
  /** A character and an item with a ready action usage, both written with placeholders. */
  function withItem() {
    const character = makeCharacter({
      name: '{name}',
      appearanceLock: '{appearanceLock}',
      variations: [makeVariation({ name: '{variation.name}', delta: '{variation.delta}', status: 'ready', imagePath: 'characters/a.png' })]
    })
    const item = makeItem({
      name: '{item.name}',
      appearanceLock: '{item.appearanceLock}',
      usages: [makeItemUsage({ name: '{usage.name}', kind: 'action', delta: '{usage.delta}', status: 'ready', imagePath: 'items/a.png' })]
    })
    return { character, item, entry: { itemId: item.id, usageId: item.usages[0].id, heldBy: character.id, action: '{item.action}' } }
  }

  it('prompt templates reproduce the storyboard thumbnail prompt, its camera cues and the [LAYOUT] line verbatim', () => {
    const doc = read('reference/prompt-templates')
    const section = extractSection(doc, 'Storyboard Thumbnail Prompt')
    const character = makeCharacter({ name: '{name}', appearance: { age: '{age}', gender: '{gender}', build: '{build}', height: '{height}' } as never, variations: [makeVariation({ name: 'Base' })] })
    const holder = makeCharacter({ id: 'chr_0000000009', name: '{holder}' })
    const item = makeItem({ name: '{item.name}', usages: [makeItemUsage({ name: 'Base', kind: 'base' })] })
    const state = makeLocationState({ kind: 'base' })
    const location = makeLocation({ layout: '{location.layout}', states: [state] })
    const lines = storyboardPrompt(
      {
        description: '{description}',
        shot: '{shot}' as never,
        aspect: '{aspect}' as never,
        location: { locationId: location.id, stateId: state.id, camera: 'main' },
        characters: [{ characterId: character.id, variationId: character.variations[0].id, action: '{action}', expression: '{expression}', position: '{position}' as never }],
        items: [{ itemId: item.id, usageId: item.usages[0].id, heldBy: holder.id, action: '{item.action}' }]
      },
      new Map([character, holder].map((c) => [c.id, c])),
      new Map([[item.id, item]]),
      new Map([[location.id, location]]),
      '{note}'
    ).split('\n')
    // A placeholder description names no camera, so the Camera line is put in by hand, where the builder writes it.
    lines.splice(2, 0, `Camera: {camera cues} ${STORYBOARD_PUSH}`)
    expect(section).toContain(lines.join('\n'))
    for (const cue of Object.values(CAMERA_CUES)) expect(section).toContain(`| ${cue} |`)
    expect(extractSection(doc, 'Panel Prompt')).toContain(
      composePanelPrompt({ stylePreset: 'S', panel: makePanel({ characters: [] }), roster: new Map(), itemRoster: new Map(), previous: null, sketch: 'panels/s.png', maxReferences: 4 })
        .prompt.split('\n')
        .find((line) => line.startsWith('[LAYOUT]'))!
        .replace('(reference image 1)', '(reference image {s})')
    )
  })

  it('prompt templates reproduce the item prompt builders verbatim', () => {
    const doc = read('reference/prompt-templates')
    expect(extractSection(doc, 'Item Reference Prompt')).toContain(itemReferencePrompt(placeholderItem(), '{stylePreset}'))
    expect(extractSection(doc, 'Item Usage Prompt')).toContain(itemUsagePrompt(placeholderItem(), placeholderUsage('state'), '{stylePreset}'))
    expect(extractSection(doc, 'Item Usage Prompt')).toContain(itemUsagePrompt(placeholderItem(), placeholderUsage('action'), '{stylePreset}'))
  })

  it('prompt templates reproduce a panel prompt with items verbatim', () => {
    const { character, item, entry } = withItem()
    const prompt = composePanelPrompt({
      stylePreset: '{stylePreset}',
      panel: {
        description: '{description}',
        setting: '{setting}',
        shot: '{shot}' as never,
        aspect: '{aspect}' as never,
        frame: 'bordered',
        characters: [{ characterId: character.id, variationId: character.variations[0].id, action: '{action}', expression: '{expression}', position: '{position}' as never }],
        items: [entry],
        continuityNotes: '{continuityNotes}'
      },
      roster: new Map([[character.id, character]]),
      itemRoster: new Map([[item.id, item]]),
      previous: { panelId: 'pnl_0000000002', imagePath: 'panels/b.png' },
      maxReferences: 4
    })
      .prompt.replace('(reference image 1)', '(reference image {n})')
      .replace('(reference image 2)', '(reference image {k})')
      .replace('(reference image 3)', '(reference image {m})')
    expect(extractSection(read('reference/prompt-templates'), 'Panel Prompt')).toContain(prompt)
  })

  it('prompt templates reproduce the other two [CONTINUITY] lines verbatim', () => {
    const base = {
      stylePreset: '{stylePreset}',
      panel: { description: '{description}', setting: '{setting}', shot: '{shot}' as never, aspect: '{aspect}' as never, frame: 'bordered' as const, characters: [], items: [], continuityNotes: '{continuityNotes}' },
      roster: new Map(),
      itemRoster: new Map(),
      maxReferences: 4
    }
    const lastLine = (previous: Parameters<typeof composePanelPrompt>[0]['previous']) => composePanelPrompt({ ...base, previous }).prompt.split('\n').at(-1)!
    const section = extractSection(read('reference/prompt-templates'), 'Panel Prompt')
    expect(section).toContain(lastLine({ panelId: 'pnl_0000000002', imagePath: 'panels/b.png', earlier: true }).replace('(reference image 1)', '(reference image {m})'))
    expect(section).toContain(lastLine(null))
  })

  it('prompt templates reproduce the [REFERENCE PANELS] line verbatim', () => {
    const line = (n: number): string => {
      const base = { stylePreset: 'S', panel: { description: 'd', setting: 's', shot: 'medium' as const, aspect: '2:3' as const, frame: 'bordered' as const, characters: [], items: [], continuityNotes: '' }, roster: new Map(), itemRoster: new Map(), previous: null, maxReferences: 8 }
      const chosen = Array.from({ length: n }, (_, i) => ({ panelId: `pnl_000000000${i}`, imagePath: `panels/${i}.png` }))
      return composePanelPrompt({ ...base, referencePanels: chosen }).prompt.split('\n').find((l) => l.startsWith('[REFERENCE PANELS]'))!
    }
    const section = extractSection(read('reference/prompt-templates'), 'Panel Prompt')
    expect(section).toContain(line(1).replace('image 1', 'image {r}'))
    expect(section).toContain(line(2).replace('1 and 2', '{r1} and {r2}').slice('[REFERENCE PANELS] '.length))
    expect(line(3)).toContain('Reference images 1, 2 and 3 are panels the user chose')
    expect(section).toContain('{r1}, {r2} and {r3}')
  })

  /** A location written in placeholders, in a state with a ready picture of its own. */
  function placeholderLocation() {
    const state = makeLocationState({ id: 'lst_0000000002', name: '{state.name}', kind: 'state', delta: '{state.delta}', status: 'ready', imagePath: 'locations/b.png' })
    return makeLocation({ name: '{location.name}', layout: '{location.layout}', states: [makeLocationState({ status: 'ready', imagePath: 'locations/a.png' }), state] })
  }

  it('prompt templates reproduce the location prompts and the [LOCATION] line verbatim', () => {
    const doc = read('reference/prompt-templates')
    const location = placeholderLocation()
    expect(extractSection(doc, 'Location Reference Prompt')).toContain(locationReferencePrompt(location, '{stylePreset}'))
    expect(extractSection(doc, 'Location State Prompt')).toContain(locationStatePrompt(location, location.states[1], '{stylePreset}'))
    const line = (camera: string): string =>
      composePanelPrompt({
        stylePreset: '{stylePreset}',
        panel: { description: '{description}', setting: '{setting}', shot: '{shot}' as never, aspect: '{aspect}' as never, frame: 'bordered', characters: [], items: [], continuityNotes: '', location: { locationId: location.id, stateId: 'lst_0000000002', camera } },
        roster: new Map(),
        itemRoster: new Map(),
        locations: new Map([[location.id, location]]),
        previous: null,
        maxReferences: 4
      })
        .prompt.split('\n')
        .slice(1, 4)
        .join('\n')
        .replace('(reference image 1)', '(reference image {l})')
    const section = extractSection(doc, 'Panel Prompt')
    expect(section).toContain(line('main'))
    const reverse = line('reverse').split('\n')[1]
    expect(section).toContain(reverse.slice(reverse.indexOf('Camera:'), reverse.indexOf(' The reference shows')))
  })

  it('prompt templates reproduce the consistency checker user message with a location verbatim', () => {
    const character = makeCharacter({
      name: '{name}',
      appearanceLock: '{appearanceLock}',
      variations: [makeVariation({ name: '{variation.name}', delta: '{variation.delta}', status: 'ready', imagePath: 'characters/a.png' })]
    })
    const location = placeholderLocation()
    const message = buildCheckMessage({
      references: [
        { relPath: 'characters/a.png', label: '{name}', subject: { kind: 'character', id: character.id } },
        { relPath: 'locations/b.png', label: '{location.name} (the empty place, main camera angle)', subject: { kind: 'location', id: location.id } },
        { relPath: 'panels/b.png', label: 'previous panel', subject: { kind: 'previous' } }
      ],
      panel: {
        ...makePanel({ characters: [{ characterId: character.id, variationId: character.variations[0].id }], location: { locationId: location.id, stateId: 'lst_0000000002', camera: '{camera}' } }),
        description: '{description}',
        setting: '{setting}',
        shot: '{shot}' as never,
        continuityNotes: '{continuityNotes}'
      },
      roster: [character],
      itemRoster: [],
      locations: [location]
    })
    expect(extractSection(read('reference/prompt-templates'), 'Consistency Check Prompt')).toContain(message)
  })

  /** Three cast members written with placeholders, each with a ready sheet of its own. */
  function placeholderCast() {
    return [1, 2, 3].map((n) =>
      makeCharacter({
        name: '{name}',
        appearanceLock: '{appearanceLock}',
        variations: [makeVariation({ name: '{variation.name}', delta: '{variation.delta}', status: 'ready', imagePath: `characters/${n}.png` })]
      })
    )
  }

  it('prompt templates reproduce a panel prompt with packed character sheets verbatim', () => {
    const cast = placeholderCast()
    const prompt = composePanelPrompt({
      stylePreset: '{stylePreset}',
      panel: {
        description: '{description}',
        setting: '{setting}',
        shot: '{shot}' as never,
        aspect: '{aspect}' as never,
        frame: 'bordered',
        characters: cast.map((c) => ({ characterId: c.id, variationId: c.variations[0].id, action: '{action}', expression: '{expression}', position: '{position}' as never })),
        items: [],
        continuityNotes: '{continuityNotes}'
      },
      roster: new Map(cast.map((c) => [c.id, c])),
      itemRoster: new Map(),
      previous: { panelId: 'pnl_0000000002', imagePath: 'panels/b.png' },
      maxReferences: 3,
      packing: { path: () => 'panels/pnl_0000000001/pack-a.png' }
    })
      .prompt.replace('(reference image 1)', '(reference image {n})')
      .replaceAll('reference image 2', 'reference image {p}')
      .replace('Reference image 2 holds 2 ', 'Reference image {p} holds {count} ')
      .replace('(reference image 3)', '(reference image {m})')
    expect(prompt).toContain('holds {count} character sheets')
    expect(extractSection(read('reference/prompt-templates'), 'Panel Prompt')).toContain(prompt)
  })

  it('prompt templates reproduce a panel edit prompt with items verbatim', () => {
    const edit = editPanelPrompt('{instruction}', [{ name: '{name}', appearanceLock: '{appearanceLock}' }], [{ name: '{item.name}', appearanceLock: '{item.appearanceLock}' }])
    expect(extractSection(read('reference/prompt-templates'), 'Panel Edit Prompt')).toContain(edit)
  })

  it('prompt templates reproduce the consistency checker user message verbatim', () => {
    const character = makeCharacter({
      name: '{name}',
      appearanceLock: '{appearanceLock}',
      variations: [makeVariation({ name: '{variation.name}', delta: '{variation.delta}', status: 'ready', imagePath: 'characters/a.png' })]
    })
    const message = buildCheckMessage({
      references: [
        { relPath: 'characters/a.png', label: '{name}', subject: { kind: 'character', id: character.id } },
        { relPath: 'panels/b.png', label: 'previous panel', subject: { kind: 'previous' } }
      ],
      panel: {
        ...makePanel({ characters: [{ characterId: character.id, variationId: character.variations[0].id }] }),
        description: '{description}',
        setting: '{setting}',
        shot: '{shot}' as never,
        continuityNotes: '{continuityNotes}'
      },
      roster: [character],
      itemRoster: []
    })
    expect(extractSection(read('reference/prompt-templates'), 'Consistency Check Prompt')).toContain(message)
  })

  it('prompt templates reproduce the consistency checker user message with items verbatim', () => {
    const { character, item, entry } = withItem()
    const message = buildCheckMessage({
      references: [
        { relPath: 'characters/a.png', label: '{name}', subject: { kind: 'character', id: character.id } },
        { relPath: 'items/a.png', label: '{item.name}', subject: { kind: 'item', id: item.id } },
        { relPath: 'panels/b.png', label: 'previous panel', subject: { kind: 'previous' } }
      ],
      panel: {
        ...makePanel({ characters: [{ characterId: character.id, variationId: character.variations[0].id }], items: [{ ...entry, action: '' }] }),
        description: '{description}',
        setting: '{setting}',
        shot: '{shot}' as never,
        continuityNotes: '{continuityNotes}'
      },
      roster: [character],
      itemRoster: [item]
    })
    expect(extractSection(read('reference/prompt-templates'), 'Consistency Check Prompt')).toContain(message)
  })

  it('prompt templates reproduce the consistency checker user message with packed sheets verbatim', () => {
    const cast = placeholderCast()
    const message = buildCheckMessage({
      references: [
        { relPath: 'characters/1.png', label: '{name}', subject: { kind: 'character', id: cast[0].id } },
        {
          relPath: 'panels/pnl_0000000001/pack-a.png',
          label: 'character sheets',
          subject: { kind: 'pack', members: cast.slice(1).map((c) => ({ subject: { kind: 'character' as const, id: c.id }, name: c.name, relPath: c.variations[0].imagePath! })) }
        },
        { relPath: 'panels/b.png', label: 'previous panel', subject: { kind: 'previous' } }
      ],
      panel: {
        ...makePanel({ characters: cast.map((c) => ({ characterId: c.id, variationId: c.variations[0].id })) }),
        description: '{description}',
        setting: '{setting}',
        shot: '{shot}' as never,
        continuityNotes: '{continuityNotes}'
      },
      roster: cast,
      itemRoster: []
    })
    expect(extractSection(read('reference/prompt-templates'), 'Consistency Check Prompt')).toContain(message)
  })

  it('the checklist makes gray hands Major and checks each item against its reference', () => {
    const checklist = read('reference/consistency-checklist')
    expect(extractSection(checklist, 'Severity')).toContain('gray hands')
    expect(extractSection(checklist, 'Checklist')).toContain('**Items, per item.**')
  })

  it('panel-editing says a layout change needs no redraw, where the panel side chat reads it', () => {
    const table = extractSection(read('workflows/panel-editing'), 'Edit vs Regenerate')
    const row = table.split('\n').find((line) => line.includes('`frame`'))
    expect(row, 'a row for the layout fields').toBeDefined()
    for (const word of ['`beside`', '`gapAfter`', '`update_panel_fields`', '9:16', '1:2', '1:3']) expect(row).toContain(word)
    expect(row!.trimEnd().endsWith('| no |')).toBe(true)
    // The composition row is about the picture's arrangement, not the panel's layout.
    expect(table.split('\n').find((line) => line.includes('A different composition'))).not.toMatch(/\blayout\b/)
    const catalog = extractSection(read('AGENTS'), 'Tool Catalog')
    const update = catalog.split('\n').find((line) => line.startsWith('- `update_panel` '))!
    expect(update).toContain('`frame`, `beside` and `gapAfter` need no redraw')
    expect(update).toContain('an aspect change between 9:16, 1:2 and 1:3')
  })

  it('sends the user to the version switcher in the editor header, and never to a side chat the app no longer has', () => {
    for (const name of DOCS) expect(read(name), name).not.toMatch(/side[- ]chat/i)
    const switchers = DOCS.flatMap((name) => read(name).split('\n').filter((line) => /switcher/i.test(line)))
    expect(switchers.length).toBeGreaterThanOrEqual(3)
    for (const line of switchers) expect(line).toMatch(/editor's header/)
  })

  it('panel-generation explains how items are attached', () => {
    const section = extractSection(read('workflows/panel-generation'), 'Attaching Items')
    for (const word of ['usageId', 'heldBy', 'reference image']) expect(section).toContain(word)
  })

  it('the consistency checklist ends with the exact output contract', () => {
    expect(read('reference/consistency-checklist').trimEnd().endsWith(CHECK_CONTRACT)).toBe(true)
  })

  it('docs are substantial', () => expect(DOCS.reduce((n, k) => n + read(k).split('\n').length, 0)).toBeGreaterThanOrEqual(1200))
})
