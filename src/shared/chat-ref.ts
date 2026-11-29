import { z } from 'zod'
import { Id } from './schema-primitives'

/** How many things one chat message can tag with Add to Chat. */
export const MAX_CHAT_REFS = 20
/** The longest chip label; a longer name is clipped by `clipRefLabel`. */
export const MAX_REF_LABEL = 200

/**
 * A thing the user tagged with Add to Chat: a panel, or a character, item or location, whole (`lookId` null) or one of
 * its looks (a variation, usage or state). `label` is the chip's text when it was tagged; ids identify it.
 */
export const ChatRefSchema = z.object({
  kind: z.enum(['panel', 'character', 'item', 'location']),
  id: Id,
  lookId: Id.nullable(),
  label: z.string().min(1).max(MAX_REF_LABEL)
})

export type ChatRef = z.infer<typeof ChatRefSchema>

/** One key per tagged thing: the same look tagged twice is one chip, another look of it is another. */
export function chatRefKey(ref: ChatRef): string {
  return `${ref.kind}|${ref.id}|${ref.lookId ?? ''}`
}

/** The label trimmed, and cut to `MAX_REF_LABEL` characters (ending in an ellipsis) when longer. */
export function clipRefLabel(label: string): string {
  const trimmed = label.trim()
  return trimmed.length <= MAX_REF_LABEL ? trimmed : `${trimmed.slice(0, MAX_REF_LABEL - 1)}…`
}
