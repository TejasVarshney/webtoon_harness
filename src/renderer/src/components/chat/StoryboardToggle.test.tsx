import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it } from 'vitest'
import type { ProjectMeta } from '@shared/types'
import { initialAppState, useAppStore } from '../../stores/app-store'
import { installFakeApi } from '../../test/fake-api'
import { StoryboardToggle } from './StoryboardToggle'

const P = 'prj_aaaaaaaaaa'
const NOW = '2026-11-29T10:00:00.000Z'

function meta(o: Partial<ProjectMeta> = {}): ProjectMeta {
  return { id: P, title: 'Moon Diary', logline: '', stylePreset: 'Clean', defaultAspect: '2:3', autopilotPanels: 4, consistencyRetries: 1, storyboard: false, createdAt: NOW, updatedAt: NOW, ...o }
}

beforeEach(() => {
  useAppStore.setState({ ...initialAppState, projects: [meta()], projectId: P })
})

describe('Storyboard toggle', () => {
  it('shows whether panels are storyboarded first, and turns it on for the open project', async () => {
    const { calls } = installFakeApi({ 'projects:update': (req) => meta({ storyboard: (req as { patch: { storyboard: boolean } }).patch.storyboard }) })
    render(<StoryboardToggle />)
    const button = screen.getByRole('button', { name: 'Storyboard' })
    expect(button).toHaveAttribute('aria-pressed', 'false')
    expect(button).toHaveAttribute('title', 'On: each panel is first drawn as a rough pencil storyboard, kept as its sketch, and the picture is drawn from it. A sketch of your own is never replaced.')
    await userEvent.click(button)
    expect(calls.find((c) => c.channel === 'projects:update')?.req).toEqual({ projectId: P, patch: { storyboard: true } })
    await waitFor(() => expect(screen.getByRole('button', { name: 'Storyboard' })).toHaveAttribute('aria-pressed', 'true'))
    expect(useAppStore.getState().projects[0].storyboard).toBe(true)
  })

  it('shows nothing without an open project', () => {
    useAppStore.setState({ ...initialAppState })
    const { container } = render(<StoryboardToggle />)
    expect(container).toBeEmptyDOMElement()
  })
})
