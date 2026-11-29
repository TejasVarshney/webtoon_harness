import { describe, expect, it } from 'vitest'
import { chatRefKey, clipRefLabel, type ChatRef } from './chat-ref'

describe('chat refs', () => {
  it('keys a ref by kind, id and look', () => {
    const look: ChatRef = { kind: 'character', id: 'chr_aaaaaaaaaa', lookId: 'var_aaaaaaaaaa', label: 'Mira · school uniform' }
    expect(chatRefKey(look)).not.toBe(chatRefKey({ ...look, lookId: 'var_bbbbbbbbbb' }))
    expect(chatRefKey({ kind: 'panel', id: 'pnl_aaaaaaaaaa', lookId: null, label: 'Panel 1' })).toBe('panel|pnl_aaaaaaaaaa|')
  })

  it('clips a long label to 200 characters', () => {
    const clipped = clipRefLabel('x'.repeat(250))
    expect(clipped).toHaveLength(200)
    expect(clipped.endsWith('…')).toBe(true)
    expect(clipRefLabel('Rooftop · night')).toBe('Rooftop · night')
  })
})
