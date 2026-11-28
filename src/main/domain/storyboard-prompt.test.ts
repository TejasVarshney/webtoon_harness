import { describe, expect, it } from 'vitest'
import type { Character, Item } from '@shared/types'
import { makeCharacter, makeItem, makeItemUsage, makeLocation, makeLocationState, makePanel, makeVariation } from '../test/factories'
import { CAMERA_CUES, STORYBOARD_LEAD, STORYBOARD_PUSH, cameraCues, storyboardPrompt } from './prompts'

const mina = makeCharacter({
  id: 'chr_mina',
  name: 'Mina',
  appearance: { age: 'late teens', gender: 'girl', build: 'slight', height: 'short' } as Character['appearance'],
  variations: [makeVariation({ id: 'var_m1', name: 'Base' })]
})
const jin = makeCharacter({ id: 'chr_jin', name: 'Jin', variations: [makeVariation({ id: 'var_j1', name: 'Base' })] })
const roster = new Map([mina, jin].map((c) => [c.id, c]))
const letter: Item = makeItem({ id: 'itm_letter', name: 'Blue letter', usages: [makeItemUsage({ id: 'use_l1', name: 'Base', kind: 'base' })] })
const items = new Map([[letter.id, letter]])

describe('storyboardPrompt', () => {
  it('pins the thumbnail prompt: lead, shape, camera, place, scene, people and objects', () => {
    const state = makeLocationState({ id: 'lst_base', kind: 'base' })
    const room = makeLocation({ id: 'loc_room', name: 'Sorting room', layout: 'Long tables on the left, a high window on the right.', states: [state] })
    const panel = makePanel({
      description: 'Low angle, three-quarter view: Mina stands over Jin, who sits on the floor.',
      shot: 'wide',
      aspect: '2:3',
      location: { locationId: 'loc_room', stateId: 'lst_base', camera: 'main' },
      characters: [
        { characterId: 'chr_mina', variationId: 'var_m1', action: 'leans down, one hand on her knee', expression: 'brows knitted', position: 'left' },
        { characterId: 'chr_jin', variationId: 'var_j1', action: 'holds the letter up to her', expression: '', position: 'right' }
      ],
      items: [{ itemId: 'itm_letter', usageId: 'use_l1', heldBy: 'chr_jin', action: 'held up, flap open' }]
    })
    expect(storyboardPrompt(panel, roster, items, new Map([[room.id, room]]))).toBe(
      [
        STORYBOARD_LEAD,
        '2:3 aspect ratio, wide shot.',
        `Camera: ${CAMERA_CUES.low} ${STORYBOARD_PUSH}`,
        'Place: Long tables on the left, a high window on the right.',
        'Scene: Low angle, three-quarter view: Mina stands over Jin, who sits on the floor.',
        'People:',
        '- Mina (late teens, girl, slight, short): leans down, one hand on her knee. Face: brows knitted. Position: left.',
        '- Jin: holds the letter up to her. Position: right.',
        'Objects:',
        '- Blue letter, held by Jin: held up, flap open.'
      ].join('\n')
    )
  })

  it('leads with a sketch that fixes only the camera, composition and poses', () => {
    expect(STORYBOARD_LEAD).toBe(
      'Rough storyboard thumbnail for one comic panel: a loose grey pencil sketch on white paper that fixes only the camera, the composition and the poses. Simple gesture figures, a few lines for the place, no shading, no colour, no text, no labels, no panel border.'
    )
  })

  it('leaves out the camera, place, people and objects lines when there is nothing to say, and appends a note', () => {
    const panel = makePanel({ description: 'The empty street after rain.', shot: 'establishing', aspect: '16:9', characters: [], items: [] })
    expect(storyboardPrompt(panel, roster, items, new Map(), 'make the street curve away')).toBe(
      [STORYBOARD_LEAD, '16:9 aspect ratio, establishing shot.', 'Scene: The empty street after rain.', 'Also: make the street curve away.'].join('\n')
    )
  })

  it('says a reverse camera swaps the sides of the layout, and reads custom camera words for cues', () => {
    const state = makeLocationState({ id: 'lst_base', kind: 'base' })
    const room = makeLocation({ id: 'loc_room', layout: 'Door on the left.', states: [state] })
    const reverse = makePanel({ description: 'Jin at the door.', location: { locationId: 'loc_room', stateId: 'lst_base', camera: 'reverse' } })
    expect(storyboardPrompt(reverse, roster, items, new Map([[room.id, room]]))).toContain(
      'Place: Door on the left. Seen the other way: what the layout puts on the left is on the right, and the other way round.'
    )
    const custom = makePanel({ description: 'Jin at the door.', location: { locationId: 'loc_room', stateId: 'lst_base', camera: 'top-down over the sorting table' } })
    expect(storyboardPrompt(custom, roster, items, new Map([[room.id, room]]))).toContain(`Camera: ${CAMERA_CUES.top} ${STORYBOARD_PUSH}`)
  })

  it('throws for a cast member who is not in the roster', () => {
    const panel = makePanel({ characters: [{ characterId: 'chr_gone', variationId: 'var_x', action: '', expression: '', position: 'center' }] })
    expect(() => storyboardPrompt(panel, roster, items, new Map())).toThrow('Unknown character: chr_gone')
  })
})

describe('cameraCues', () => {
  it.each([
    ['Low angle from the floor: Jin towers.', ['low']],
    ["Worm's-eye view, Mina on the stairs.", ['low']],
    ['High-angle shot looking down on Mina at her desk.', ['high']],
    ["Bird's-eye view of the square.", ['high']],
    ['Top-down view of the table and the letters.', ['top']],
    ['Straight down from the ceiling at the bed.', ['top']],
    ['Low-angle dutch shot of the hallway.', ['low', 'tilt']],
    ["Over Jin's shoulder: Mina at the counter.", ['shoulder']],
    ['Over the shoulder, eye level.', ['eye', 'shoulder']],
    ['From behind, Mina faces the sea.', ['behind']],
    ['Profile, close: Jin in the rain.', ['profile']]
  ])('%s', (description, kinds) => expect(cameraCues(description, '')).toEqual(kinds.map((k) => CAMERA_CUES[k as keyof typeof CAMERA_CUES])))

  it('reads only the opening sentence, so an action that looks up later is no camera', () =>
    expect(cameraCues('Medium shot of Mina at the window. She looks up at the high shelf from below.', '')).toEqual([]))

  it('reads the shot', () => {
    expect(cameraCues('Mina waits.', '', 'worms-eye')).toEqual([CAMERA_CUES.low])
    expect(cameraCues('Mina waits.', '', 'birds-eye')).toEqual([CAMERA_CUES.high])
    expect(cameraCues('Mina waits.', '', 'over-the-shoulder')).toEqual([CAMERA_CUES.shoulder])
    expect(cameraCues('Mina waits.', '', 'medium')).toEqual([])
  })

  it('reads the location camera words, but not main or reverse', () => {
    expect(cameraCues('Mina waits.', 'low angle from the doorway')).toEqual([CAMERA_CUES.low])
    expect(cameraCues('Mina waits.', 'main')).toEqual([])
  })
})
