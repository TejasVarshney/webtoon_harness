import type { ChatRef, PanelVersion } from '@shared/types'
import { EntityNotFoundError, PathEscapeError } from '../domain/errors'
import type { Services } from '../services'
import type { ProjectContext } from '../storage/project-store'
import { projectStateText } from './project-state'

const INSTRUCTION =
  'The user pointed at these with Add to Chat. This message is about them: make the change to these and leave everything else as it is, unless the message asks for more.'

interface RosterKind {
  word: string
  field: string
  get(s: Services, ctx: ProjectContext, id: string): Promise<object>
}

/** Per kind of roster entry: what its looks are called, the field that holds them, and how to read one. */
const ROSTER: Record<Exclude<ChatRef['kind'], 'panel'>, RosterKind> = {
  character: { word: 'variation', field: 'variations', get: (s: Services, ctx: ProjectContext, id: string) => s.characters.get(ctx, id) },
  item: { word: 'usage', field: 'usages', get: (s: Services, ctx: ProjectContext, id: string) => s.items.get(ctx, id) },
  location: { word: 'state', field: 'states', get: (s: Services, ctx: ProjectContext, id: string) => s.locations.get(ctx, id) }
}

/** Null when the thing is missing; any other failure is a real error. */
async function orNull<T>(read: () => Promise<T>): Promise<T | null> {
  try {
    return await read()
  } catch (error) {
    if (error instanceof EntityNotFoundError || error instanceof PathEscapeError) return null
    throw error
  }
}

interface Look {
  id: string
  name: string
  kind: string
  status: string
}

/** A look in a list: enough to name it and see whether it has a picture. The `get_*` tools have the rest. */
const lookSummary = ({ id, name, kind, status }: Look): Look => ({ id, name, kind, status })

/** A panel version without what only a redraw needs: the prompt, the copy of the panel's fields, the references and the check. */
const versionSummary = ({ id, source, status, error, imagePath, instruction, parentVersionId, createdAt }: PanelVersion) => ({ id, source, status, error, imagePath, instruction, parentVersionId, createdAt })

/**
 * One line per ref. Every past block is replayed on later turns, so the details are trimmed: a panel keeps only a
 * summary of its current version, an entry tagged with one look keeps only that look, and a whole entry lists its looks
 * by name. The agent's `get_*` tools have the full record.
 */
async function refLine(services: Services, ctx: ProjectContext, ref: ChatRef): Promise<string> {
  if (ref.kind === 'panel') {
    const panel = await orNull(() => services.panels.get(ctx, ref.id))
    if (panel === null) return `- ${ref.label} (panel ${ref.id}): no longer exists`
    const versions = panel.versions.filter((v) => v.id === panel.currentVersionId).map(versionSummary)
    return `- ${ref.label} (panel ${ref.id}): ${JSON.stringify({ ...panel, versions })}`
  }
  const { word, field, get } = ROSTER[ref.kind]
  const head = `- ${ref.label} (${ref.kind} ${ref.id}${ref.lookId === null ? '' : `, ${word} ${ref.lookId}`}): `
  const entry = await orNull(() => get(services, ctx, ref.id))
  if (entry === null) return `${head}no longer exists`
  const looks = (entry as Record<string, Look[]>)[field] ?? []
  const summarized = JSON.stringify({ ...entry, [field]: looks.map(lookSummary) })
  if (ref.lookId === null) return head + summarized
  const tagged = looks.filter((l) => l.id === ref.lookId)
  if (tagged.length === 0) return `${head}the tagged ${word} no longer exists; now: ${summarized}`
  return head + JSON.stringify({ ...entry, [field]: tagged })
}

/** The `<tagged_by_user>` block for what the user tagged with Add to Chat, in chip order; null when nothing was tagged. */
export async function taggedContextText(services: Services, ctx: ProjectContext, refs: ChatRef[]): Promise<string | null> {
  if (refs.length === 0) return null
  const lines: string[] = []
  for (const ref of refs) lines.push(await refLine(services, ctx, ref))
  return ['<tagged_by_user>', INSTRUCTION, ...lines, '</tagged_by_user>'].join('\n')
}

/** The state snapshot a user turn starts from, followed by the tagged block when the user tagged anything. */
export async function stateWithTags(services: Services, ctx: ProjectContext, activeEpisodeId: string | null, refs: ChatRef[]): Promise<string> {
  const state = await projectStateText(services, ctx, activeEpisodeId)
  const tagged = await taggedContextText(services, ctx, refs)
  return tagged === null ? state : `${state}\n\n${tagged}`
}

/** The `refs` field of a stored user message: left out when nothing was tagged. */
export function taggedRefs(refs: ChatRef[] | undefined): { refs?: ChatRef[] } {
  return refs !== undefined && refs.length > 0 ? { refs } : {}
}
