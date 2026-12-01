/**
 * @input  A PersonaRuntime, the exhibition token, the embed page.
 * @output makeRouter(): (Req) → Res over five routes — POST /api/sessions, POST /api/sessions/:id/turns,
 *         POST /api/sessions/:id/end, GET /api/stories/next, GET /api/state — plus GET /health and
 *         GET /embed. Voice: POST /api/voice-session (mints a Fish session with our opener; Fish's
 *         token JSON comes back untouched) and POST /v1/chat/completions (Fish's Custom LLM call;
 *         SSE). Every /api and /v1 route wants `Authorization: Bearer <token>` (or ?token=, for the
 *         iframe). What is NOT here on purpose: stage --apply, rollback, simulate — the author's hand.
 * @pos    persona-cli — the contract another web app integrates against. No sockets, so it is testable.
 */
import { UpstreamError } from "./fish.js"
import { completionJson, parseChatRequest, sseChunks } from "./openai-compat.js"
import { PersonaRuntime, SessionError } from "./runtime.js"

export interface Req { method: string; path: string; query: URLSearchParams; headers: Record<string, string | undefined>; body: unknown; signal?: AbortSignal }
export interface Res { status: number; body: unknown; html?: boolean; sse?: AsyncIterable<string> }

const CODES: Record<SessionError["code"], number> = { not_found: 404, ended: 409, over: 409, empty: 400, too_long: 400, unconfigured: 503 }

/** Pulls the first chunk before answering, so a model that fails before speaking is a 5xx Fish can retry, not an empty 200. */
async function primed(gen: AsyncGenerator<string>): Promise<AsyncGenerator<string>> {
  const first = await gen.next()
  return (async function* () {
    if (!first.done) yield first.value
    yield* gen
  })()
}

export function makeRouter(rt: PersonaRuntime, opts: { token: string; embed: () => string }): (req: Req) => Promise<Res> {
  const json = (status: number, body: unknown): Res => ({ status, body })
  return async (req) => {
    const path = req.path.replace(/\/+$/, "") || "/"
    if (req.method === "GET" && path === "/health") return json(200, { ok: true })
    if (req.method === "GET" && path === "/embed") return { status: 200, body: opts.embed(), html: true }
    if (!path.startsWith("/api/") && !path.startsWith("/v1/")) return json(404, { error: "not found" })
    const bearer = req.headers.authorization?.replace(/^Bearer\s+/i, "")
    if ((bearer ?? req.query.get("token")) !== opts.token) return json(401, { error: "bad token" })
    try {
      if (req.method === "POST" && path === "/v1/chat/completions") {
        const chat = parseChatRequest(req.body)
        if (!chat.sessionId) return json(400, { error: "session_id is required (Fish sends it on every call)" })
        const text = await primed(rt.voiceTurn(chat.sessionId, chat.history, req.signal))
        if (!chat.stream) { let all = ""; for await (const d of text) all += d; return json(200, completionJson(all, chat.model)) }
        return { status: 200, body: null, sse: sseChunks(text, chat) }
      }
      if (req.method === "POST" && path === "/api/voice-session") return json(201, await rt.startVoiceSession())
      if (req.method === "GET" && path === "/api/state") return json(200, rt.state())
      if (req.method === "GET" && path === "/api/stories/next") {
        const story = await rt.nextStory()
        return story ? json(200, story) : json(404, { error: "no story ready yet; ask again in a minute" })
      }
      if (req.method === "POST" && path === "/api/sessions") return json(201, await rt.startSession())
      const m = /^\/api\/sessions\/([^/]+)\/(turns|end)$/.exec(path)
      if (m && req.method === "POST") {
        const [, id, verb] = m
        if (verb === "end") return json(200, rt.endSession(id!))
        const text = typeof req.body === "object" && req.body && "text" in req.body ? String((req.body as { text: unknown }).text ?? "") : ""
        return json(200, await rt.turn(id!, text))
      }
      return json(404, { error: "not found" })
    } catch (e) {
      if (e instanceof SessionError) return json(CODES[e.code], { error: e.message, code: e.code })
      if (e instanceof UpstreamError) return json(502, { error: e.message, upstreamStatus: e.status })
      throw e
    }
  }
}
