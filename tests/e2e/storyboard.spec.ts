import { expect, test } from '@playwright/test'
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { createProjectAndSession, launchApp, readProjectJson, sendChat } from './helpers'

// With the top bar's Storyboard on, the agent's panel is drawn twice: a pencil thumbnail first, kept as the panel's
// layout sketch, then the picture with that sketch as its [LAYOUT] reference.
test('with Storyboard on, the agent draws a thumbnail as the sketch and the picture from it', async () => {
  const { app, page, projectsRoot } = await launchApp({
    script: {
      turns: [
        {
          toolCalls: [
            {
              name: 'create_panel',
              input: { episodeId: { $episode: 'current' }, description: 'Low angle from the floor: the sorting room door swings open.', setting: 'Post office, night', shot: 'wide', characters: [], dialogue: [] }
            }
          ]
        },
        { text: 'Drew it from a storyboard.' }
      ]
    }
  })
  await createProjectAndSession(page, 'Return to Sender')
  const toggle = page.getByTestId('storyboard-toggle')
  await expect(toggle).toHaveAttribute('aria-pressed', 'false')
  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-pressed', 'true')
  expect((await readProjectJson(projectsRoot, 'project.json')).storyboard).toBe(true)

  await sendChat(page, 'Draw the door opening', 'Drew it from a storyboard.')
  await page.getByTestId('tab-webtoon').click()
  await expect(page.getByTestId('panel-card').locator('img')).toHaveCount(1)

  const [episode] = await readProjectJson(projectsRoot, 'episodes')
  const panel = await readProjectJson(projectsRoot, `panels/${episode.panelIds[0]}.json`)
  expect(panel.sketchPath).toMatch(/^panels\/pnl_[0-9a-f]{10}\/sketch-[a-z0-9]+\.png$/)
  expect(panel.sketchStoryboard.description).toBe('Low angle from the floor: the sorting room door swings open.')
  expect(panel.versions).toHaveLength(1)
  expect(panel.versions[0].referenceImagePaths).toEqual([panel.sketchPath])
  expect(panel.versions[0].prompt).toContain('[LAYOUT] Follow the rough composition of the sketch (reference image 1)')
  const project = readdirSync(projectsRoot).find((name) => name.startsWith('prj_'))!
  expect(existsSync(join(projectsRoot, project, ...panel.sketchPath.split('/')))).toBe(true)
  await app.close()
})
