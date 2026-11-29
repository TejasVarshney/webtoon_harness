import { create } from 'zustand'
import { chatRefKey, MAX_CHAT_REFS, type ChatRef } from '@shared/chat-ref'
import type { AgentEvent, ChatMessage, LoopOutcome } from '@shared/types'

/** Outcomes the loop reports without an error message; without a notice the thread would just go quiet. */
const SILENT_OUTCOME_NOTICES: Partial<Record<LoopOutcome, string>> = {
  max_tokens:
    'The model ran out of room before it could answer (its output or context limit). Start a new session, ask for less at once, or use a model with a larger context.',
  max_steps: 'Stopped at the step limit for one request. Send another message to let the agent continue.'
}

/** A local, non-persisted message shown in the thread (a failed run or a rejected send). */
interface ChatNotice {
  id: string
  text: string
}

export interface ChatData {
  /** Thread key (a session id, or `panel:<panelId>`) to its messages. */
  messages: Record<string, ChatMessage[]>
  /** Thread key to the assistant text streamed so far in the current step. */
  streaming: Record<string, string>
  notices: Record<string, ChatNotice[]>
  /** The main composer's text. Shared so other panes ("Draft with AI") can prefill it; it survives a session switch. */
  draft: string
  /** What Add to Chat put in the main composer, in the order added. Shared across sessions, like `draft`. */
  draftRefs: ChatRef[]
}

export interface ChatActions {
  /** Replaces a thread with whatever `loader` returns (the persisted transcript). */
  load(threadKey: string, loader: () => Promise<ChatMessage[]>): Promise<void>
  applyAgentEvent(threadKey: string, e: AgentEvent): void
  /** Appends a message unless one with the same id is already there. */
  addMessage(threadKey: string, message: ChatMessage): void
  removeMessage(threadKey: string, id: string): void
  addNotice(threadKey: string, text: string): void
  clearNotices(threadKey: string): void
  setDraft(text: string): void
  /** Adds a chip, unless the same thing is already there or `MAX_CHAT_REFS` are. */
  addDraftRef(ref: ChatRef): void
  /** Removes the chip with this `chatRefKey`. */
  removeDraftRef(key: string): void
  clearDraftRefs(): void
}

let noticeCounter = 0

export const useChatStore = create<ChatData & ChatActions>()((set, get) => ({
  messages: {},
  streaming: {},
  notices: {},
  draft: '',
  draftRefs: [],

  async load(threadKey, loader) {
    const loaded = await loader()
    set((s) => ({
      messages: { ...s.messages, [threadKey]: loaded },
      streaming: { ...s.streaming, [threadKey]: '' },
      notices: { ...s.notices, [threadKey]: [] }
    }))
  },

  applyAgentEvent(threadKey, e) {
    switch (e.kind) {
      case 'text-delta':
        set((s) => ({ streaming: { ...s.streaming, [threadKey]: (s.streaming[threadKey] ?? '') + e.text } }))
        break
      case 'message':
        get().addMessage(threadKey, e.message)
        set((s) => ({ streaming: { ...s.streaming, [threadKey]: '' } }))
        break
      case 'run-finished': {
        set((s) => ({ streaming: { ...s.streaming, [threadKey]: '' } }))
        const notice = e.error ?? SILENT_OUTCOME_NOTICES[e.outcome]
        if (notice) get().addNotice(threadKey, notice)
        break
      }
      default:
        break
    }
  },

  addMessage(threadKey, message) {
    set((s) => {
      const existing = s.messages[threadKey] ?? []
      if (existing.some((m) => m.id === message.id)) return s
      return { messages: { ...s.messages, [threadKey]: [...existing, message] } }
    })
  },

  removeMessage(threadKey, id) {
    set((s) => ({ messages: { ...s.messages, [threadKey]: (s.messages[threadKey] ?? []).filter((m) => m.id !== id) } }))
  },

  addNotice(threadKey, text) {
    set((s) => ({ notices: { ...s.notices, [threadKey]: [...(s.notices[threadKey] ?? []), { id: `notice_${++noticeCounter}`, text }] } }))
  },

  clearNotices(threadKey) {
    set((s) => ({ notices: { ...s.notices, [threadKey]: [] } }))
  },

  setDraft(text) {
    set({ draft: text })
  },

  addDraftRef(ref) {
    set((s) => (s.draftRefs.length >= MAX_CHAT_REFS || s.draftRefs.some((r) => chatRefKey(r) === chatRefKey(ref)) ? s : { draftRefs: [...s.draftRefs, ref] }))
  },

  removeDraftRef(key) {
    set((s) => ({ draftRefs: s.draftRefs.filter((r) => chatRefKey(r) !== key) }))
  },

  clearDraftRefs() {
    set({ draftRefs: [] })
  }
}))
