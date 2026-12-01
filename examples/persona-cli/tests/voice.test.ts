import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { ModelMessage } from "ai"
import { afterEach, describe, expect, it } from "vitest"
import type { CheckResult } from "../src/checks.js"
import { transcriptOf } from "../src/evolve.js"
import { UpstreamError } from "../src/fish.js"
import { parseChatRequest, sseChunks } from "../src/openai-compat.js"
import { makeRouter, type Req } from "../src/router.js"
import { PersonaRuntime, type RuntimeDeps } from "../src/runtime.js"

let root: string
afterEach(() => { if (root) rmSync(root, { recursive: true, force: true }) })

const clean: CheckResult = { leaks: [], taboo: [], groupSpeak: [], eyeDialect: [], slang: [], words: 3 }
const FISH_SYSTEM = "You are Kevin, 26, yo bro lowkey no cap."
const OPENER = "You need a ride after this? I got the Lexus outside."

function voice(over: Partial<RuntimeDeps> = {}, chunks: string[] = ["Nah, ", "just tired."]) {
  root = mkdtempSync(join(tmpdir(), "voice-"))
  const dirs = { sessions: join(root, "sessions"), stories: join(root, "stories"), graph: join(root, "graph") }
  const seen: ModelMessage[][] = []
  const minted: { firstMessage: string; name: string; metadata: Record<string, unknown> }[] = []
  let evolved = 0
  const deps: RuntimeDeps = {
    reply: async () => { throw new Error("text path not used") },
    replyStream: (messages) => {
      seen.push(messages)
      const text = chunks.join("").trim()
      return { textStream: (async function* () { for (const c of chunks) yield c })(), final: Promise.resolve({ reply: text, ms: 5, usage: { inputTokens: 10, outputTokens: 4 }, checks: clean }) }
    },
    mintVoice: async (o) => { minted.push(o); return { session_id: "fish_abc:1", transport: "livekit", token: "jwt", livekit_url: "wss://x", expires_at: "2026-10-22T12:00:00Z", max_duration_seconds: 900 } },
    translate: async () => null,
    evolve: async () => { evolved++; return {} },
    makeStories: async () => {},
    openers: () => [{ line: OPENER, why: { want: "w", belief: "b", self: "s", breaks: "want" } }],
    stage: { read: () => ({ index: 0, name: "s", interactions: 0 }), apply: async () => {} },
    ...over,
  }
  const rt = new PersonaRuntime(deps, { character: "Kevin", model: "fake", dirs, minPool: 0 })
  const file = (id: string) => readFileSync(join(dirs.sessions, `voice-${id.replace(/[^A-Za-z0-9_-]/g, "_")}.jsonl`), "utf8")
  const rows = (id: string) => file(id).trim().split("\n").map((l) => JSON.parse(l) as Record<string, unknown>)
  return { rt, seen, minted, file, rows, evolved: () => evolved }
}
const drain = async (g: AsyncIterable<string>) => { let s = ""; for await (const d of g) s += d; return s }

