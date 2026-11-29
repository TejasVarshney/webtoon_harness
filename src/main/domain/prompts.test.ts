import { describe, expect, it } from 'vitest'
import type { Character, Item, Panel, PanelCharacter, PanelItem } from '@shared/types'
import { makeCharacter, makeItem, makeItemUsage, makeLocation, makeLocationState, makePanel, makeVariation } from '../test/factories'
import { CAMERA_NOTE, CAST_IDENTITY_NOTE, RENDER_NOTE, baseReferencePrompt, composePanelPrompt, editPanelPrompt, itemReferencePrompt, itemUsagePrompt, locationReferencePrompt, locationStatePrompt, sheetFixInstruction, variationPrompt } from './prompts'

describe('character prompts', () => {
  it('pins the base reference prompt', () =>
    expect(baseReferencePrompt(makeCharacter({ appearanceLock: 'LOCK' }), 'STYLE')).toBe(
      'Character reference sheet. STYLE. Full body, front view, neutral expression, standing straight, plain light-gray background, even studio lighting, no text. LOCK'
    ))

  it('pins the variation prompt', () =>
    expect(
      variationPrompt(makeCharacter({ appearanceLock: 'LOCK' }), makeVariation({ name: 'Outfit: School uniform', kind: 'outfit', delta: 'navy blazer' }), 'STYLE')
    ).toBe(
      'Character reference sheet. STYLE. Full body, front view, plain light-gray background, no text. LOCK Variation: Outfit: School uniform — navy blazer. Keep face, hair, body and colors identical to the reference image except for the variation.'
    ))
})

describe('item prompts', () => {
  it('item base prompt', () =>
    expect(itemReferencePrompt(makeItem({ appearanceLock: 'LOCK' }), 'STYLE')).toBe(
      'Item reference sheet. STYLE. The object alone, three-quarter view, centered, plain light-gray background, even studio lighting, no people, no hands, no text. LOCK'
    ))

  it('state usage prompt', () =>
    expect(
      itemUsagePrompt(makeItem({ appearanceLock: 'LOCK' }), makeItemUsage({ kind: 'state', name: 'Folded', delta: 'barrel folded back' }), 'STYLE')
    ).toBe(
      'Item reference sheet. STYLE. The object alone, three-quarter view, plain light-gray background, no people, no hands, no text. LOCK State: Folded — barrel folded back. Keep shape, size, materials, colors and markings identical to the reference image except for the state.'
    ))

  it('action usage prompt shows hands only', () =>
    expect(
      itemUsagePrompt(makeItem({ appearanceLock: 'LOCK' }), makeItemUsage({ kind: 'action', name: 'Firing', delta: 'cyan beam' }), 'STYLE')
    ).toBe(
      'Item usage reference sheet. STYLE. Plain light-gray background, no text. LOCK Usage: Firing — cyan beam. Show only plain gray hands and forearms, cropped at the elbow, with no face, body, clothing or jewelry, so the sheet shows only the grip, the motion and the effect. Keep shape, size, materials, colors and markings identical to the reference image.'
    ))
})

describe('sheet fix instruction', () => {
  const FIX = sheetFixInstruction(['X'])

  it('joins the issues, and gives nothing for none', () => {
    expect(sheetFixInstruction(['A is wrong', 'B is missing'])).toBe('Important details: A is wrong; B is missing.')
    expect(sheetFixInstruction([])).toBeUndefined()
  })

  it('appends the fix after one space on all four sheet prompts, and nothing without it', () => {
    const c = makeCharacter({ appearanceLock: 'LOCK' })
    const item = makeItem({ appearanceLock: 'LOCK' })
    const v = makeVariation({ name: 'Outfit: School uniform', kind: 'outfit', delta: 'navy blazer' })
    const state = makeItemUsage({ kind: 'state', name: 'Folded', delta: 'barrel folded back' })
    const action = makeItemUsage({ kind: 'action', name: 'Firing', delta: 'cyan beam' })
    expect(baseReferencePrompt(c, 'STYLE', FIX)).toBe(`${baseReferencePrompt(c, 'STYLE')} ${FIX}`)
    expect(variationPrompt(c, v, 'STYLE', FIX)).toBe(`${variationPrompt(c, v, 'STYLE')} ${FIX}`)
    expect(itemReferencePrompt(item, 'STYLE', FIX)).toBe(`${itemReferencePrompt(item, 'STYLE')} ${FIX}`)
    expect(itemUsagePrompt(item, state, 'STYLE', FIX)).toBe(`${itemUsagePrompt(item, state, 'STYLE')} ${FIX}`)
    expect(itemUsagePrompt(item, action, 'STYLE', FIX)).toBe(`${itemUsagePrompt(item, action, 'STYLE')} ${FIX}`)
    expect(baseReferencePrompt(c, 'STYLE', undefined)).toBe(baseReferencePrompt(c, 'STYLE'))
  })
})

// ---------------------------------------------------------------------------------------------
// Panel prompts
// ---------------------------------------------------------------------------------------------

function readyVariation(characterId: string, id: string, imagePath: string, name = 'Base', delta = '') {
  return makeVariation({ id, characterId, name, kind: name === 'Base' ? 'base' : 'outfit', delta, imagePath, status: 'ready' })
}

const mina = makeCharacter({
  id: 'chr_mina',
  name: 'Mina',
  appearanceLock: 'MINA_LOCK',
  variations: [
    readyVariation('chr_mina', 'var_m0', 'characters/chr_mina/base.png'),
    readyVariation('chr_mina', 'var_m1', 'characters/chr_mina/var_m1.png', 'Outfit: School uniform', 'navy blazer')
  ]
})
const jin = makeCharacter({
  id: 'chr_jin',
  name: 'Jin',
  appearanceLock: 'JIN_LOCK',
  variations: [readyVariation('chr_jin', 'var_j0', 'characters/chr_jin/base.png')]
})
const roster = new Map<string, Character>([
  [mina.id, mina],
  [jin.id, jin]
])

function cast(character: Character, variationId: string, action = '', expression = '', position: PanelCharacter['position'] = 'center'): PanelCharacter {
  return { characterId: character.id, variationId, action, expression, position }
}

function panel(o: Partial<Panel> = {}): Panel {
  return makePanel({ description: 'Mina meets Jin.', setting: 'Rooftop at dusk', shot: 'medium', aspect: '2:3', ...o })
}

const firing = makeItemUsage({ id: 'use_blaster_fire', itemId: 'itm_blaster', name: 'Firing', kind: 'action', delta: 'cyan beam', status: 'ready', imagePath: 'items/itm_blaster/fire.png' })
const resting = makeItemUsage({ id: 'use_blaster_base', itemId: 'itm_blaster', name: 'At rest', kind: 'base', delta: '', status: 'ready', imagePath: 'items/itm_blaster/base.png' })
const blaster = makeItem({ id: 'itm_blaster', name: 'Kestrel blaster', appearanceLock: 'BLOCK', usages: [resting, firing] })
const itemRoster = new Map<string, Item>([[blaster.id, blaster]])

