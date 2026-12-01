/**
 * @input  The body Fish Audio's Custom LLM sends: OpenAI chat completions, `stream: true`,
 *         `messages` (Fish's system prompt + knowledge + the heard conversation), `session_id`,
 *         optional `user_id` / `fishaudio_extra_body` / `stream_options.include_usage`.
 * @output parseChatRequest(): the session id and the user/assistant history (Fish's system and
 *         knowledge messages are dropped — the persona prompt is ours); sseChunks(): the reply as
 *         `chat.completion.chunk` SSE frames ending in `[DONE]`; completionJson(): the non-stream form.
 * @pos    persona-cli — the wire format between Fish's voice loop and Kevin's brain. Pure.
 */
import { randomBytes } from "node:crypto"

export interface ChatLine { role: "user" | "assistant"; content: string }
export interface ChatRequest { sessionId: string | null; history: ChatLine[]; model: string; stream: boolean; includeUsage: boolean }

const textOf = (content: unknown): string => {
  if (typeof content === "string") return content
  if (Array.isArray(content)) return content.map((p) => (p && typeof p === "object" && "text" in p ? String((p as { text: unknown }).text ?? "") : "")).join("")
  return ""
}

export function parseChatRequest(body: unknown): ChatRequest {
  const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>
  const extra = (b.fishaudio_extra_body && typeof b.fishaudio_extra_body === "object" ? b.fishaudio_extra_body : {}) as Record<string, unknown>
  const raw = Array.isArray(b.messages) ? (b.messages as { role?: unknown; content?: unknown }[]) : []
  const history = raw
    .filter((m) => m.role === "user" || m.role === "assistant")
    .map((m) => ({ role: m.role as ChatLine["role"], content: textOf(m.content).trim() }))
    .filter((m) => m.content)
  const sid = typeof b.session_id === "string" && b.session_id ? b.session_id : typeof extra.sessionId === "string" ? extra.sessionId : null
  const opts = (b.stream_options && typeof b.stream_options === "object" ? b.stream_options : {}) as Record<string, unknown>
  return { sessionId: sid, history, model: typeof b.model === "string" ? b.model : "kevin", stream: b.stream !== false, includeUsage: opts.include_usage === true }
}

/** SSE frames for one reply. `usage` is read after the text ends, so it can be a promise. */
export async function* sseChunks(text: AsyncIterable<string>, req: Pick<ChatRequest, "model" | "includeUsage">, usage?: () => Promise<{ inputTokens?: number; outputTokens?: number } | undefined>): AsyncGenerator<string> {
  const id = `chatcmpl-${randomBytes(8).toString("hex")}`
  const created = Math.floor(Date.now() / 1000)
  const frame = (choices: unknown[], extra: Record<string, unknown> = {}) => `data: ${JSON.stringify({ id, object: "chat.completion.chunk", created, model: req.model, choices, ...extra })}\n\n`
  let first = true
  for await (const d of text) {
    if (!d) continue
    yield frame([{ index: 0, delta: first ? { role: "assistant", content: d } : { content: d }, finish_reason: null }])
    first = false
  }
  yield frame([{ index: 0, delta: {}, finish_reason: "stop" }])
  if (req.includeUsage) {
    const u = (await usage?.().catch(() => undefined)) ?? {}
    const prompt = u.inputTokens ?? 0, completion = u.outputTokens ?? 0
    yield frame([], { usage: { prompt_tokens: prompt, completion_tokens: completion, total_tokens: prompt + completion } })
  }
  yield "data: [DONE]\n\n"
}

export function completionJson(text: string, model: string): unknown {
  return { id: `chatcmpl-${randomBytes(8).toString("hex")}`, object: "chat.completion", created: Math.floor(Date.now() / 1000), model, choices: [{ index: 0, message: { role: "assistant", content: text }, finish_reason: "stop" }] }
}
