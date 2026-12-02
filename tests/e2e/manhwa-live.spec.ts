/**
 * Opt-in live run of the agent making a multi-episode manhwa, kept for a person to judge and for builds to be compared.
 * Skipped unless WEBTOON_LIVE_MANHWA=1. Claude Code is the agent (installed and signed in on this machine) and the web
 * bridge (OpenAI-compatible on :7870) draws the images, so it spends both accounts: the Claude Code limit is shared with
 * every other Claude session on the account, and the bridge's image site has its own daily limit.
 *
 * The story is a JSON file (WEBTOON_LIVE_MANHWA_STORY, default tests/e2e/fixtures/manhwa-return-to-sender.json): a
 * `setup` message (bible, new characters and locations, no panels) and one message per episode. Steps:
 * - WEBTOON_LIVE_MANHWA_SEED: a `prj_*` folder to start from (copied; its sessions and agent docs are dropped, so the
 *   build's own docs are installed).
 * - WEBTOON_LIVE_MANHWA_SETUP=1 sends the setup message first; with WEBTOON_LIVE_MANHWA_SAVE_SEED=<folder> the project is
 *   then copied there, so every build can draw the episodes from the same pictures.
 * - WEBTOON_LIVE_MANHWA_EPISODES: how many episodes to send (default all; 0 for setup only).
 * - WEBTOON_LIVE_MANHWA_MESSAGE_MINUTES: how long one message may run (default 60); a long episode needs more.
 * - WEBTOON_LIVE_MANHWA_FROM_EPISODE=<n> starts at episode n, for a run that stopped (the image site's limit): point the
 *   seed at the kept project (it holds the episodes drawn so far), and episode n's message is sent as a resume.
 *   WEBTOON_LIVE_MANHWA_RESUME=1 sends the first episode's message as a resume too, for a run that stopped inside it;
 *   =0 sends episode n's message as written, to draw the next part of a finished run.
 * - BRIDGE_IMAGE_MODEL picks the bridge's image model (e.g. gemini-image); WEBTOON_LIVE_MANHWA_VISION=<model> turns the
 *   consistency check on with that bridge model (e.g. gemini); without it nothing is checked.
 * - WEBTOON_LIVE_MANHWA_REVIEW=<model> assigns that bridge model (e.g. gemini) to the panel review role, for `review_panel`
 *   and a seed whose project.json has `autoReview: true`; WEBTOON_CLAUDE_REVIEWER=1 gives the agent its reviewer subagent.
 *
 *   npm run build; $env:WEBTOON_LIVE_MANHWA=1; $env:WEBTOON_LIVE_MANHWA_LABEL='2026-11-29-manhwa'; npx playwright test tests/e2e/manhwa-live.spec.ts
 *
 * It writes live-runs/<label>/: every panel's image as e<episode>-<nn>-<id>.png, panels.json, the chat session and a
 * summary with each panel's shot, acting and dialogue. It fails when the agent drew nothing or ran out of its usage.
 */