function held(o: Partial<PanelItem> = {}): PanelItem {
  return { itemId: blaster.id, usageId: firing.id, heldBy: mina.id, action: 'aimed at the door', ...o }
}

const PREVIOUS = { panelId: 'pnl_prev', imagePath: 'panels/pnl_prev/ver_1.png' }

describe('composePanelPrompt', () => {
  it('composes the panel prompt with references in order', () => {
    const { prompt, references } = composePanelPrompt({
      stylePreset: 'STYLE',
      panel: panel({ characters: [cast(mina, 'var_m1', 'waves', 'smiling')] }),
      roster,
      itemRoster,
      previous: PREVIOUS,
      maxReferences: 4
    })
    expect(prompt.split('\n')[0]).toBe(
      `[STYLE] STYLE. Vertical-scroll webtoon panel, 2:3 aspect ratio, medium shot. No text, no speech bubbles, no captions, no watermark. ${RENDER_NOTE}`
    )
    expect(prompt).toContain('- Mina (reference image 1): MINA_LOCK Look: Outfit: School uniform — navy blazer. Action: waves. Expression: smiling. Position: center.')
    expect(prompt).toContain('[CONTINUITY] Continues directly from the previous panel (reference image 2).')
    expect(references).toEqual([
      { relPath: mina.variations[1].imagePath, label: 'Mina', subject: { kind: 'character', id: 'chr_mina' } },
      { relPath: 'panels/pnl_prev/ver_1.png', label: 'previous panel', subject: { kind: 'previous' } }
    ])
  })

  it('sends the layout sketch after the cast and before the previous panel, with a [LAYOUT] line', () => {
    const { prompt, references } = composePanelPrompt({
      stylePreset: 'STYLE',
      panel: panel({ characters: [cast(mina, 'var_m1')] }),
      roster,
      itemRoster,
      previous: PREVIOUS,
      sketch: 'panels/pnl_1/sketch-a.png',
      maxReferences: 4
    })
    expect(references.map((r) => r.subject.kind)).toEqual(['character', 'sketch', 'previous'])
    expect(references[1]).toEqual({ relPath: 'panels/pnl_1/sketch-a.png', label: 'layout sketch', subject: { kind: 'sketch' } })
    expect(prompt).toContain('[LAYOUT] Follow the rough composition of the sketch (reference image 2): ')
    expect(prompt).toContain('never copy its scribbled lines')
    expect(prompt).toContain('[CONTINUITY] Continues directly from the previous panel (reference image 3).')
  })

  it('leaves the sketch and its line out when the cast fills the reference cap, after the previous panel', () => {
    const { prompt, references } = composePanelPrompt({
      stylePreset: 'STYLE',
      panel: panel({ characters: [cast(mina, 'var_m1')] }),
      roster,
      itemRoster,
      previous: PREVIOUS,
      sketch: 'panels/pnl_1/sketch-a.png',
      maxReferences: 1
    })
    expect(references.map((r) => r.subject.kind)).toEqual(['character'])
    expect(prompt).not.toContain('[LAYOUT]')
  })

  it('has no [LAYOUT] line without a sketch', () => {
    const { prompt } = composePanelPrompt({ stylePreset: 'STYLE', panel: panel({ characters: [cast(mina, 'var_m1')] }), roster, itemRoster, previous: null, maxReferences: 4 })
    expect(prompt).not.toContain('[LAYOUT]')
  })

  describe('chosen panels', () => {
    const base = { stylePreset: 'STYLE', panel: panel({ characters: [] }), roster, itemRoster }
    const chosen = [
      { panelId: 'p1', imagePath: 'a.png' },
      { panelId: 'p2', imagePath: 'b.png' }
    ]

    it('adds the chosen panels after the sketch and before the previous panel', () => {
      const r = composePanelPrompt({ ...base, previous: PREVIOUS, sketch: 's.png', referencePanels: chosen, maxReferences: 8 })
      expect(r.references.map((x) => x.relPath)).toEqual(['s.png', 'a.png', 'b.png', PREVIOUS.imagePath])
      expect(r.references[1]).toEqual({ relPath: 'a.png', label: 'panel the user chose', subject: { kind: 'panel', id: 'p1' } })
      expect(r.prompt).toContain('[REFERENCE PANELS] Reference images 2 and 3 are panels the user chose: match their characters, art style, palette and setting. Never copy their composition.')
      expect(r.prompt.indexOf('[LAYOUT]')).toBeLessThan(r.prompt.indexOf('[REFERENCE PANELS]'))
      expect(r.prompt.indexOf('[REFERENCE PANELS]')).toBeLessThan(r.prompt.indexOf('[CONTINUITY]'))
    })

    it('words one image in the singular and three or more as a list', () => {
      const one = composePanelPrompt({ ...base, previous: null, referencePanels: chosen.slice(0, 1), maxReferences: 8 })
      expect(one.prompt).toContain('[REFERENCE PANELS] Reference image 1 is a panel the user chose: match its characters, art style, palette and setting. Never copy its composition.')
      const three = composePanelPrompt({ ...base, previous: null, sketch: 's.png', referencePanels: [...chosen, { panelId: 'p3', imagePath: 'c.png' }], maxReferences: 8 })
      expect(three.prompt).toContain('Reference images 2, 3 and 4 are panels the user chose')
    })

    it('over the cap the previous panel goes first, then chosen panels from the end', () => {
      const four = composePanelPrompt({ ...base, previous: PREVIOUS, sketch: 's.png', referencePanels: chosen, maxReferences: 3 })
      expect(four.references.map((x) => x.relPath)).toEqual(['s.png', 'a.png', 'b.png'])
      expect(four.prompt).toContain('(no reference image)')
      const two = composePanelPrompt({ ...base, previous: PREVIOUS, sketch: 's.png', referencePanels: chosen, maxReferences: 2 })
      expect(two.references.map((x) => x.relPath)).toEqual(['s.png', 'a.png'])
      expect(two.prompt).toContain('[REFERENCE PANELS] Reference image 2 is a panel the user chose')
    })

    it('says nothing when no chosen panel was sent', () => {
      expect(composePanelPrompt({ ...base, previous: null, maxReferences: 8 }).prompt).not.toContain('[REFERENCE PANELS]')
      const full = composePanelPrompt({ ...base, panel: panel({ characters: [cast(mina, 'var_m1')] }), previous: null, referencePanels: chosen, maxReferences: 1 })
      expect(full.references.map((x) => x.subject.kind)).toEqual(['character'])
      expect(full.prompt).not.toContain('[REFERENCE PANELS]')
    })
  })

  it("takes a position in the user's own words, and leaves an empty one out", () => {
    const own = composePanelPrompt({ stylePreset: 'S', panel: panel({ characters: [cast(mina, 'var_m1', '', '', 'far left, half in shadow')] }), roster, itemRoster, previous: null, maxReferences: 4 })
    expect(own.prompt).toContain('Position: far left, half in shadow.')
    const none = composePanelPrompt({ stylePreset: 'S', panel: panel({ characters: [cast(mina, 'var_m1', '', '', '  ')] }), roster, itemRoster, previous: null, maxReferences: 4 })
    expect(none.prompt).not.toContain('Position:')
  })

  it('matches the spec template line for line', () => {
    const { prompt } = composePanelPrompt({
      stylePreset: 'STYLE',
      panel: panel({
        description: 'Mina greets Jin.',
        continuityNotes: 'Same rain as before.',
        characters: [cast(mina, 'var_m1', 'waves', 'smiling', 'left'), cast(jin, 'var_j0', 'nods', 'calm', 'right')]
      }),
      roster,
      itemRoster,
      previous: PREVIOUS,
      maxReferences: 4
    })
    expect(prompt.split('\n')).toEqual([
      `[STYLE] STYLE. Vertical-scroll webtoon panel, 2:3 aspect ratio, medium shot. No text, no speech bubbles, no captions, no watermark. ${RENDER_NOTE}`,
      '[SETTING] Rooftop at dusk',
      '[ACTION] Mina greets Jin.',
      `[CHARACTERS] ${CAST_IDENTITY_NOTE}`,
      '- Mina (reference image 1): MINA_LOCK Look: Outfit: School uniform — navy blazer. Action: waves. Expression: smiling. Position: left.',
      '- Jin (reference image 2): JIN_LOCK Look: Base. Action: nods. Expression: calm. Position: right.',
      '[CONTINUITY] Continues directly from the previous panel (reference image 3). Keep setting layout, lighting, time of day and outfits consistent. Same rain as before.'
    ])
  })

  it('renders the shot type verbatim', () => {
    const line = (shot: Panel['shot']) =>
      composePanelPrompt({ stylePreset: 'S', panel: panel({ shot }), roster, itemRoster, previous: null, maxReferences: 4 }).prompt.split('\n')[0]
    expect(line('close-up')).toContain('aspect ratio, close-up shot. No text')
    expect(line('extreme-close-up')).toContain('aspect ratio, extreme-close-up shot. No text')
    expect(line('over-the-shoulder')).toContain('aspect ratio, over-the-shoulder shot. No text')
    expect(line('birds-eye')).toContain('aspect ratio, birds-eye shot. No text')
    expect(line('establishing')).toContain('aspect ratio, establishing shot. No text')
  })

  it('uses the panel aspect in the first line', () => {
    const { prompt } = composePanelPrompt({ stylePreset: 'S', panel: panel({ aspect: '16:9' }), roster, itemRoster, previous: null, maxReferences: 4 })
    expect(prompt.split('\n')[0]).toContain('16:9 aspect ratio')
  })

  describe('panel shape lines', () => {
    const TALL = 'Tall panel: keep the top fifth and bottom fifth plain background (sky, floor, darkness), so they can fade out.'
    const BORDERLESS = 'Art runs to the edges, no frame.'
    const styleLine = (o: Partial<Panel>) =>
      composePanelPrompt({ stylePreset: 'S', panel: panel(o), roster, itemRoster, previous: null, maxReferences: 4 }).prompt.split('\n')[0]

    it('draws a 1:3 panel at 9:16 and adds the tall sentence', () => {
      const line = styleLine({ aspect: '1:3' })
      expect(line).toContain('9:16 aspect ratio')
      expect(line).not.toContain('1:3')
      expect(line.endsWith(` ${TALL}`)).toBe(true)
    })

    it('adds the borderless sentence to a borderless panel', () => {
      const line = styleLine({ aspect: '2:3', frame: 'borderless' })
      expect(line.endsWith(` ${BORDERLESS}`)).toBe(true)
      expect(line).not.toContain('Tall panel')
    })

    it('leaves the line of a default panel unchanged', () => {
      expect(styleLine({})).toBe(
        `[STYLE] S. Vertical-scroll webtoon panel, 2:3 aspect ratio, medium shot. No text, no speech bubbles, no captions, no watermark. ${RENDER_NOTE}`
      )
    })

    it('gives a borderless tall panel only the tall sentence', () => {
      const line = styleLine({ aspect: '1:2', frame: 'borderless' })
      expect(line.endsWith(` ${TALL}`)).toBe(true)
      expect(line).not.toContain(BORDERLESS)
    })

    it('puts the rendering line before the shape sentence', () => {
      expect(styleLine({ aspect: '1:3' }).endsWith(`no watermark. ${RENDER_NOTE} ${TALL}`)).toBe(true)
      expect(styleLine({ frame: 'borderless' }).endsWith(`no watermark. ${RENDER_NOTE} ${BORDERLESS}`)).toBe(true)
    })
  })

  describe('look-only cast sheets and the rendering line', () => {
    const compose = (o: Partial<Panel>, maxReferences = 4) =>
      composePanelPrompt({ stylePreset: 'S', panel: panel(o), roster, itemRoster, previous: PREVIOUS, maxReferences }).prompt.split('\n')

    it('says a cast sheet shows only what the person looks like when one is sent', () => {
      expect(compose({ characters: [cast(mina, 'var_m0')] })).toContain(`[CHARACTERS] ${CAST_IDENTITY_NOTE}`)
    })

    it('leaves [CHARACTERS] bare when no cast sheet is sent', () => {
      expect(compose({ characters: [] })).toContain('[CHARACTERS]')
      expect(compose({ characters: [cast(mina, 'var_m0')] }, 0)).toContain('[CHARACTERS]')
      expect(compose({ characters: [cast(mina, 'var_m0')] }, 0).join('\n')).not.toContain(CAST_IDENTITY_NOTE)
    })

    it('keeps the rendering line out of sheets and edits', () => {
      const sheets = [baseReferencePrompt(mina, 'S'), variationPrompt(mina, mina.variations[1], 'S'), itemReferencePrompt(blaster, 'S'), editPanelPrompt('make it night', [])]
      for (const p of sheets) expect(p).not.toContain(RENDER_NOTE)
    })

    it('never names a drawing medium, so it fits every built-in style', () => {
      for (const word of ['ink', 'pencil', 'line', 'shading', 'airbrush', 'watercolor', 'paint']) expect(RENDER_NOTE.toLowerCase()).not.toContain(word)
    })
  })

  it('without a panel to continue from, has a continuity line only for the notes', () => {
    const input = { stylePreset: 'STYLE', roster, itemRoster, previous: null, maxReferences: 4 }
    const bare = composePanelPrompt({ ...input, panel: panel({ characters: [cast(mina, 'var_m0')] }) })
    expect(bare.prompt).not.toContain('[CONTINUITY]')
    const noted = composePanelPrompt({ ...input, panel: panel({ characters: [cast(mina, 'var_m0')], continuityNotes: ' Layout: the back door is at the left edge of the frame. ' }) })
    expect(noted.prompt.split('\n').at(-1)).toBe('[CONTINUITY] Layout: the back door is at the left edge of the frame.')
    expect(noted.references).toEqual([{ relPath: 'characters/chr_mina/base.png', label: 'Mina', subject: { kind: 'character', id: 'chr_mina' } }])
  })

  it('names an earlier panel of the same place as such, and asks only for its layout', () => {
    const { prompt, references } = composePanelPrompt({
      stylePreset: 'STYLE',
      panel: panel({ characters: [cast(mina, 'var_m0')], continuityNotes: 'Door still open.' }),
      roster,
      itemRoster,
      previous: { panelId: 'pnl_earlier', imagePath: 'panels/pnl_earlier/v.png', earlier: true },
      maxReferences: 4
    })
    expect(prompt.split('\n').at(-1)).toBe('[CONTINUITY] Same place as an earlier panel (reference image 2). Keep the layout of the place and its landmarks consistent with it. Door still open.')
    expect(references.at(-1)).toEqual({ relPath: 'panels/pnl_earlier/v.png', label: 'earlier panel in the same place', subject: { kind: 'previous' } })
  })

  it('drops previous panel first, then trailing cast, when over the cap', () => {
    const input = { stylePreset: 'STYLE', panel: panel({ characters: [cast(mina, 'var_m0'), cast(jin, 'var_j0')] }), roster, itemRoster, previous: PREVIOUS }

    const one = composePanelPrompt({ ...input, maxReferences: 1 })
    expect(one.references).toEqual([{ relPath: 'characters/chr_mina/base.png', label: 'Mina', subject: { kind: 'character', id: 'chr_mina' } }])
    expect(one.prompt).toContain('- Mina (reference image 1): MINA_LOCK')
    expect(one.prompt).toContain('- Jin (no reference image): JIN_LOCK')
    expect(one.prompt).toContain('[CONTINUITY] Continues directly from the previous panel (no reference image). Keep setting layout')

    const two = composePanelPrompt({ ...input, maxReferences: 2 })
    expect(two.references.map((r) => r.label)).toEqual(['Mina', 'Jin'])
    expect(two.prompt).toContain('previous panel (no reference image)')

    const three = composePanelPrompt({ ...input, maxReferences: 3 })
    expect(three.references.map((r) => r.label)).toEqual(['Mina', 'Jin', 'previous panel'])
    expect(three.prompt).toContain('previous panel (reference image 3)')

    const none = composePanelPrompt({ ...input, maxReferences: 0 })
    expect(none.references).toEqual([])
    expect(none.prompt).toContain('- Mina (no reference image)')
    expect(none.prompt).toContain('- Jin (no reference image)')
  })

  it('gives a cast member without a ready image the no-reference form even under the cap, and renumbers', () => {
    const jinPending = makeCharacter({
      id: 'chr_jin',
      name: 'Jin',
      appearanceLock: 'JIN_LOCK',
      variations: [makeVariation({ id: 'var_j0', characterId: 'chr_jin', status: 'pending' })]
    })
    const { prompt, references } = composePanelPrompt({
      stylePreset: 'STYLE',
      panel: panel({ characters: [cast(jinPending, 'var_j0'), cast(mina, 'var_m0')] }),
      roster: new Map([...roster, [jinPending.id, jinPending]]),
      itemRoster,
      previous: PREVIOUS,
      maxReferences: 4
    })
    expect(prompt).toContain('- Jin (no reference image): JIN_LOCK')
    expect(prompt).toContain('- Mina (reference image 1): MINA_LOCK')
    expect(prompt).toContain('previous panel (reference image 2)')
    expect(references.map((r) => r.label)).toEqual(['Mina', 'previous panel'])
  })

  it('leaves out the empty parts of a cast line instead of printing blanks', () => {
    const { prompt } = composePanelPrompt({ stylePreset: 'S', panel: panel({ characters: [cast(mina, 'var_m0')] }), roster, itemRoster, previous: null, maxReferences: 4 })
    expect(prompt).toContain('- Mina (reference image 1): MINA_LOCK Look: Base. Position: center.')
  })

  it('does not leave a trailing space on the continuity line when there are no notes', () => {
    const { prompt } = composePanelPrompt({ stylePreset: 'S', panel: panel(), roster, itemRoster, previous: PREVIOUS, maxReferences: 4 })
    expect(prompt.split('\n').at(-1)).toBe(
      '[CONTINUITY] Continues directly from the previous panel (reference image 1). Keep setting layout, lighting, time of day and outfits consistent.'
    )
  })

  it('never puts dialogue in the prompt', () => {
    const { prompt } = composePanelPrompt({
      stylePreset: 'STYLE',
      panel: panel({
        characters: [cast(mina, 'var_m0')],
        dialogue: [{ id: 'dlg_1', speakerId: 'chr_mina', kind: 'speech', text: 'SECRET LINE', placement: null, style: null, tail: null }]
      }),
      roster,
      itemRoster,
      previous: PREVIOUS,
      maxReferences: 4
    })
    expect(prompt).not.toContain('SECRET LINE')
  })

  it('keeps archived characters renderable', () => {
    const old = makeCharacter({
      id: 'chr_old',
      name: 'Old Man',
      archived: true,
      appearanceLock: 'OLD_LOCK',
      variations: [readyVariation('chr_old', 'var_o0', 'characters/chr_old/base.png')]
    })
    const { prompt, references } = composePanelPrompt({
      stylePreset: 'S',
      panel: panel({ characters: [cast(old, 'var_o0')] }),
      roster: new Map([[old.id, old]]),
      itemRoster,
      previous: null,
      maxReferences: 4
    })
    expect(prompt).toContain('- Old Man (reference image 1): OLD_LOCK')
    expect(references).toEqual([{ relPath: 'characters/chr_old/base.png', label: 'Old Man', subject: { kind: 'character', id: 'chr_old' } }])
  })

  it('throws a clear error for a character or variation that is gone', () => {
    const compose = (characters: PanelCharacter[]) =>
      composePanelPrompt({ stylePreset: 'S', panel: panel({ characters }), roster, itemRoster, previous: null, maxReferences: 4 })
    expect(() => compose([{ characterId: 'chr_missing', variationId: 'var_x', action: '', expression: '', position: 'center' }])).toThrow('Unknown character: chr_missing')
    expect(() => compose([cast(mina, 'var_j0')])).toThrow('Variation var_j0 does not belong to Mina')
  })
})

