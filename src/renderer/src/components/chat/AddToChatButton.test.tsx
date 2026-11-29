import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it } from 'vitest'
import type { ChatRef } from '@shared/chat-ref'
import type { SessionSummary } from '@shared/types'
import { initialAppState, useAppStore } from '../../stores/app-store'
import { useChatStore } from '../../stores/chat-store'
import { AddToChatButton } from './AddToChatButton'

const S = 'ses_0000000001'
const NOW = '2026-10-21T10:00:00.000Z'
const ref: ChatRef = { kind: 'character', id: 'chr_aaaaaaaaaa', lookId: 'var_aaaaaaaaaa', label: 'Mira · School uniform' }

function session(driver: SessionSummary['driver']): SessionSummary {
  return { id: S, title: 'Chat', createdAt: NOW, updatedAt: NOW, messageCount: 0, driver, claudeSessionId: null, bookmarked: false }
}

beforeEach(() => {
  useAppStore.setState({ ...initialAppState, projectId: 'prj_aaaaaaaaaa', sessions: [session(null)], sessionId: S })
  useChatStore.setState({ draftRefs: [] })
})

describe('AddToChatButton', () => {
  it('adds its ref to the chat box', async () => {
    render(<AddToChatButton chatRef={ref} />)
    const button = screen.getByTestId('add-to-chat')
    expect(button).toHaveTextContent('Add to Chat')
    await userEvent.click(button)
    expect(useChatStore.getState().draftRefs).toEqual([ref])
  })

  it('is off with no session open, in a session Claude Code drives, and at 20 tags', () => {
    useAppStore.setState({ sessionId: null })
    const { rerender } = render(<AddToChatButton chatRef={ref} />)
    expect(screen.getByTestId('add-to-chat')).toBeDisabled()
    expect(screen.getByTestId('add-to-chat')).toHaveAttribute('title', 'Open a chat session first')

    useAppStore.setState({ sessions: [session('claude-code')], sessionId: S })
    rerender(<AddToChatButton chatRef={ref} />)
    expect(screen.getByTestId('add-to-chat')).toBeDisabled()
    expect(screen.getByTestId('add-to-chat')).toHaveAttribute('title', 'This session is driven by Claude Code')

    useAppStore.setState({ sessions: [session(null)] })
    useChatStore.setState({ draftRefs: Array.from({ length: 20 }, (_, i) => ({ kind: 'panel' as const, id: `pnl_${i}`, lookId: null, label: `Panel ${i + 1}` })) })
    rerender(<AddToChatButton chatRef={ref} />)
    expect(screen.getByTestId('add-to-chat')).toBeDisabled()
    expect(screen.getByTestId('add-to-chat')).toHaveAttribute('title', 'Up to 20 tags per message')
  })

  it('icon form is labelled Add to Chat', () => {
    render(<AddToChatButton chatRef={ref} iconOnly />)
    const button = screen.getByRole('button', { name: 'Add to Chat' })
    expect(button).toHaveAttribute('title', 'Add to Chat')
    expect(button.textContent).toBe('')
  })

  it('clips a long name', async () => {
    render(<AddToChatButton chatRef={{ ...ref, label: 'x'.repeat(250) }} />)
    await userEvent.click(screen.getByTestId('add-to-chat'))
    const [stored] = useChatStore.getState().draftRefs
    expect(stored!.label).toHaveLength(200)
    expect(stored!.label.endsWith('…')).toBe(true)
  })
})
