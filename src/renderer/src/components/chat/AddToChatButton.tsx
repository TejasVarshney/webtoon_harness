import { Plus } from 'lucide-react'
import { chatRefKey, clipRefLabel, MAX_CHAT_REFS, type ChatRef } from '@shared/chat-ref'
import { useAppStore } from '../../stores/app-store'
import { useChatStore } from '../../stores/chat-store'

const LABEL = 'Add to Chat'

export interface AddToChatButtonProps {
  chatRef: ChatRef
  /** Just the +, named by its tooltip (the panel toolbar, whose tools are icons). */
  iconOnly?: boolean
}

/** Why the button is off, or null when it can add its ref to the main chat box. */
function offReason(sessionOpen: boolean, driven: boolean, full: boolean): string | null {
  if (!sessionOpen) return 'Open a chat session first'
  if (driven) return 'This session is driven by Claude Code'
  if (full) return `Up to ${MAX_CHAT_REFS} tags per message`
  return null
}

/** Puts a chip for `chatRef` in the main chat box, so the next message is about that panel or look. */
export function AddToChatButton({ chatRef, iconOnly = false }: AddToChatButtonProps) {
  const sessionOpen = useAppStore((s) => s.sessionId !== null)
  // A session Claude Code drives has its chat box locked, so a chip there could never be sent.
  const driven = useAppStore((s) => s.sessions.find((x) => x.id === s.sessionId)?.driver === 'claude-code')
  const key = chatRefKey(chatRef)
  const full = useChatStore((s) => s.draftRefs.length >= MAX_CHAT_REFS && !s.draftRefs.some((r) => chatRefKey(r) === key))
  const reason = offReason(sessionOpen, driven, full)
  const add = (): void => useChatStore.getState().addDraftRef({ ...chatRef, label: clipRefLabel(chatRef.label) })

  if (iconOnly) {
    return (
      <button type="button" className="icon-button" data-testid="add-to-chat" aria-label={LABEL} title={reason ?? LABEL} disabled={reason !== null} onClick={add}>
        <Plus size={15} aria-hidden="true" />
      </button>
    )
  }
  return (
    <button type="button" className="add-to-chat" data-testid="add-to-chat" title={reason ?? undefined} disabled={reason !== null} onClick={add}>
      <Plus size={14} aria-hidden="true" />
      {LABEL}
    </button>
  )
}
