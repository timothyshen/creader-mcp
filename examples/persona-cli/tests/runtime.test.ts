import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import type { CheckResult } from "../src/checks.js"
import { transcriptOf } from "../src/evolve.js"
import { PersonaRuntime, SessionError, type RuntimeDeps } from "../src/runtime.js"

let root: string
afterEach(() => { if (root) rmSync(root, { recursive: true, force: true }) })

const clean: CheckResult = { leaks: [], taboo: [], groupSpeak: [], eyeDialect: [], slang: [], words: 3 }

function harness(over: Partial<RuntimeDeps> = {}, stories: { run: string; accepted: boolean }[] = []) {
  root = mkdtempSync(join(tmpdir(), "rt-"))
  const dirs = { sessions: join(root, "sessions"), stories: join(root, "stories"), graph: join(root, "graph") }
  mkdirSync(dirs.stories, { recursive: true })
  stories.forEach(({ run, accepted }, i) => {
    mkdirSync(join(dirs.stories, run), { recursive: true })
    writeFileSync(join(dirs.stories, run, `${i}.json`), JSON.stringify({ seed: { signal: { name: `sig${i}` }, ground: { name: "7 Leaves" }, triple: { collides: "self" } }, accepted: accepted ? { story: `story ${run} ${i}` } : null }))
  })
  const calls = { reply: 0, translate: [] as string[], evolve: 0, stories: [] as string[], apply: 0 }
  let stageIndex = 0
  const deps: RuntimeDeps = {
    reply: async (messages) => { calls.reply++; return { reply: `heard: ${String(messages.at(-1)!.content)}`, ms: 1, usage: null, checks: clean } },
    replyStream: () => { throw new Error("not used on the text path") },
    translate: async (t) => { calls.translate.push(t); return `zh(${t})` },
    evolve: async () => { calls.evolve++; return { sessions: 1 } },
    makeStories: async (seed) => { calls.stories.push(seed) },
    openers: () => [{ line: "Not driving tonight.", why: { want: "w", belief: "b", self: "s", breaks: "self" } }, { line: "Second line.", why: null }],
    stage: { read: () => ({ index: stageIndex, name: `stage${stageIndex}`, interactions: calls.evolve }), apply: async () => { calls.apply++ } },
    ...over,
  }
  const rt = new PersonaRuntime(deps, { character: "Kevin", model: "fake", dirs, minPool: 1 })
  return { rt, dirs, calls, setStage: (i: number) => { stageIndex = i } }
}

describe("sessions — the server writes what `chat` writes, so evolve and stage read it unchanged", () => {
  it("opens with a hail and its why, logs every turn, and the transcript folds like a chat session", async () => {
    const { rt, dirs, calls } = harness()
    const { id, hail } = await rt.startSession()
    expect(hail).toEqual({ en: "Not driving tonight.", zh: "zh(Not driving tonight.)", why: { want: "w", belief: "b", self: "s", breaks: "self" } })
    const t = await rt.turn(id, "  why not?  ")
    expect(t).toMatchObject({ turn: 1, reply: { en: "heard: why not?", zh: "zh(heard: why not?)" }, flagged: [] })
    const file = readFileSync(join(dirs.sessions, `${id}.jsonl`), "utf8")
    const first = JSON.parse(file.split("\n")[0]!)
    expect(first).toMatchObject({ type: "start", live: true, character: "Kevin" })
    expect(first.simulated).toBeUndefined()
    expect(transcriptOf(file)).toBe("Kevin: Not driving tonight.\nVisitor: why not?\nKevin: heard: why not?")
    expect(calls.translate).toHaveLength(2)
  })
  it("rotates openers and refuses empty, overlong, unknown and ended sessions with distinct codes", async () => {
    const { rt } = harness()
    const a = await rt.startSession(); const b = await rt.startSession()
    expect([a.hail.en, b.hail.en]).toEqual(["Not driving tonight.", "Second line."])
    await expect(rt.turn(a.id, "   ")).rejects.toMatchObject({ code: "empty" })
    await expect(rt.turn(a.id, "x".repeat(601))).rejects.toMatchObject({ code: "too_long" })
    await expect(rt.turn("nope", "hi")).rejects.toMatchObject({ code: "not_found" })
    rt.endSession(b.id)
    await expect(rt.turn(b.id, "hi")).rejects.toBeInstanceOf(SessionError)
  })
  it("flags a reply the checks caught, by family", async () => {
    const { rt } = harness({ reply: async () => ({ reply: "bro that's lit", ms: 1, usage: null, checks: { ...clean, slang: ["bro", "lit"] } }) })
    const { id } = await rt.startSession()
    expect((await rt.turn(id, "hey")).flagged).toEqual(["slang"])
  })
})