describe('composePanelPrompt with a camera', () => {
  const LOW = "The camera lies on the floor at Mina's feet, pointing up: her shoes huge at the bottom, her face small near the top"

  it('leads with a [CAMERA] line that carries the shot, and leaves the shot out of [STYLE]', () => {
    const { prompt } = composePanelPrompt({ stylePreset: 'STYLE', panel: { ...panel({ shot: 'worms-eye', characters: [cast(mina, 'var_m0')] }), camera: `  ${LOW}  ` }, roster, itemRoster, previous: PREVIOUS, maxReferences: 4 })
    const lines = prompt.split('\n')
    expect(lines[0]).toBe(`[CAMERA] worms-eye shot. ${LOW}. ${CAMERA_NOTE}`)
    expect(lines[1]).toBe(`[STYLE] STYLE. Vertical-scroll webtoon panel, 2:3 aspect ratio. No text, no speech bubbles, no captions, no watermark. ${RENDER_NOTE}`)
    expect(lines[2].startsWith('[SETTING]')).toBe(true)
  })

  it('keeps a camera that ends in a period as written', () => {
    const { prompt } = composePanelPrompt({ stylePreset: 'STYLE', panel: { ...panel({}), camera: 'Over her shoulder.' }, roster, itemRoster, previous: null, maxReferences: 4 })
    expect(prompt.split('\n')[0]).toBe(`[CAMERA] medium shot. Over her shoulder. ${CAMERA_NOTE}`)
  })

  it('has no [CAMERA] line for an empty or blank camera, and keeps the shot in [STYLE]', () => {
    for (const camera of [undefined, '', '   ']) {
      const { prompt } = composePanelPrompt({ stylePreset: 'STYLE', panel: { ...panel({}), camera }, roster, itemRoster, previous: null, maxReferences: 4 })
      expect(prompt.split('\n')[0]).toBe(`[STYLE] STYLE. Vertical-scroll webtoon panel, 2:3 aspect ratio, medium shot. No text, no speech bubbles, no captions, no watermark. ${RENDER_NOTE}`)
    }
  })
})

