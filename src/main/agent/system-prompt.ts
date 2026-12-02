import { versionPosition } from '@shared/panel-versions'
import { customChoicesView } from '../domain/panel-draw-choices'
import { sheetCheckFailure } from '../domain/panel-validation'
import type { Character, DialogueLine, Episode, Item, Location, Panel, PanelCharacter, PanelItem, PanelLocation, ProjectMeta } from '@shared/types'

/** AGENTS.md plus the index of the other workflow docs. Stable for a given input. */
export function buildAgentSystemPrompt(agentsMd: string, index: { name: string; title: string }[]): string {
  const lines = index.map((d) => `- ${d.name}: ${d.title}`)
  return [agentsMd.trimEnd(), '', '## Available workflow docs', ...lines, '', 'Read a doc with read_workflow_doc before the task it governs.', ''].join('\n')
}

/** The body of the `## <heading>` section, up to the next `## ` heading, trimmed. Empty when absent. */
export function extractSection(markdown: string, heading: string): string {
  const lines = markdown.split(/\r?\n/)
  const start = lines.findIndex((l) => l.trimEnd() === `## ${heading}`)
  if (start === -1) return ''
  let end = lines.length
  for (let i = start + 1; i < lines.length; i++) {
    if (/^## /.test(lines[i])) {
      end = i
      break
    }
  }
  return lines.slice(start + 1, end).join('\n').trim()
}

const oneLine = (s: string): string => s.replace(/\s+/g, ' ').trim()

export interface StateSnapshotInput {
  meta: ProjectMeta
  characters: Character[]
  /** Every item, archived ones included: the snapshot drops them from the list but they still name the items of existing panels. */
  items: Item[]
  /** Every location, archived ones included, for the same reason. Left out, the project has none. */
  locations?: Location[]
  episode: Episode | null
  recentPanels: Panel[]
}

/** A sheet's status for the snapshot; a ready sheet that failed its check says so. */
function statusLabel(sheet: { status: string; check: Parameters<typeof sheetCheckFailure>[0]['check'] }): string {
  return sheet.status === 'ready' && sheetCheckFailure(sheet) ? 'ready, check failed' : sheet.status
}

/** The compact `<project_state>` block stored with each user message. */
export function buildStateSnapshot(s: StateSnapshotInput): string {
  // Archived characters are left out of the roster but still name the speakers of existing panels.
  const names = new Map(s.characters.map((c) => [c.id, c.name]))
  const roster = s.characters.filter((c) => !c.archived)
  const lines = ['<project_state>', `title: ${oneLine(s.meta.title)}`, `style: ${oneLine(s.meta.stylePreset)}`]
  lines.push(s.episode ? `current_episode: ${s.episode.id} "${oneLine(s.episode.title)}" (${s.episode.panelIds.length} panels)` : 'current_episode: none')
  if (roster.length === 0) lines.push('characters: none')
  else {
    lines.push('characters:')
    for (const c of roster) {
      const vars = c.variations.map((v) => `${v.id} ${oneLine(v.name)} (${statusLabel(v)})`).join(', ')
      lines.push(`- ${c.id} ${oneLine(c.name)} [${c.role}] variations: ${vars || 'none'}`)
    }
  }
  const activeItems = s.items.filter((i) => !i.archived)
  if (activeItems.length === 0) lines.push('items: none')
  else {
    lines.push('items:')
    for (const i of activeItems) {
      const usages = i.usages.map((u) => `${u.id} ${oneLine(u.name)} (${statusLabel(u)})`).join(', ')
      lines.push(`- ${i.id} ${oneLine(i.name)} usages: ${usages || 'none'}`)
    }
  }
  const locations = s.locations ?? []
  const activeLocations = locations.filter((l) => !l.archived)
  if (activeLocations.length === 0) lines.push('locations: none')
  else {
    lines.push('locations:')
    for (const l of activeLocations) {
      const states = l.states.map((st) => `${st.id} ${oneLine(st.name)} (${statusLabel(st)})`).join(', ')
      lines.push(`- ${l.id} ${oneLine(l.name)} states: ${states || 'none'}`)
    }
  }
  if (s.recentPanels.length === 0) lines.push('recent_panels: none')
  else {
    lines.push('recent_panels:')
    for (const p of s.recentPanels) lines.push(`- ${panelSummary(p, names, s.items, locations, (pc) => pc.variationId)}`)
  }
  lines.push('</project_state>')
  return lines.join('\n')
}

