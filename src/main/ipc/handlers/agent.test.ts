import { afterEach, describe, expect, it } from 'vitest'
import { testServices, type TestServices } from '../../test/test-services'
import { agentHandlers } from './agent'

let s: TestServices | undefined
afterEach(async () => {
  await s?.cleanup()
  s = undefined
})

describe('agent:send', () => {
  it('refuses a malformed ref', async () => {
    s = await testServices()
    const ctx = await s.projects.create({ title: 'Moon Diary' })
    const ses = await s.sessions.create(ctx)
    const send = agentHandlers(s)['agent:send']!
    const req = { projectId: ctx.id, sessionId: ses.id, text: 'hi', imagePaths: [], activeEpisodeId: null }
    await expect(send({ ...req, refs: [{ kind: 'episode', id: 'epi_aaaaaaaaaa', lookId: null, label: 'Ep' }] } as never)).rejects.toThrow(/^Invalid input/)
    await expect(send({ ...req, refs: Array.from({ length: 21 }, (_, i) => ({ kind: 'panel', id: `pnl_${i}`, lookId: null, label: `Panel ${i}` })) } as never)).rejects.toThrow(
      /^Invalid input/
    )
  })
})