describe('composePanelPrompt for an overhead shot', () => {
  it('leaves out the previous panel, so [CONTINUITY] holds only the notes', () => {
    const { prompt, references } = composePanelPrompt({ stylePreset: 'STYLE', panel: panel({ shot: 'birds-eye', characters: [cast(mina, 'var_m0')], continuityNotes: 'Same rain.' }), roster, itemRoster, previous: PREVIOUS, maxReferences: 4 })
    expect(references.map((r) => r.subject.kind)).toEqual(['character'])
    expect(prompt.split('\n').at(-1)).toBe('[CONTINUITY] Same rain.')
  })

  it('keeps the previous panel for every other shot', () => {
    for (const shot of ['establishing', 'wide', 'medium', 'close-up', 'extreme-close-up', 'over-the-shoulder', 'worms-eye'] as const) {
      const { references } = composePanelPrompt({ stylePreset: 'STYLE', panel: panel({ shot }), roster, itemRoster, previous: PREVIOUS, maxReferences: 4 })
      expect(references.map((r) => r.subject.kind)).toEqual(['previous'])
    }
  })
})

describe('composePanelPrompt with items', () => {
  const base = { stylePreset: 'STYLE', roster, itemRoster, previous: PREVIOUS, maxReferences: 4 }

  it('adds an [ITEMS] block after the cast and an item reference before the previous panel', () => {
    const { prompt, references } = composePanelPrompt({ ...base, panel: panel({ characters: [cast(mina, 'var_m0')], items: [held()] }) })
    expect(references.map((r) => r.subject)).toEqual([{ kind: 'character', id: mina.id }, { kind: 'item', id: blaster.id }, { kind: 'previous' }])
    expect(references[1]).toEqual({ relPath: 'items/itm_blaster/fire.png', label: 'Kestrel blaster', subject: { kind: 'item', id: blaster.id } })
    expect(prompt).toContain(
      "[ITEMS] Draw each item exactly as its reference image shows it, and use it exactly as its reference shows. Gray hands in an item reference only show the grip: draw the holder's own hands, never gray hands."
    )
    expect(prompt).toContain('- Kestrel blaster (reference image 2): BLOCK Use: Firing — cyan beam. Held by: Mina. Action: aimed at the door.')
    const lines = prompt.split('\n')
    expect(lines.findIndex((l) => l.startsWith('[ITEMS]'))).toBe(lines.findIndex((l) => l.startsWith('- Mina')) + 1)
    expect(lines.at(-1)).toContain('[CONTINUITY] Continues directly from the previous panel (reference image 3).')
  })

  it('writes nobody and omits Action and the delta dash when they are empty', () => {
    const { prompt } = composePanelPrompt({
      ...base,
      previous: null,
      panel: panel({ items: [held({ usageId: resting.id, heldBy: null, action: '  ' })] })
    })
    expect(prompt.split('\n').at(-1)).toBe('- Kestrel blaster (reference image 1): BLOCK Use: At rest. Held by: nobody.')
  })

  it('uses the raw id for a holder that is not in the roster', () => {
    const { prompt } = composePanelPrompt({ ...base, previous: null, panel: panel({ items: [held({ heldBy: 'chr_gone' })] }) })
    expect(prompt).toContain('Held by: chr_gone. Action: aimed at the door.')
  })

  it('drops the previous panel before an item, and an item before the cast', () => {
    const input = { ...base, panel: panel({ characters: [cast(mina, 'var_m0'), cast(jin, 'var_j0'), cast(mina, 'var_m1')], items: [held()] }) }
    const four = composePanelPrompt(input)
    expect(four.references.map((r) => r.subject.kind)).toEqual(['character', 'character', 'character', 'item'])
    expect(four.prompt).toContain('- Kestrel blaster (reference image 4): BLOCK')
    expect(four.prompt).toContain('previous panel (no reference image)')

    const three = composePanelPrompt({ ...input, maxReferences: 3 })
    expect(three.references.map((r) => r.subject.kind)).toEqual(['character', 'character', 'character'])
    expect(three.prompt).toContain('- Kestrel blaster (no reference image): BLOCK Use: Firing — cyan beam.')
  })

  it('gives an item whose usage has no ready image the no-reference form and keeps its lock', () => {
    const pendingUse = makeItemUsage({ id: 'use_blaster_wip', itemId: 'itm_blaster', name: 'Overheated', kind: 'state', delta: 'glowing', status: 'pending' })
    const item = makeItem({ id: 'itm_blaster', name: 'Kestrel blaster', appearanceLock: 'BLOCK', usages: [resting, pendingUse] })
    const { prompt, references } = composePanelPrompt({
      ...base,
      itemRoster: new Map([[item.id, item]]),
      panel: panel({ items: [held({ usageId: pendingUse.id })] })
    })
    expect(prompt).toContain('- Kestrel blaster (no reference image): BLOCK Use: Overheated — glowing.')
    expect(references.map((r) => r.subject.kind)).toEqual(['previous'])
  })

  it('leaves a panel without items exactly as before', () => {
    const { prompt } = composePanelPrompt({ ...base, panel: panel({ characters: [cast(mina, 'var_m0')] }) })
    expect(prompt).not.toContain('[ITEMS]')
    expect(prompt.split('\n')).toEqual([
      `[STYLE] STYLE. Vertical-scroll webtoon panel, 2:3 aspect ratio, medium shot. No text, no speech bubbles, no captions, no watermark. ${RENDER_NOTE}`,
      '[SETTING] Rooftop at dusk',
      '[ACTION] Mina meets Jin.',
      `[CHARACTERS] ${CAST_IDENTITY_NOTE}`,
      '- Mina (reference image 1): MINA_LOCK Look: Base. Position: center.',
      '[CONTINUITY] Continues directly from the previous panel (reference image 2). Keep setting layout, lighting, time of day and outfits consistent.'
    ])
  })

  it('throws a clear error for an item or usage that is gone', () => {
    const compose = (entry: PanelItem) => composePanelPrompt({ ...base, panel: panel({ items: [entry] }) })
    expect(() => compose(held({ itemId: 'itm_missing' }))).toThrow('Unknown item: itm_missing')
    expect(() => compose(held({ usageId: 'use_other' }))).toThrow('Usage use_other does not belong to Kestrel blaster')
  })
})

