import { beforeEach, describe, expect, it } from 'vitest'
import { chatRefKey, type ChatRef } from '@shared/chat-ref'
import { useChatStore } from './chat-store'

const look: ChatRef = { kind: 'character', id: 'chr_aaaaaaaaaa', lookId: 'var_aaaaaaaaaa', label: 'Mira · School uniform' }

beforeEach(() => useChatStore.setState({ draftRefs: [] }))

describe('draft refs', () => {
  it('adds a ref once and removes it by key', () => {
    const { addDraftRef, removeDraftRef } = useChatStore.getState()
    addDraftRef(look)
    addDraftRef({ ...look, label: 'renamed' })
    expect(useChatStore.getState().draftRefs).toEqual([look])
    const other = { ...look, lookId: 'var_bbbbbbbbbb', label: 'Mira · Pajamas' }
    addDraftRef(other)
    expect(useChatStore.getState().draftRefs).toEqual([look, other])
    removeDraftRef(chatRefKey(look))
    expect(useChatStore.getState().draftRefs).toEqual([other])
  })

  it('holds at most 20 refs', () => {
    for (let i = 0; i < 21; i++) useChatStore.getState().addDraftRef({ kind: 'panel', id: `pnl_${i}`, lookId: null, label: `Panel ${i + 1}` })
    expect(useChatStore.getState().draftRefs).toHaveLength(20)
  })

  it('clears every ref', () => {
    useChatStore.getState().addDraftRef(look)
    useChatStore.getState().clearDraftRefs()
    expect(useChatStore.getState().draftRefs).toEqual([])
  })
})
