import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { makeRouter, type Req } from "../src/router.js"
import { PersonaRuntime } from "../src/runtime.js"

let root: string
afterEach(() => { if (root) rmSync(root, { recursive: true, force: true }) })

function app() {
  root = mkdtempSync(join(tmpdir(), "router-"))
  const rt = new PersonaRuntime({
    reply: async (m) => ({ reply: `re: ${String(m.at(-1)!.content)}`, ms: 1, usage: null, checks: { leaks: [], taboo: [], groupSpeak: [], eyeDialect: [], slang: [], words: 2 } }),
    replyStream: () => { throw new Error("not used here") },
    translate: async () => null,
    evolve: async () => ({}),
    makeStories: async () => {},
    openers: () => [{ line: "Hey.", why: null }],
    stage: { read: () => ({ index: 0, name: "s", interactions: 0 }), apply: async () => {} },
  }, { character: "Kevin", model: "fake", dirs: { sessions: join(root, "s"), stories: join(root, "st"), graph: join(root, "g") }, minPool: 0 })
  const route = makeRouter(rt, { token: "secret-token-1234", embed: () => "<html>embed</html>" })
  const call = (method: string, path: string, body: unknown = null, token: string | null = "secret-token-1234", query = "") =>
    route({ method, path, query: new URLSearchParams(query), headers: { authorization: token ? `Bearer ${token}` : undefined }, body } satisfies Req)
  return { call }
}

describe("router — five routes behind one token; the author's tools are not on the wire", () => {
  it("lets health and the embed page through, and nothing under /api without the token", async () => {
    const { call } = app()
    expect((await call("GET", "/health", null, null)).status).toBe(200)
    expect(await call("GET", "/embed", null, null)).toMatchObject({ status: 200, html: true })
    expect((await call("GET", "/api/state", null, null)).status).toBe(401)
    expect((await call("GET", "/api/state", null, "wrong")).status).toBe(401)
    expect((await call("GET", "/api/state", null, null, "token=secret-token-1234")).status).toBe(200)
  })
  it("walks a conversation: start → turn → end, with the runtime's codes mapped to HTTP", async () => {
    const { call } = app()
    const s = await call("POST", "/api/sessions")
    expect(s.status).toBe(201)
    const id = (s.body as { id: string }).id
    expect(await call("POST", `/api/sessions/${id}/turns`, { text: "hi" })).toMatchObject({ status: 200, body: { turn: 1, reply: { en: "re: hi", zh: null } } })
    expect((await call("POST", `/api/sessions/${id}/turns`, { text: "" })).status).toBe(400)
    expect((await call("POST", `/api/sessions/nope/turns`, { text: "hi" })).status).toBe(404)
    expect(await call("POST", `/api/sessions/${id}/end`)).toMatchObject({ status: 200, body: { turns: 1, queued: true } })
    expect((await call("POST", `/api/sessions/${id}/turns`, { text: "still there?" })).status).toBe(404)
  })
  it("answers 404 for an empty story pool and for anything that is not a route (stage, rollback, simulate)", async () => {
    const { call } = app()
    expect((await call("GET", "/api/stories/next")).status).toBe(404)
    for (const p of ["/api/stage", "/api/rollback", "/api/simulate", "/api/sessions/x/apply"]) expect((await call("POST", p, {})).status).toBe(404)
  })
})