describe('location prompts', () => {
  const location = makeLocation({ name: 'Back stockroom', layout: 'LAYOUT' })
  it('pins the base picture prompt', () =>
    expect(locationReferencePrompt(location, 'STYLE')).toBe(
      'Location reference picture. STYLE. The empty place, wide shot from its main camera angle at eye level, in even neutral light with no lamps or ceiling lights switched on, no people, no animals, no text. Back stockroom. Layout from this angle: LAYOUT'
    ))

  it('pins the state picture prompt', () =>
    expect(locationStatePrompt(location, makeLocationState({ kind: 'state', name: 'Night', delta: 'embers only' }), 'STYLE')).toBe(
      'Location reference picture. STYLE. The empty place, wide shot from its main camera angle at eye level, in even neutral light with no lamps or ceiling lights switched on, no people, no animals, no text. Back stockroom. Layout from this angle: LAYOUT State: Night — embers only. Keep the layout, landmarks, architecture and camera angle identical to the reference image except for the state.'
    ))
})

describe('composePanelPrompt with a location', () => {
  const ready = (o: Parameters<typeof makeLocationState>[0]) => makeLocationState({ status: 'ready', ...o })
  const stockroom = makeLocation({
    id: 'loc_stock',
    name: 'Back stockroom',
    layout: 'Back door at frame-left; shelves at frame-right.',
    states: [
      ready({ id: 'lst_base', locationId: 'loc_stock', imagePath: 'locations/loc_stock/base.png' }),
      makeLocationState({ id: 'lst_night', locationId: 'loc_stock', name: 'Night', kind: 'state', delta: 'embers only', status: 'failed' }),
      ready({ id: 'lst_fire', locationId: 'loc_stock', name: 'On fire', kind: 'state', delta: 'flames on the shelves', imagePath: 'locations/loc_stock/fire.png' })
    ]
  })
  const locations = new Map([[stockroom.id, stockroom]])
  const at = (stateId: string, camera = 'main'): Panel['location'] => ({ locationId: 'loc_stock', stateId, camera })
  const lineOf = (prompt: string): string => prompt.split('\n').find((l) => l.startsWith('[LOCATION]'))!
  const base = { stylePreset: 'STYLE', roster, itemRoster, locations, previous: PREVIOUS, maxReferences: 4 }

  it('writes a [LOCATION] line after [SETTING], and claims the picture right after the cast', () => {
    const { prompt, references } = composePanelPrompt({ ...base, panel: { ...panel({ characters: [cast(mina, 'var_m0')], items: [held()] }), location: at('lst_base') } })
    expect(references.map((r) => r.subject)).toEqual([{ kind: 'character', id: mina.id }, { kind: 'location', id: 'loc_stock' }, { kind: 'item', id: blaster.id }, { kind: 'previous' }])
    expect(references[1]).toMatchObject({ relPath: 'locations/loc_stock/base.png', label: 'Back stockroom (the empty place, main camera angle)' })
    const lines = prompt.split('\n')
    expect(lines[1].startsWith('[SETTING]')).toBe(true)
    expect(lines[2]).toBe(
      "[LOCATION] Back stockroom (reference image 2): Back door at frame-left; shelves at frame-right. Camera: its main angle, so every landmark stays on the side of the frame the layout gives. The reference shows the empty place from its main camera angle, only for its architecture and where its landmarks are, not its lighting: the light and the time of day come from the setting and the state. Draw it from this panel's camera and shot, with the cast in it."
    )
  })

  it('leaves out the picture for an overhead shot but still describes the place', () => {
    const { prompt, references } = composePanelPrompt({ ...base, panel: { ...panel({ shot: 'birds-eye', characters: [cast(mina, 'var_m0')] }), location: at('lst_base') } })
    expect(references.map((r) => r.subject.kind)).toEqual(['character'])
    expect(lineOf(prompt)).toBe('[LOCATION] Back stockroom (no reference image): Back door at frame-left; shelves at frame-right. Camera: its main angle, so every landmark stays on the side of the frame the layout gives.')
  })

  it('with a [CAMERA] line, the main angle names only the side the camera faces', () => {
    const { prompt } = composePanelPrompt({ ...base, panel: { ...panel({}), location: at('lst_base'), camera: 'Low, from the floor by the door' } })
    expect(lineOf(prompt)).toContain('Camera: facing the way of its main angle, so every landmark stays on the side of the frame the layout gives, at the height and angle the [CAMERA] line gives.')
  })

  it("uses a state's own picture, else the base picture with the state's words", () => {
    const own = composePanelPrompt({ ...base, previous: null, panel: { ...panel({}), location: at('lst_fire') } })
    expect(own.references.map((r) => r.relPath)).toEqual(['locations/loc_stock/fire.png'])
    expect(lineOf(own.prompt)).toContain('State: On fire — flames on the shelves.')
    const fallback = composePanelPrompt({ ...base, previous: null, panel: { ...panel({}), location: at('lst_night') } })
    expect(fallback.references.map((r) => r.relPath)).toEqual(['locations/loc_stock/base.png'])
    expect(lineOf(fallback.prompt)).toContain('State: Night — embers only.')
  })

  it('says reverse and free-text cameras in their own words', () => {
    const line = (camera: string) => lineOf(composePanelPrompt({ ...base, previous: null, panel: { ...panel({}), location: at('lst_base', camera) } }).prompt)
    expect(line('reverse')).toContain('Camera: reverse angle, facing the other way, so the landmarks the layout puts on frame-left are on frame-right and the other way round.')
    expect(line('low, from the floor.')).toContain('Camera: low, from the floor. The reference shows')
    expect(line('')).toContain('Camera: its main angle')
  })

  it('drops items before the location picture, and the location picture before the cast', () => {
    const input = { ...base, panel: { ...panel({ characters: [cast(mina, 'var_m0'), cast(jin, 'var_j0')], items: [held()] }), location: at('lst_base') } }
    expect(composePanelPrompt({ ...input, maxReferences: 3 }).references.map((r) => r.subject.kind)).toEqual(['character', 'character', 'location'])
    const two = composePanelPrompt({ ...input, maxReferences: 2 })
    expect(two.references.map((r) => r.subject.kind)).toEqual(['character', 'character'])
    // Without its picture the line keeps the layout and leaves out the sentence about the reference.
    expect(lineOf(two.prompt)).toBe(
      '[LOCATION] Back stockroom (no reference image): Back door at frame-left; shelves at frame-right. Camera: its main angle, so every landmark stays on the side of the frame the layout gives.'
    )
  })

  it('composes as if there were no location when no locations are given (an edit), and throws for one that is gone', () => {
    const plain = composePanelPrompt({ ...base, locations: undefined, panel: { ...panel({}), location: at('lst_base') } })
    expect(plain.prompt).not.toContain('[LOCATION]')
    expect(() => composePanelPrompt({ ...base, panel: { ...panel({}), location: { locationId: 'loc_gone', stateId: 'lst_x', camera: 'main' } } })).toThrow('Unknown location: loc_gone')
    expect(() => composePanelPrompt({ ...base, panel: { ...panel({}), location: at('lst_gone') } })).toThrow('State lst_gone does not belong to Back stockroom')
  })
})