/** The layout of a panel that differs from the defaults: nothing for a plain bordered panel in its own row. */
function layoutParts(p: Panel): string[] {
  const parts: string[] = []
  if (p.beside) parts.push('beside')
  if (p.frame !== 'bordered') parts.push(p.frame)
  if (p.gapAfter !== 'normal') parts.push(`gap ${p.gapAfter}`)
  return parts
}

/** The bracket content of a panel's line: the shot, the aspect, then only the layout that differs from the defaults. */
export function layoutTag(p: Panel): string {
  return [p.shot, p.aspect, ...layoutParts(p)].join(', ')
}

/**
 * One line: id, shot and layout, the location when it has one, the first 120 characters of the camera when it has one, cast, the first 160 characters of the description, the
 * dialogue and, only when it has any, its items and the first 160 characters of its continuity notes (which carry a
 * scene's layout from panel to panel). `detail` is what follows a cast member's name.
 */
function panelSummary(p: Panel, names: Map<string, string>, items: Item[], locations: Location[], detail: (cast: PanelCharacter) => string): string {
  const cast = p.characters.map((pc) => `${names.get(pc.characterId) ?? pc.characterId} (${detail(pc)})`).join(', ')
  const shown = p.items.map((entry) => itemNames(entry, items)).map((n) => `${n.name} (${n.usageName})`)
  const at = p.location === null ? '' : ` at ${locationLabel(p.location, locations)}`
  const notes = p.continuityNotes.trim() === '' ? '' : ` | notes: ${oneLine(p.continuityNotes).slice(0, 160)}`
  const camera = p.camera.trim() === '' ? '' : ` camera: ${oneLine(p.camera).slice(0, 120)} |`
  return `${p.id} [${layoutTag(p)}]${at}${camera} cast: ${cast || 'none'} | ${oneLine(p.description).slice(0, 160)} | dialogue: ${dialogueLine(p, names) || 'none'}${shown.length > 0 ? ` | items: ${shown.join(', ')}` : ''}${notes}`
}

/** The dialogue on one line. With `withPlacement`, a placed line ends ` @x,y` (two decimals); neighbor summaries leave it off. */
const dialogueLine = (p: Panel, names: Map<string, string>, withPlacement = false): string =>
  p.dialogue
    .map((d) => `${d.speakerId ? (names.get(d.speakerId) ?? d.speakerId) : d.kind}: "${oneLine(d.text)}"${withPlacement && d.placement ? ` @${d.placement.x.toFixed(2)},${d.placement.y.toFixed(2)}` : ''}`)
    .join(' / ')

/** The names a panel's cast entry shows under: the character's, and the name of the variation it wears. Ids when the roster lacks them. */
export function castNames(entry: PanelCharacter, roster: Character[]): { name: string; variationName: string } {
  const character = roster.find((c) => c.id === entry.characterId)
  const variation = character?.variations.find((v) => v.id === entry.variationId)
  return { name: character ? oneLine(character.name) : entry.characterId, variationName: variation ? oneLine(variation.name) : entry.variationId }
}

/** The names a panel's item entry shows under: the item's, and the name of the usage it is used as. Ids when the roster lacks them. */
/** Where a panel is set, as the agent reads it: `Name (State, camera main)`, with the ids for a location that is gone. */
function locationLabel(entry: PanelLocation, locations: Location[]): string {
  const location = locations.find((l) => l.id === entry.locationId)
  const state = location?.states.find((st) => st.id === entry.stateId)
  return `${location ? oneLine(location.name) : entry.locationId} (${state ? oneLine(state.name) : entry.stateId}, camera ${oneLine(entry.camera) || 'main'})`
}

export function itemNames(entry: PanelItem, items: Item[]): { name: string; usageName: string } {
  const item = items.find((i) => i.id === entry.itemId)
  const usage = item?.usages.find((u) => u.id === entry.usageId)
  return { name: item ? oneLine(item.name) : entry.itemId, usageName: usage ? oneLine(usage.name) : entry.usageId }
}

