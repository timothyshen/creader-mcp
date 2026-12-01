/**
 * @input  A LanguageModel, the persona system prompt, the conversation so far.
 * @output kevinReply(): one turn from Kevin with timing, usage and the deterministic checks.
 *         kevinStream(): the same turn as a text stream for the voice path, with the checks run on
 *         the finished text (`final`) — the stream is spoken as it arrives, so they flag, never block.
 *         Used by `chat` and `simulate` (reply) and by serve.ts behind Fish's Custom LLM (stream).
 * @pos    persona-cli — the single place Kevin speaks on the direct path.
 */
import { generateText, streamText, type LanguageModel, type ModelMessage } from "ai"
import { runChecks, type CheckResult } from "./checks.js"

export interface KevinTurn { reply: string; ms: number; usage: unknown; checks: CheckResult }
export interface KevinStream { textStream: AsyncIterable<string>; final: Promise<KevinTurn> }

export async function kevinReply(model: LanguageModel, system: string, messages: ModelMessage[], guarded: readonly string[]): Promise<KevinTurn> {
  const t0 = Date.now()
  const r = await generateText({ model, system, messages })
  const reply = r.text.trim() || "…"
  return { reply, ms: Date.now() - t0, usage: r.usage, checks: runChecks(reply, guarded) }
}

export function kevinStream(model: LanguageModel, system: string, messages: ModelMessage[], guarded: readonly string[], signal?: AbortSignal): KevinStream {
  const t0 = Date.now()
  const r = streamText({ model, system, messages, ...(signal ? { abortSignal: signal } : {}) })
  const final = (async (): Promise<KevinTurn> => {
    const reply = (await r.text).trim()
    return { reply, ms: Date.now() - t0, usage: await r.usage, checks: runChecks(reply, guarded) }
  })()
  final.catch(() => {}) // an aborted turn (the visitor talked over him) is not an unhandled rejection
  return { textStream: r.textStream, final }
}