describe("voice sessions — Fish keeps the ears and the mouth, the brain and the record stay here", () => {
  it("mints with OUR opener and hands Fish's token back untouched, opening the log under Fish's session_id", async () => {
    const { rt, minted, rows } = voice()
    const token = await rt.startVoiceSession()
    expect(token).toMatchObject({ session_id: "fish_abc:1", token: "jwt", livekit_url: "wss://x" })
    expect(minted[0]!.firstMessage).toBe(OPENER)
    expect(minted[0]!.metadata).toMatchObject({ persona: "Kevin", why: { breaks: "want" } })
    expect(rows("fish_abc:1")).toEqual([
      expect.objectContaining({ type: "start", voice: true, live: true, fishSession: "fish_abc:1" }),
      { type: "assistant", text: OPENER, opening: true },
    ])
  })
  it("refuses to mint without a Fish key instead of falling back to the agent's own persona", async () => {
    const { rt } = voice({ mintVoice: undefined })
    await expect(rt.startVoiceSession()).rejects.toMatchObject({ code: "unconfigured" })
  })
  it("streams a reply, logs each heard line once, and the transcript folds like any other session", async () => {
    const { rt, rows, file, seen } = voice()
    await rt.startVoiceSession()
    expect(await drain(rt.voiceTurn("fish_abc:1", [{ role: "assistant", content: OPENER }, { role: "user", content: "why are you offering rides?" }]))).toBe("Nah, just tired.")
    await drain(rt.voiceTurn("fish_abc:1", [{ role: "assistant", content: OPENER }, { role: "user", content: "why are you offering rides?" }, { role: "assistant", content: "Nah, just tired." }, { role: "user", content: "tired of what" }]))
    expect(rows("fish_abc:1").filter((r) => r.type === "user").map((r) => r.text)).toEqual(["why are you offering rides?", "tired of what"])
    expect(transcriptOf(file("fish_abc:1"))).toBe(`Kevin: ${OPENER}\nVisitor: why are you offering rides?\nKevin: Nah, just tired.\nVisitor: tired of what\nKevin: Nah, just tired.`)
    expect(seen[0]!.every((m) => m.role === "user" || m.role === "assistant")).toBe(true)
  })
  it("logs one answer when Fish retries the same turn", async () => {
    const { rt, rows } = voice()
    const h = [{ role: "assistant" as const, content: OPENER }, { role: "user" as const, content: "hey" }]
    await drain(rt.voiceTurn("s1", h)); await drain(rt.voiceTurn("s1", h))
    expect(rows("s1").filter((r) => r.type === "assistant" && !r.opening)).toHaveLength(1)
    expect(rows("s1").filter((r) => r.type === "user")).toHaveLength(1)
  })
  it("opens a session it never minted (an agent started elsewhere) from the history Fish sends", async () => {
    const { rt, rows } = voice()
    await drain(rt.voiceTurn("console-test", [{ role: "assistant", content: "Fish's own greeting" }, { role: "user", content: "hi" }]))
    expect(rows("console-test").slice(0, 3)).toEqual([expect.objectContaining({ type: "start", fishSession: "console-test" }), { type: "assistant", text: "Fish's own greeting", opening: true }, { type: "user", text: "hi" }])
  })
  it("answers a call with no visitor line yet with the opener (an agent set to generate its first message)", async () => {
    const { rt } = voice()
    expect(await drain(rt.voiceTurn("fresh", []))).toBe(OPENER)
  })
  it("logs a reply cut off by the visitor as far as it got, marked interrupted", async () => {
    const { rt, rows } = voice({}, ["I was gonna say ", "something about Dennis", " but"])
    for await (const d of rt.voiceTurn("s2", [{ role: "user", content: "go on" }])) { expect(d).toBe("I was gonna say "); break }
    expect(rows("s2").at(-1)).toEqual({ type: "assistant", text: "I was gonna say", interrupted: true })
  })
  it("never answers with silence: an empty model reply becomes one short line, marked fallback", async () => {
    const { rt, rows } = voice({}, [])
    expect(await drain(rt.voiceTurn("s3", [{ role: "user", content: "hello?" }]))).toBe("Wait, say that again?")
    expect(rows("s3").at(-1)).toMatchObject({ type: "assistant", text: "Wait, say that again?", fallback: true })
  })
  it("ends a session nobody touched for the idle window, which folds it into the world", async () => {
    const { rt, evolved } = voice()
    await drain(rt.voiceTurn("s4", [{ role: "user", content: "hey" }]))
    expect(rt.sweep(60_000)).toEqual([])
    expect(rt.sweep(60_000, Date.now() + 61_000)).toEqual(["s4"])
    await rt.idle()
    expect(evolved()).toBe(1)
    await expect(drain(rt.voiceTurn("s4", [{ role: "user", content: "hey" }]))).resolves.toBe("Nah, just tired.")
  })
})