import { execFileSync } from 'node:child_process'
import { copyFile, cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { basename, extname, join, resolve } from 'node:path'
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { createProjectAndSession, launchApp, openFirstProject, openSessions, openSettings, openTab, readProjectJson } from './helpers'

test.skip(process.env.WEBTOON_LIVE_MANHWA !== '1', 'set WEBTOON_LIVE_MANHWA=1 with the web bridge running and Claude Code signed in (uses both accounts)')

const BRIDGE_URL = (process.env.BRIDGE_URL ?? 'http://127.0.0.1:7870/v1').replace(/\/$/, '')
/** One message: an episode drawn one image at a time through the bridge (about 3 minutes a panel), with the agent's own
 * redraws. WEBTOON_LIVE_MANHWA_MESSAGE_MINUTES raises it for a long episode. */
const MESSAGE_TIMEOUT = Number(process.env.WEBTOON_LIVE_MANHWA_MESSAGE_MINUTES ?? 60) * 60_000

/** How Claude Code answers once the account's usage limit is reached: a reply, not an error, so the run "ends". */
const OUT_OF_USAGE = /hit your .*limit/i

interface Story {
  title: string
  setup: string
  episodes: { title: string; message: string }[]
}

/** Fails fast, with a clear message, when the bridge cannot take a request. */
async function assertBridgeUsable(): Promise<void> {
  // Ask about the provider the run draws with: the bridge's default may be one nobody is signed in to.
  const provider = process.env.BRIDGE_IMAGE_MODEL?.split('-')[0]
  const healthUrl = `${BRIDGE_URL.replace(/\/v1$/, '')}/health${provider ? `?provider=${provider}` : ''}`
  let health: { status?: string; error?: string; extension?: { connected?: boolean } }
  try {
    health = (await (await fetch(healthUrl, { signal: AbortSignal.timeout(10_000) })).json()) as typeof health
  } catch (error) {
    throw new Error(`The web bridge does not answer at ${healthUrl} (${error instanceof Error ? error.message : String(error)}). Start it or set BRIDGE_URL.`)
  }
  const usable = health.status === 'ready' || (health.status === 'waiting_for_tab' && health.extension?.connected === true)
  if (!usable) throw new Error(`The web bridge is not usable: status ${String(health.status)}${health.error ? ` (${health.error})` : ''}, extension connected: ${String(health.extension?.connected)}.`)
}

/** A port nothing listens on right now: bind port 0, read it, release it. */
function freePort(): Promise<number> {
  return new Promise((done, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as { port: number }
      server.close(() => done(port))
    })
  })
}

/** Sends one message in the main chat and waits until its run has ended; resolves to how long that took, in ms. */
async function runMessage(page: Page, text: string): Promise<number> {
  const chat = page.getByTestId('pane-chat').locator('.main-chat')
  await chat.getByTestId('composer-input').fill(text)
  const started = Date.now()
  await chat.getByTestId('composer-send').click()
  await expect(chat.getByTestId('composer-stop')).toBeVisible({ timeout: 60_000 })
  await expect(chat.getByTestId('composer-send')).toBeVisible({ timeout: MESSAGE_TIMEOUT })
  return Date.now() - started
}

/** Switches the Claude Code plugin on as the agent, as claude-code-live.spec.ts does. */
async function useClaudeCode(app: ElectronApplication, page: Page): Promise<void> {
  const port = await freePort()
  await openSettings(app, page)
  const dialog = page.getByRole('dialog', { name: 'Settings' })
  await dialog.getByRole('tab', { name: 'Plugins' }).click()
  await dialog.getByRole('switch', { name: 'Claude Code', exact: true }).click()
  await dialog.getByLabel('Port').fill(String(port))
  await dialog.getByRole('button', { name: 'Save port' }).click()
  await expect(page.getByTestId('plugin-status-claude-code')).toHaveText(`Listening on 127.0.0.1:${port}`)
  await dialog.getByRole('switch', { name: 'Use Claude Code as the agent' }).click()
  await expect(dialog.getByRole('switch', { name: 'Use Claude Code as the agent' })).toBeChecked()
  await expect(dialog.getByText(/^Detected: /)).toBeVisible()
  await page.keyboard.press('Escape')
}

/** The session file's messages, unwrapped from its `{type: 'message', message}` lines. */
function sessionMessages(raw: string): any[] {
  return raw
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line))
    .flatMap((entry) => (entry.type === 'message' ? [entry.message] : []))
}

/** Per user message: its tool calls in order and its last assistant text. */
function turns(messages: any[]): { calls: string[]; reply: string }[] {
  const out: { calls: string[]; reply: string }[] = []
  for (const m of messages) {
    if (m.role === 'user') out.push({ calls: [], reply: '' })
    const turn = out.at(-1)
    if (turn === undefined || m.role !== 'assistant') continue
    turn.calls.push(...(m.toolCalls ?? []).map((c: any) => c.name as string))
    if ((m.text ?? '').trim() !== '') turn.reply = m.text.trim()
  }
  return out
}