/** Who says a dialogue line: the character's name (the id when the roster lacks it), or null for narration and sound effects. */
export function speakerName(line: DialogueLine, roster: Character[]): string | null {
  if (line.speakerId === null) return null
  const speaker = roster.find((c) => c.id === line.speakerId)
  return speaker ? oneLine(speaker.name) : line.speakerId
}

/** A panel next to the one being edited: none (no such panel), or `'unreadable'` (its file is there but cannot be read). */
export type PanelNeighbor = Panel | 'unreadable' | null

/**
 * The `<panel_context>` block stored with each message of a panel's chat. `roster` should include archived
 * characters and `itemRoster` every item, archived ones too: they still name the cast, speakers and items of panels drawn before they were archived.
 */
export function buildPanelContext(panel: Panel, roster: Character[], itemRoster: Item[], prev: PanelNeighbor, next: PanelNeighbor, locations: Location[] = []): string {
  const names = new Map(roster.map((c) => [c.id, oneLine(c.name)]))
  const variationOf = (entry: PanelCharacter): string => castNames(entry, roster).variationName
  const position = versionPosition(panel, panel.currentVersionId)
  const custom = customChoicesView(panel)
  const cast = panel.characters.map((pc) => `${castNames(pc, roster).name} (${variationOf(pc)})`).join(', ')
  const neighbor = (n: PanelNeighbor): string => (n === null ? 'none' : n === 'unreadable' ? '(unreadable)' : panelSummary(n, names, itemRoster, locations, variationOf))
  const lines = [
    '<panel_context>',
    `panel: ${panel.id}`,
    position ? `version: ${position.label} of ${position.readyCount}` : 'version: none',
    `shot: ${panel.shot}`,
    `aspect: ${panel.aspect}`,
    ...(layoutParts(panel).length > 0 ? [`layout: ${layoutParts(panel).join(', ')}`] : []),
    `setting: ${oneLine(panel.setting)}`,
    ...(panel.location === null ? [] : [`location: ${locationLabel(panel.location, locations)}`]),
    ...(panel.camera.trim() === '' ? [] : [`camera: ${oneLine(panel.camera)}`]),
    `description: ${oneLine(panel.description)}`,
    ...(custom.customPrompt === undefined ? [] : [`custom_prompt: ${oneLine(custom.customPrompt)}`]),
    ...(custom.styleOverride === undefined ? [] : [`style_override: ${oneLine(custom.styleOverride)}`]),
    `cast: ${cast || 'none'}`,
    `dialogue: ${dialogueLine(panel, names, true) || 'none'}`
  ]
  if (panel.items.length > 0) {
    const shown = panel.items.map((entry) => {
      const { name, usageName } = itemNames(entry, itemRoster)
      return `${name} (${usageName}${entry.heldBy === null ? '' : `, held by ${names.get(entry.heldBy) ?? entry.heldBy}`})`
    })
    lines.push(`items: ${shown.join(', ')}`)
  }
  if (panel.continuityNotes.trim() !== '') lines.push(`continuity_notes: ${oneLine(panel.continuityNotes)}`)
  if (panel.offPanelMentions.length > 0) lines.push(`off_panel_mentions: ${panel.offPanelMentions.map(oneLine).join(', ')}`)
  lines.push(`previous: ${neighbor(prev)}`, `next: ${neighbor(next)}`, '</panel_context>')
  return lines.join('\n')
}

const PANEL_CHAT_INTRO = 'You are editing a single webtoon panel. Every tool acts on this panel only.'

/**
 * The panel side chat's system prompt: the intro, the Hard Rules of AGENTS.md and the panel-editing
 * workflow doc. The doc is empty until the project has one, in which case it is left out.
 */
export function buildPanelChatSystemPrompt(agentsMd: string, panelEditingDoc: string): string {
  const rules = extractSection(agentsMd, 'Hard Rules')
  return [PANEL_CHAT_INTRO, rules === '' ? '' : `## Hard Rules\n${rules}`, panelEditingDoc.trim()].filter((part) => part !== '').join('\n\n')
}
