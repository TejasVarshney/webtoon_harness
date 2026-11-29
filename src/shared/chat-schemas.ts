// Chat transcripts, discriminated on `role`: one JSONL line per message in a session or panel thread.

import { z } from 'zod'
import { ChatRefSchema } from './chat-ref'
import { Id, IsoTimestamp } from './schema-primitives'

const StopReasonSchema = z.enum(['end', 'tool_use', 'max_tokens', 'refusal'])

export const ToolCallSchema = z.object({
  id: z.string(),
  name: z.string(),
  input: z.unknown()
})

export const ToolResultSchema = z.object({
  toolCallId: z.string(),
  name: z.string(),
  ok: z.boolean(),
  content: z.string(),
  images: z.array(z.string())
})

export const UserMessageSchema = z.object({
  id: Id,
  role: z.literal('user'),
  text: z.string(),
  imagePaths: z.array(z.string()).default([]),
  stateSnapshot: z.string().nullable(),
  /** What the user tagged with Add to Chat; absent on a message without tags (and on every older message). */
  refs: z.array(ChatRefSchema).optional(),
  createdAt: IsoTimestamp
})

export const AssistantMessageSchema = z.object({
  id: Id,
  role: z.literal('assistant'),
  text: z.string(),
  toolCalls: z.array(ToolCallSchema),
  stopReason: StopReasonSchema,
  model: z.object({ endpointId: Id, modelId: z.string() }),
  // Provider content is replayed unchanged (thinking blocks included), so its blocks stay `unknown`.
  raw: z.object({ provider: z.literal('anthropic'), content: z.array(z.unknown()) }).nullable(),
  createdAt: IsoTimestamp
})

export const ToolMessageSchema = z.object({
  id: Id,
  role: z.literal('tool'),
  results: z.array(ToolResultSchema),
  createdAt: IsoTimestamp
})

export const ChatMessageSchema = z.discriminatedUnion('role', [UserMessageSchema, AssistantMessageSchema, ToolMessageSchema])