describe("the Fish wire — OpenAI chat completions in, SSE out", () => {
  it("keeps the heard conversation and drops Fish's own system prompt and knowledge", () => {
    const r = parseChatRequest({ model: "kevin", stream: true, stream_options: { include_usage: true }, session_id: "s", messages: [{ role: "system", content: FISH_SYSTEM }, { role: "system", content: "knowledge: …" }, { role: "assistant", content: OPENER }, { role: "user", content: [{ type: "text", text: "yo" }] }, { role: "tool", content: "x" }, { role: "user", content: "  " }] })
    expect(r).toEqual({ sessionId: "s", model: "kevin", stream: true, includeUsage: true, history: [{ role: "assistant", content: OPENER }, { role: "user", content: "yo" }] })
    expect(parseChatRequest({ fishaudio_extra_body: { sessionId: "x" } }).sessionId).toBe("x")
    expect(parseChatRequest({}).sessionId).toBeNull()
  })
  it("frames a reply as chat.completion.chunk SSE: role on the first delta, stop, usage when asked, [DONE]", async () => {
    const frames: string[] = []
    for await (const f of sseChunks((async function* () { yield "Nah, "; yield "just tired." })(), { model: "kevin", includeUsage: true }, async () => ({ inputTokens: 10, outputTokens: 4 }))) frames.push(f)
    const data = frames.map((f) => f.replace(/^data: /, "").trim())
    expect(data.at(-1)).toBe("[DONE]")
    const json = data.slice(0, -1).map((d) => JSON.parse(d))
    expect(json[0].choices[0].delta).toEqual({ role: "assistant", content: "Nah, " })
    expect(json[1].choices[0].delta).toEqual({ content: "just tired." })
    expect(json[2].choices[0]).toEqual({ index: 0, delta: {}, finish_reason: "stop" })
    expect(json[3].usage).toEqual({ prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 })
    expect(new Set(json.map((j) => j.id)).size).toBe(1)
  })
})

describe("router — the two voice routes", () => {
  const call = (route: ReturnType<typeof makeRouter>, method: string, path: string, body: unknown = null, token: string | null = "secret-token-1234") =>
    route({ method, path, query: new URLSearchParams(), headers: { authorization: token ? `Bearer ${token}` : undefined }, body } satisfies Req)
  const fishBody = { model: "kevin", stream: true, session_id: "fish_1", messages: [{ role: "system", content: FISH_SYSTEM }, { role: "assistant", content: OPENER }, { role: "user", content: "who are you" }] }

  it("streams Fish's Custom LLM call behind the token, and wants a session_id", async () => {
    const { rt } = voice()
    const route = makeRouter(rt, { token: "secret-token-1234", embed: () => "" })
    expect((await call(route, "POST", "/v1/chat/completions", fishBody, null)).status).toBe(401)
    expect((await call(route, "POST", "/v1/chat/completions", { ...fishBody, session_id: undefined })).status).toBe(400)
    const res = await call(route, "POST", "/v1/chat/completions", fishBody)
    expect(res.status).toBe(200)
    const frames: string[] = []
    for await (const f of res.sse!) frames.push(f)
    const said = frames.slice(0, -1).map((f) => JSON.parse(f.slice(6))).map((j) => j.choices[0]?.delta?.content ?? "").join("")
    expect(said).toBe("Nah, just tired.")
    expect(frames.at(-1)).toBe("data: [DONE]\n\n")
  })
  it("answers stream:false with one chat.completion", async () => {
    const { rt } = voice()
    const res = await call(makeRouter(rt, { token: "secret-token-1234", embed: () => "" }), "POST", "/v1/chat/completions", { ...fishBody, stream: false })
    expect(res.body).toMatchObject({ object: "chat.completion", choices: [{ message: { role: "assistant", content: "Nah, just tired." } }] })
  })
  it("mints through /api/voice-session: 201 with Fish's token, 503 without a key, 502 when Fish refuses", async () => {
    const ok = voice()
    expect(await call(makeRouter(ok.rt, { token: "secret-token-1234", embed: () => "" }), "POST", "/api/voice-session")).toMatchObject({ status: 201, body: { session_id: "fish_abc:1", token: "jwt" } })
    const none = voice({ mintVoice: undefined })
    expect(await call(makeRouter(none.rt, { token: "secret-token-1234", embed: () => "" }), "POST", "/api/voice-session")).toMatchObject({ status: 503, body: { code: "unconfigured" } })
    const refused = voice({ mintVoice: async () => { throw new UpstreamError(422, "Fish Audio 422: override first_message is not enabled") } })
    expect(await call(makeRouter(refused.rt, { token: "secret-token-1234", embed: () => "" }), "POST", "/api/voice-session")).toMatchObject({ status: 502, body: { upstreamStatus: 422 } })
  })
  it("turns a model that fails before speaking into a 5xx Fish can retry, not an empty 200", async () => {
    const { rt } = voice({ replyStream: () => ({ textStream: (async function* () { throw new Error("openai down") })(), final: (() => { const f = Promise.reject(new Error("openai down")); f.catch(() => {}); return f })() }) })
    await expect(call(makeRouter(rt, { token: "secret-token-1234", embed: () => "" }), "POST", "/v1/chat/completions", fishBody)).rejects.toThrow(/openai down/)
  })
})