describe('composePanelPrompt with packing', () => {
  const dohyun = makeCharacter({ id: 'chr_dohyun', name: 'Dohyun', appearanceLock: 'DOHYUN_LOCK', variations: [readyVariation('chr_dohyun', 'var_d0', 'characters/chr_dohyun/base.png')] })
  const yuna = makeCharacter({ id: 'chr_yuna', name: 'Yuna', appearanceLock: 'YUNA_LOCK', variations: [readyVariation('chr_yuna', 'var_y0', 'characters/chr_yuna/base.png')] })
  const everyone = new Map<string, Character>([...roster, [dohyun.id, dohyun], [yuna.id, yuna]])
  const four = [cast(mina, 'var_m0'), cast(jin, 'var_j0'), cast(dohyun, 'var_d0'), cast(yuna, 'var_y0')]
  /** Names the pack file after its members, so a test can see which sheets went in. */
  const packing = { path: (members: { name: string }[]) => `panels/pnl_1/pack-${members.map((m) => m.name).join('-')}.png` }
  const base = { stylePreset: 'STYLE', roster: everyone, itemRoster, previous: PREVIOUS, maxReferences: 4, packing }
  const NOTE = (n: number, k: number) =>
    `[CHARACTERS] Reference image ${n} holds ${k} character sheets, each labeled with the person's name, only to show what each person looks like: never copy its layout, background, poses or labels. ${CAST_IDENTITY_NOTE}`

  it('counts chosen panels when it packs the cast, so they keep their images', () => {
    const chosen = [
      { panelId: 'p1', imagePath: 'a.png' },
      { panelId: 'p2', imagePath: 'b.png' }
    ]
    const { references } = composePanelPrompt({ ...base, panel: panel({ characters: four }), previous: null, referencePanels: chosen, maxReferences: 4 })
    expect(references.map((r) => r.relPath)).toEqual(['characters/chr_mina/base.png', 'panels/pnl_1/pack-Jin-Dohyun-Yuna.png', 'a.png', 'b.png'])
  })

  it('changes nothing at or under the cap', () => {
    for (const characters of [four.slice(0, 3), four.slice(0, 2)]) {
      const input = { ...base, panel: panel({ characters }) }
      expect(composePanelPrompt(input)).toEqual(composePanelPrompt({ ...input, packing: undefined }))
    }
    const atCap = composePanelPrompt({ ...base, panel: panel({ characters: four }), previous: null })
    expect(atCap.references.map((r) => r.subject.kind)).toEqual(['character', 'character', 'character', 'character'])
    expect(atCap.prompt).toContain(`\n[CHARACTERS] ${CAST_IDENTITY_NOTE}\n`)
  })

  it('packs the last two sheets of four cast members and a previous panel, one line apiece', () => {
    const { prompt, references } = composePanelPrompt({ ...base, panel: panel({ description: 'They meet.', characters: four }) })
    expect(prompt.split('\n')).toEqual([
      `[STYLE] STYLE. Vertical-scroll webtoon panel, 2:3 aspect ratio, medium shot. No text, no speech bubbles, no captions, no watermark. ${RENDER_NOTE}`,
      '[SETTING] Rooftop at dusk',
      '[ACTION] They meet.',
      NOTE(3, 2),
      '- Mina (reference image 1): MINA_LOCK Look: Base. Position: center.',
      '- Jin (reference image 2): JIN_LOCK Look: Base. Position: center.',
      '- Dohyun (reference image 3, the sheet labeled Dohyun): DOHYUN_LOCK Look: Base. Position: center.',
      '- Yuna (reference image 3, the sheet labeled Yuna): YUNA_LOCK Look: Base. Position: center.',
      '[CONTINUITY] Continues directly from the previous panel (reference image 4). Keep setting layout, lighting, time of day and outfits consistent.'
    ])
    expect(references).toEqual([
      { relPath: 'characters/chr_mina/base.png', label: 'Mina', subject: { kind: 'character', id: 'chr_mina' } },
      { relPath: 'characters/chr_jin/base.png', label: 'Jin', subject: { kind: 'character', id: 'chr_jin' } },
      {
        relPath: 'panels/pnl_1/pack-Dohyun-Yuna.png',
        label: 'character sheets',
        subject: {
          kind: 'pack',
          members: [
            { subject: { kind: 'character', id: 'chr_dohyun' }, name: 'Dohyun', relPath: 'characters/chr_dohyun/base.png' },
            { subject: { kind: 'character', id: 'chr_yuna' }, name: 'Yuna', relPath: 'characters/chr_yuna/base.png' }
          ]
        }
      },
      { relPath: PREVIOUS.imagePath, label: 'previous panel', subject: { kind: 'previous' } }
    ])
  })

  it('packs as many as it takes, the whole cast at most, before dropping anything', () => {
    const withItem = { ...base, panel: panel({ characters: four.slice(0, 3), items: [held()] }) }
    const three = composePanelPrompt(withItem)
    expect(three.references.map((r) => r.relPath)).toEqual(['characters/chr_mina/base.png', 'panels/pnl_1/pack-Jin-Dohyun.png', 'items/itm_blaster/fire.png', PREVIOUS.imagePath])
    expect(three.prompt).toContain(NOTE(2, 2))
    expect(three.prompt).toContain('- Kestrel blaster (reference image 3): BLOCK')

    const all = composePanelPrompt({ ...base, panel: panel({ characters: four, items: [held()] }), sketch: 'panels/pnl_1/sketch-a.png' })
    expect(all.references.map((r) => r.relPath)).toEqual(['panels/pnl_1/pack-Mina-Jin-Dohyun-Yuna.png', 'items/itm_blaster/fire.png', 'panels/pnl_1/sketch-a.png', PREVIOUS.imagePath])
    expect(all.prompt).toContain(NOTE(1, 4))
    expect(all.prompt).toContain('- Mina (reference image 1, the sheet labeled Mina): ')
    expect(all.prompt).toContain('- Yuna (reference image 1, the sheet labeled Yuna): ')
    expect(all.prompt).toContain('[LAYOUT] Follow the rough composition of the sketch (reference image 3)')
    expect(all.prompt).toContain('previous panel (reference image 4)')
  })

  it('drops as before what still does not fit after a full pack', () => {
    const { references, prompt } = composePanelPrompt({ ...base, maxReferences: 2, panel: panel({ characters: four.slice(0, 2), items: [held()] }), sketch: 'panels/pnl_1/sketch-a.png' })
    expect(references.map((r) => r.relPath)).toEqual(['panels/pnl_1/pack-Mina-Jin.png', 'items/itm_blaster/fire.png'])
    expect(prompt).not.toContain('[LAYOUT]')
    expect(prompt).toContain('previous panel (no reference image)')

    const tiny = composePanelPrompt({ ...base, maxReferences: 1, previous: null, panel: panel({ characters: [...four, cast(mina, 'var_m1')] }) })
    expect(tiny.references.map((r) => r.relPath)).toEqual(['panels/pnl_1/pack-Mina-Jin-Dohyun-Yuna.png'])
    expect(tiny.prompt).toContain('- Mina (no reference image): MINA_LOCK Look: Outfit: School uniform')
  })

  it('packs more of the cast as the cap goes down, to the whole cast on one image at a cap of 1', () => {
    const sheet = (name: string) => `characters/chr_${name.toLowerCase()}/base.png`
    const packOf = (...names: string[]) => `panels/pnl_1/pack-${names.join('-')}.png`
    const ITEM = 'items/itm_blaster/fire.png'
    const sent = (characters: typeof four, items: ReturnType<typeof held>[], maxReferences: number) =>
      composePanelPrompt({ ...base, maxReferences, panel: panel({ characters, items }) }).references.map((r) => r.relPath)
    const threeAndItem = (cap: number) => sent(four.slice(0, 3), [held()], cap)
    const fourAndItem = (cap: number) => sent(four, [held()], cap)
    const fourOnly = (cap: number) => sent(four, [], cap)

    expect([4, 3, 2, 1].map(threeAndItem)).toEqual([
      [sheet('Mina'), packOf('Jin', 'Dohyun'), ITEM, PREVIOUS.imagePath],
      [packOf('Mina', 'Jin', 'Dohyun'), ITEM, PREVIOUS.imagePath],
      [packOf('Mina', 'Jin', 'Dohyun'), ITEM],
      [packOf('Mina', 'Jin', 'Dohyun')]
    ])
    expect([4, 3, 2, 1].map(fourAndItem)).toEqual([
      [sheet('Mina'), packOf('Jin', 'Dohyun', 'Yuna'), ITEM, PREVIOUS.imagePath],
      [packOf('Mina', 'Jin', 'Dohyun', 'Yuna'), ITEM, PREVIOUS.imagePath],
      [packOf('Mina', 'Jin', 'Dohyun', 'Yuna'), ITEM],
      [packOf('Mina', 'Jin', 'Dohyun', 'Yuna')]
    ])
    expect([4, 3, 2, 1].map(fourOnly)).toEqual([
      [sheet('Mina'), sheet('Jin'), packOf('Dohyun', 'Yuna'), PREVIOUS.imagePath],
      [sheet('Mina'), packOf('Jin', 'Dohyun', 'Yuna'), PREVIOUS.imagePath],
      [packOf('Mina', 'Jin', 'Dohyun', 'Yuna'), PREVIOUS.imagePath],
      [packOf('Mina', 'Jin', 'Dohyun', 'Yuna')]
    ])

    // At a cap of 1 the item and the previous panel are left out, and the prompt says so.
    const { prompt } = composePanelPrompt({ ...base, maxReferences: 1, panel: panel({ characters: four.slice(0, 3), items: [held()] }) })
    expect(prompt).toContain(NOTE(1, 3))
    expect(prompt).toContain('- Kestrel blaster (no reference image): BLOCK')
    expect(prompt).toContain('previous panel (no reference image)')
  })

  it('counts a location picture like any other reference when choosing what to pack, and claims it right after the cast', () => {
    const state = makeLocationState({ id: 'lst_base', locationId: 'loc_stock', status: 'ready', imagePath: 'locations/loc_stock/base.png' })
    const stockroom = makeLocation({ id: 'loc_stock', name: 'Back stockroom', layout: 'LAYOUT', states: [state] })
    const { references, prompt } = composePanelPrompt({
      ...base,
      locations: new Map([[stockroom.id, stockroom]]),
      panel: { ...panel({ characters: four.slice(0, 3) }), location: { locationId: stockroom.id, stateId: state.id, camera: 'main' } }
    })
    expect(references.map((r) => r.relPath)).toEqual(['characters/chr_mina/base.png', 'panels/pnl_1/pack-Jin-Dohyun.png', 'locations/loc_stock/base.png', PREVIOUS.imagePath])
    expect(prompt).toContain('[LOCATION] Back stockroom (reference image 3): LAYOUT')
    expect(prompt).toContain('previous panel (reference image 4)')
  })

  it('packs only ready sheets, and a member that is not ready keeps the no-reference form', () => {
    const pending = makeCharacter({ id: 'chr_wip', name: 'Wip', appearanceLock: 'WIP_LOCK', variations: [makeVariation({ id: 'var_w0', characterId: 'chr_wip', status: 'pending' })] })
    const { prompt, references } = composePanelPrompt({
      ...base,
      roster: new Map([...everyone, [pending.id, pending]]),
      panel: panel({ characters: [cast(mina, 'var_m0'), cast(jin, 'var_j0'), cast(pending, 'var_w0'), cast(dohyun, 'var_d0'), cast(yuna, 'var_y0')] })
    })
    expect(references.map((r) => r.relPath)).toEqual(['characters/chr_mina/base.png', 'characters/chr_jin/base.png', 'panels/pnl_1/pack-Dohyun-Yuna.png', PREVIOUS.imagePath])
    expect(prompt).toContain('- Wip (no reference image): WIP_LOCK')
    expect(prompt).toContain('- Dohyun (reference image 3, the sheet labeled Dohyun): ')
  })

  it('never packs one sheet, with a cap of 0, or without packing', () => {
    const one = { ...base, maxReferences: 1, panel: panel({ characters: [cast(mina, 'var_m0')] }) }
    expect(composePanelPrompt(one)).toEqual(composePanelPrompt({ ...one, packing: undefined }))
    const zero = composePanelPrompt({ ...base, maxReferences: 0, panel: panel({ characters: four }) })
    expect(zero.references).toEqual([])
    expect(zero.prompt).toContain('\n[CHARACTERS]\n- Mina (no reference image)')
    const off = composePanelPrompt({ ...base, packing: undefined, panel: panel({ characters: four }) })
    expect(off.references.map((r) => r.subject.kind)).toEqual(['character', 'character', 'character', 'character'])
    expect(off.prompt).toContain('previous panel (no reference image)')
  })
})