const git = (...args: string[]): string => execFileSync('git', args, { encoding: 'utf8' }).trim()
const minutes = (ms: number): string => `${(ms / 60_000).toFixed(1)} min`

test('the agent makes a multi-episode manhwa on live models, and the run is kept', async () => {
  test.setTimeout(Math.max(6 * 60 * 60_000, 4 * MESSAGE_TIMEOUT))
  const label = process.env.WEBTOON_LIVE_MANHWA_LABEL
  if (!label || !/^[\w.-]+$/.test(label)) throw new Error('Set WEBTOON_LIVE_MANHWA_LABEL to a folder name for this run, e.g. 2026-11-29-manhwa')
  await assertBridgeUsable()
  const story: Story = JSON.parse(await readFile(resolve(process.env.WEBTOON_LIVE_MANHWA_STORY ?? 'tests/e2e/fixtures/manhwa-return-to-sender.json'), 'utf8'))
  const checkout = `${git('rev-parse', '--short', 'HEAD')} (${git('rev-parse', '--abbrev-ref', 'HEAD')})`
  const seed = process.env.WEBTOON_LIVE_MANHWA_SEED ? resolve(process.env.WEBTOON_LIVE_MANHWA_SEED) : null
  const setup = process.env.WEBTOON_LIVE_MANHWA_SETUP === '1'
  const saveSeed = process.env.WEBTOON_LIVE_MANHWA_SAVE_SEED ? resolve(process.env.WEBTOON_LIVE_MANHWA_SAVE_SEED) : null
  const episodeCount = Math.min(story.episodes.length, Number(process.env.WEBTOON_LIVE_MANHWA_EPISODES ?? story.episodes.length))
  const fromEpisode = Math.max(1, Number(process.env.WEBTOON_LIVE_MANHWA_FROM_EPISODE ?? 1))
  const resuming = process.env.WEBTOON_LIVE_MANHWA_RESUME === '1' || (fromEpisode > 1 && process.env.WEBTOON_LIVE_MANHWA_RESUME !== '0')
  const outDir = resolve('live-runs', label)
  await mkdir(join(outDir, 'panels'), { recursive: true })

  const userDataDir = await mkdtemp(join(tmpdir(), 'webtoon-live-manhwa-userdata-'))
  execFileSync(process.execPath, ['tools/local-models/seed-bridge-models.mjs', '--user-data', userDataDir], { stdio: 'inherit' })
  const imageModel = process.env.BRIDGE_IMAGE_MODEL
  const visionModel = process.env.WEBTOON_LIVE_MANHWA_VISION ?? null
  const reviewModel = process.env.WEBTOON_LIVE_MANHWA_REVIEW ?? null
  {
    const file = join(userDataDir, 'models.json')
    const models = JSON.parse(await readFile(file, 'utf8'))
    for (const m of models.models) {
      if (imageModel && m.modelId === 'chatgpt-image') m.modelId = imageModel
      if (visionModel && m.modelId === 'chatgpt') m.modelId = visionModel
    }
    if (!visionModel) delete models.roles.vision
    if (reviewModel) {
      // Its own model entry on the bridge endpoint, so the review never turns the consistency check on.
      const text = models.models.find((m: any) => m.capabilities.includes('vision') && m.endpointId !== 'end_0000000000')
      models.models.push({ ...text, id: 'mdl_00000000b9', modelId: reviewModel, label: `${reviewModel} review (bridge)` })
      models.roles.review = 'mdl_00000000b9'
    }
    await writeFile(file, JSON.stringify(models, null, 2) + '\n')
  }

  let projectsRoot: string | undefined
  if (seed !== null) {
    projectsRoot = await mkdtemp(join(tmpdir(), 'webtoon-live-manhwa-projects-'))
    const copy = join(projectsRoot, basename(seed))
    await cp(seed, copy, { recursive: true })
    await rm(join(copy, 'sessions'), { recursive: true, force: true })
    await rm(join(copy, 'agent'), { recursive: true, force: true })
  }

  const launched = await launchApp({ userDataDir, projectsRoot })
  const { app, page } = launched
  projectsRoot = launched.projectsRoot
  let failure: unknown = null
  const took: { what: string; ms: number }[] = []
  try {
    if (seed === null) {
      await createProjectAndSession(page, story.title)
    } else {
      await openFirstProject(page)
      await openTab(page, 'webtoon')
      await page.getByTestId('new-session').click()
      await openSessions(page)
      await expect(page.getByTestId('session-item')).toHaveCount(1)
      await page.keyboard.press('Escape')
    }
    await useClaudeCode(app, page)
    if (setup) {
      took.push({ what: 'setup', ms: await runMessage(page, story.setup) })
      if (saveSeed !== null) {
        const project = (await readdir(projectsRoot, { withFileTypes: true })).find((e) => e.isDirectory() && e.name.startsWith('prj_'))!
        await rm(saveSeed, { recursive: true, force: true })
        await cp(join(projectsRoot, project.name), saveSeed, { recursive: true, filter: (src) => !/[\\/]sessions([\\/]|$)/.test(src) })
        console.log(`Seed saved to ${saveSeed}`)
      }
    }
    for (const [i, episode] of story.episodes.slice(0, episodeCount).entries()) {
      if (i + 1 < fromEpisode) continue
      // A resumed episode may already exist with some panels: say so, and keep the same brief.
      const message = i + 1 === fromEpisode && resuming ? `Episode ${i + 1}, "${episode.title}", was started but stopped before it was finished. Check what it already has (list_episodes, list_panels), redraw any panel without an image, and finish it as briefed: ${episode.message}` : episode.message
      took.push({ what: `episode ${i + 1}, ${episode.title}`, ms: await runMessage(page, message) })
    }
  } catch (error) {
    failure = error
  }

  try {
    const projects = (await readdir(projectsRoot, { withFileTypes: true })).filter((e) => e.isDirectory() && e.name.startsWith('prj_'))
    const projectDir = join(projectsRoot, projects[0].name)
    const episodes: any[] = (await readProjectJson(projectsRoot, 'episodes')).sort((a: any, b: any) => a.number - b.number)
    const kept: any[] = []
    for (const [e, episode] of episodes.entries()) {
      for (const [i, id] of (episode.panelIds ?? []).entries()) {
        const p = await readProjectJson(projectsRoot, `panels/${id}.json`)
        const v = p.versions.find((x: any) => x.id === p.currentVersionId) ?? null
        kept.push({ episode: e + 1, episodeTitle: episode.title, n: i + 1, id: p.id, shot: p.shot, camera: p.camera ?? '', aspect: p.aspect, frame: p.frame, location: p.location ?? null, description: p.description, characters: p.characters, dialogue: p.dialogue.map((d: any) => ({ kind: d.kind, text: d.text })), versions: p.versions.length, version: v ? { status: v.status, error: v.error, check: v.check, imagePath: v.imagePath } : null, reviews: p.versions.filter((x: any) => x.review).map((x: any) => ({ versionId: x.id, current: x.id === p.currentVersionId, source: x.source, review: x.review })) })
      }
    }
    await writeFile(join(outDir, 'panels.json'), JSON.stringify(kept, null, 2))
    for (const p of kept) {
      const rel = p.version?.status === 'ready' ? p.version.imagePath : null
      if (rel) await copyFile(join(projectDir, ...rel.split('/')), join(outDir, 'panels', `e${p.episode}-${String(p.n).padStart(2, '0')}-${p.id}${extname(rel) || '.png'}`))
    }
    // The cast and places as drawn, for reading the panels against.
    await cp(join(projectDir, 'characters'), join(outDir, 'characters'), { recursive: true }).catch(() => undefined)
    await cp(join(projectDir, 'locations'), join(outDir, 'locations'), { recursive: true }).catch(() => undefined)
    await cp(join(projectDir, 'story'), join(outDir, 'story'), { recursive: true }).catch(() => undefined)

    const sessionsDir = join(projectDir, 'sessions')
    const sessionFiles = (await readdir(sessionsDir).catch(() => [] as string[])).filter((n) => n.endsWith('.jsonl'))
    let asked: { calls: string[]; reply: string }[] = []
    if (sessionFiles.length > 0) {
      const raw = await readFile(join(sessionsDir, sessionFiles[0]), 'utf8')
      await writeFile(join(outDir, 'session.jsonl'), raw)
      asked = turns(sessionMessages(raw))
    }
    const outOfUsage = asked.some((t) => OUT_OF_USAGE.test(t.reply))
    const ready = kept.filter((p) => p.version?.status === 'ready').length
    const ended = failure !== null ? `with a failure: ${failure instanceof Error ? failure.message.split('\n')[0] : String(failure)}` : outOfUsage ? 'the agent ran out of its usage limit' : 'every message ran to its end'
    const checkOf = (p: any) => (p.version?.check == null ? 'none' : p.version.check.skipped ? 'skipped' : p.version.check.passed ? 'passed' : `failed: ${p.version.check.issues.join('; ')}`)
    const summary = [
      `# Live manhwa run: ${label}`,
      '',
      `- Story: ${story.title}. Build: checkout ${checkout} (out/ as built from it).`,
      `- Agent: Claude Code. Images: ${imageModel ?? 'chatgpt-image'} through the web bridge. Checks: ${visionModel ? `${visionModel} through the bridge` : 'none'}. Review model: ${reviewModel ?? 'none'}. Reviewer subagent: ${process.env.WEBTOON_CLAUDE_REVIEWER === '1' ? 'on' : 'off'}.`,
      `- Start: ${seed === null ? 'a new project' : `seed ${seed}`}${setup ? ', then the setup message' : ''}; the build's own agent docs.`,
      `- Ended: ${ended}`,
      ...took.map((t) => `- ${t.what}: ${minutes(t.ms)}`),
      `- Panels: ${kept.length}; with a ready image: ${ready}`,
      '',
      ...asked.flatMap((t, i) => [`## Message ${i + 1}`, '', `Tool calls (${t.calls.length}): ${t.calls.join(', ') || 'none'}`, '', `Last reply: ${t.reply.replace(/\s+/g, ' ') || '(none)'}`, '']),
      ...episodes.flatMap((episode, e) => [
        `## Episode ${e + 1}: ${episode.title}`,
        '',
        ...kept
          .filter((p) => p.episode === e + 1)
          .flatMap((p) => [
            `${p.n}. **${p.shot}**, ${p.aspect}, ${p.versions} version(s), check ${checkOf(p)}. ${p.description}`,
            ...(p.camera ? [`   - camera: ${p.camera}`] : []),
            ...p.reviews.flatMap((r: any) => [
              `   - review of ${r.versionId}${r.current ? ' (current)' : ''}: ${r.review.skipped ? `skipped (${r.review.note})` : r.review.verdict}`,
              ...r.review.issues.map((i: any) => `     - ${i.severity} ${i.area}: ${i.problem} Fix: ${i.fix}`)
            ]),
            ...p.characters.map((c: any) => `   - cast: action ${JSON.stringify(c.action)}, expression ${JSON.stringify(c.expression)}`),
            ...p.dialogue.map((d: any) => `   - ${d.kind}: ${d.text}`)
          ]),
        ''
      ])
    ]
    await writeFile(join(outDir, 'summary.md'), summary.join('\n'))
    console.log(`Kept in ${outDir}`)
    if (failure !== null) throw failure
    expect(outOfUsage, 'the agent ran out of its usage limit').toBe(false)
    if (episodeCount > 0) expect(ready, 'at least one panel should have a ready image').toBeGreaterThan(0)
  } finally {
    await app.close()
  }
})