describe("ending a session folds it into the world on one serial lane", () => {
  it("runs evolve once per ended conversation, applies a stage change, then refills the pool", async () => {
    const { rt, calls, setStage } = harness()
    await rt.init()
    expect(calls.apply).toBe(1)
    const { id } = await rt.startSession()
    await rt.turn(id, "hi")
    setStage(1)
    expect(rt.endSession(id)).toEqual({ turns: 1, queued: true })
    await rt.idle()
    expect(calls.evolve).toBe(1)
    expect(calls.apply).toBe(2)
    expect(calls.stories.length).toBeGreaterThanOrEqual(1)
    expect(rt.state()).toMatchObject({ stage: { index: 1, name: "stage1" }, sessions: { open: 0, started: 1 }, busy: null, lastEvolve: { sessions: 1 } })
  })
  it("does not evolve a conversation nobody answered, and keeps the lane going after a failure", async () => {
    const { rt, calls } = harness({ evolve: async () => { throw new Error("creader down") } })
    const empty = await rt.startSession()
    expect(rt.endSession(empty.id)).toEqual({ turns: 0, queued: false })
    const { id } = await rt.startSession(); await rt.turn(id, "hi"); rt.endSession(id)
    await rt.idle()
    expect(calls.evolve).toBe(0) // the fake threw before counting; the lane must still clear
    expect(rt.state().lastError).toMatch(/evolve: creader down/)
    expect(rt.state().busy).toBeNull()
  })
})

describe("the story pool — pre-generated, newest run first, each story served once", () => {
  it("serves unserved accepted stories newest-run-first, translates once and caches it in the file, persists what was served", async () => {
    const { rt, dirs, calls } = harness({}, [{ run: "a-old", accepted: true }, { run: "a-old", accepted: false }, { run: "b-new", accepted: true }])
    const first = await rt.nextStory()
    expect(first).toMatchObject({ id: "b-new/2", en: "story b-new 2", zh: "zh(story b-new 2)", signal: "sig2", ground: "7 Leaves", breaks: "self" })
    expect(JSON.parse(readFileSync(join(dirs.stories, "b-new", "2.json"), "utf8")).zh).toBe("zh(story b-new 2)")
    const second = await rt.nextStory()
    expect(second?.id).toBe("a-old/0")
    expect(await rt.nextStory()).toBeNull()
    expect(JSON.parse(readFileSync(join(dirs.stories, ".served.json"), "utf8"))).toEqual(["b-new/2", "a-old/0"])
    await rt.idle()
    expect(calls.stories.length).toBeGreaterThanOrEqual(1)
    expect(calls.stories[0]).toMatch(/^live-/)
    expect(rt.state().stories).toEqual({ ready: 0, served: 2 })
    expect(readdirSync(dirs.sessions)).toEqual([])
  })
  it("a restart remembers what was served", async () => {
    const { rt, dirs } = harness({}, [{ run: "r", accepted: true }])
    await rt.nextStory()
    const again = new PersonaRuntime({ ...(rt as unknown as { deps: RuntimeDeps }).deps }, { character: "Kevin", model: "fake", dirs, minPool: 0 })
    expect(await again.nextStory()).toBeNull()
  })
})

describe("state reads the visitor graph for the process-evidence panel", () => {
  it("counts visitor-born nodes and names the signals that became his", async () => {
    const { rt, dirs } = harness()
    mkdirSync(dirs.graph, { recursive: true })
    writeFileSync(join(dirs.graph, "visitors.json"), JSON.stringify({
      entities: [{ key: "kevin nguyen archetype", name: "Kevin Nguyen (archetype)" }, { key: "yelp", name: "Yelp" }, { key: "jing an temple", name: "Jing'an Temple" }],
      relations: [{ source: "yelp", target: "kevin nguyen archetype", type: "signifier_of" }, { source: "jing an temple", target: "yelp", type: "located_in" }],
    }))
    expect(rt.state().graph).toEqual({ nodes: 2, signals: ["Yelp"] })
  })
})