describe('editPanelPrompt', () => {
  it('pins the edit prompt', () =>
    expect(
      editPanelPrompt('make the sky red', [
        { name: 'Mina', appearanceLock: 'MINA_LOCK' },
        { name: 'Jin', appearanceLock: 'JIN_LOCK' }
      ])
    ).toBe(
      'Edit the first image: make the sky red. Keep everything else unchanged — composition, framing, lighting, art style — and keep these characters on-model: Mina: MINA_LOCK Jin: JIN_LOCK No text, no speech bubbles.'
    ))

  it('keeps items on-model in an edit', () =>
    expect(editPanelPrompt('x', [], [{ name: 'Kestrel blaster', appearanceLock: 'BLOCK' }])).toContain('keep these items on-model: Kestrel blaster: BLOCK No text'))

  it('puts the items after the characters and before No text', () =>
    expect(
      editPanelPrompt('make the sky red', [{ name: 'Mina', appearanceLock: 'MINA_LOCK' }], [
        { name: 'Kestrel blaster', appearanceLock: 'BLOCK' },
        { name: 'Comm ring', appearanceLock: 'RING' }
      ])
    ).toBe(
      'Edit the first image: make the sky red. Keep everything else unchanged — composition, framing, lighting, art style — and keep these characters on-model: Mina: MINA_LOCK and keep these items on-model: Kestrel blaster: BLOCK Comm ring: RING No text, no speech bubbles.'
    ))
})
