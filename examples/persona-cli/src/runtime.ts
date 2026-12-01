/**
 * @input  Injected: the character's reply function, a translator, the evolve / stories / stage drivers,
 *         the opener list; the sessions/ stories/ graph/ dirs. No HTTP, no keys, no model ids here.
 * @output PersonaRuntime — startSession (the hail), turn, endSession (→ evolve → stage sync → story
 *         refill, one serial lane), nextStory (a pre-generated pool, each story served once), state
 *         (the process-evidence panel). Voice: startVoiceSession mints a Fish session with our
 *         opener; voiceTurn streams one reply for Fish's Custom LLM call, keyed by Fish's session_id,
 *         logging what was heard and what was said (an interrupted reply is logged as far as it got).
 *         sweep() ends sessions nobody touched for a while, so a walked-off visitor still evolves.
 *         Session files are the jsonl `chat` writes, so `evolve` and `stage` read them unchanged; a
 *         live session is never marked simulated.
 * @pos    persona-cli — M3 server brain. serve.ts wires it; router.ts fronts it; tests drive it with fakes.
 */
import type { ModelMessage } from "ai"
import { randomBytes } from "node:crypto"
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import type { KevinStream, KevinTurn } from "./converse.js"
import type { Graph } from "./graph-extract.js"
import type { ChatLine } from "./openai-compat.js"
import type { Opener, Why } from "./openers.js"
import { ARCHETYPE_KEY } from "./visitor-extract.js"

export interface RuntimeDeps {
  reply: (messages: ModelMessage[]) => Promise<KevinTurn>
  /** The voice path: a streamed reply in the voice-mode persona. */
  replyStream: (messages: ModelMessage[], signal?: AbortSignal) => KevinStream
  /** Mints a Fish session with our opener; absent when FISH_API_KEY is not configured. */
  mintVoice?: (o: { firstMessage: string; name: string; metadata: Record<string, unknown> }) => Promise<{ session_id: string } & Record<string, unknown>>
  translate: (text: string) => Promise<string | null>
  evolve: () => Promise<unknown>
  makeStories: (seed: string) => Promise<unknown>
  openers: () => Opener[]
  stage: { read: () => { index: number; name: string; interactions: number }; apply: () => Promise<void> }
}
export interface RuntimeOptions {
  character: string
  model: string
  /** Generate more stories when fewer than this many are unserved. */
  minPool?: number
  maxTurns?: number
  dirs?: { sessions: string; stories: string; graph: string }
}
export interface Hail { en: string; zh: string | null; why: Why | null }
export interface Turn { turn: number; reply: { en: string; zh: string | null }; flagged: string[]; ms: number }
export interface Story { id: string; en: string; zh: string | null; signal: string; ground: string; breaks: string }
export interface State {
  character: string; model: string
  stage: { index: number; name: string; interactions: number }
  sessions: { open: number; started: number }
  graph: { nodes: number; signals: string[] }
  stories: { ready: number; served: number }
  busy: string | null; lastEvolve: unknown; lastError: string | null
}
export class SessionError extends Error {
  constructor(public readonly code: "not_found" | "ended" | "empty" | "too_long" | "over" | "unconfigured", message: string) { super(message) }
}

interface Session {
  file: string; messages: ModelMessage[]; turns: number; ended: boolean; lastSeen: number
  /** Voice only: user lines already logged, and the user-line counts already answered (Fish retries once). */
  heard: number; answered: Set<number>; opener: string | null
}
/** Said when the model produced nothing: a voice loop cannot answer with silence. */
const EMPTY_REPLY = "Wait, say that again?"
const safeName = (id: string) => id.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 80)
interface StoryFile extends Story { file: string }
const MAX_TEXT = 600

export class PersonaRuntime {
  private readonly sessions = new Map<string, Session>()
  private readonly served: Set<string>
  private readonly zh = new Map<string, Promise<string | null>>()
  private lane: Promise<void> = Promise.resolve()
  private refillQueued = false
  private openerAt = 0
  private started = 0
  private appliedStage = -1
  private busy: string | null = null
  private lastEvolve: unknown = null
  private lastError: string | null = null
  private readonly dirs: { sessions: string; stories: string; graph: string }
  private readonly minPool: number
  private readonly maxTurns: number

  constructor(private readonly deps: RuntimeDeps, private readonly opts: RuntimeOptions) {
    this.dirs = opts.dirs ?? { sessions: "sessions", stories: "stories", graph: "graph" }
    this.minPool = opts.minPool ?? 3
    this.maxTurns = opts.maxTurns ?? 30
    mkdirSync(this.dirs.sessions, { recursive: true })
    mkdirSync(this.dirs.stories, { recursive: true })
    const servedPath = join(this.dirs.stories, ".served.json")
    this.served = new Set(existsSync(servedPath) ? (JSON.parse(readFileSync(servedPath, "utf8")) as string[]) : [])
  }

  /** Make the book match the arc at today's count before the first visitor, then keep the pool warm. */
  async init(): Promise<void> {
    await this.deps.stage.apply()
    this.appliedStage = this.deps.stage.read().index
    this.queueRefill()
  }

  private translate(text: string): Promise<string | null> {
    let p = this.zh.get(text)
    if (!p) { p = this.deps.translate(text); this.zh.set(text, p) }
    return p
  }

  async startSession(): Promise<{ id: string; hail: Hail }> {
    const openers = this.deps.openers()
    const opener = openers[this.openerAt++ % openers.length]!
    const id = `live-${new Date().toISOString().replace(/[:.]/g, "-")}-${randomBytes(2).toString("hex")}`
    const file = join(this.dirs.sessions, `${id}.jsonl`)
    const log = (row: unknown) => appendFileSync(file, JSON.stringify(row) + "\n")
    log({ type: "start", live: true, seed: "live", model: this.opts.model, character: this.opts.character })
    log({ type: "assistant", text: opener.line, opening: true })
    this.sessions.set(id, { file, messages: [{ role: "assistant", content: opener.line }], turns: 0, ended: false, lastSeen: Date.now(), heard: 0, answered: new Set(), opener: opener.line })
    this.started++
    return { id, hail: { en: opener.line, zh: await this.translate(opener.line), why: opener.why } }
  }

  /** Mints a Fish session whose opener is ours, and opens the jsonl under Fish's session_id. Returns Fish's token untouched. */
  async startVoiceSession(): Promise<Record<string, unknown>> {
    if (!this.deps.mintVoice) throw new SessionError("unconfigured", "FISH_API_KEY is not set on the persona server")
    const openers = this.deps.openers()
    const opener = openers[this.openerAt++ % openers.length]!
    const token = await this.deps.mintVoice({ firstMessage: opener.line, name: `${this.opts.character} · ${opener.line}`, metadata: { persona: this.opts.character, why: opener.why } })
    this.openVoice(token.session_id, opener.line, opener.why)
    return token
  }

  private openVoice(id: string, opener: string | null, why: Why | null = null): Session {
    const file = join(this.dirs.sessions, `voice-${safeName(id)}.jsonl`)
    const log = (row: unknown) => appendFileSync(file, JSON.stringify(row) + "\n")
    log({ type: "start", live: true, voice: true, fishSession: id, seed: "voice", model: this.opts.model, character: this.opts.character, ...(why ? { why } : {}) })
    if (opener) log({ type: "assistant", text: opener, opening: true })
    const s: Session = { file, messages: [], turns: 0, ended: false, lastSeen: Date.now(), heard: 0, answered: new Set(), opener }
    this.sessions.set(id, s)
    this.started++
    return s
  }

  /**
   * One reply for Fish's Custom LLM call. Fish sends the whole heard conversation each time; new user
   * lines are logged once, the reply is streamed through and logged when it ends (or as far as it got,
   * marked interrupted, when the visitor talks over him). A call with no user line yet asks for the opener.
   */
  async *voiceTurn(id: string, history: readonly ChatLine[], signal?: AbortSignal): AsyncGenerator<string> {
    let s = this.sessions.get(id)
    if (s?.ended) throw new SessionError("ended", "session is over")
    if (!s) s = this.openVoice(id, history.find((m) => m.role === "assistant")?.content ?? null)
    s.lastSeen = Date.now()
    const log = (row: unknown) => appendFileSync(s.file, JSON.stringify(row) + "\n")
    const users = history.filter((m) => m.role === "user")
    for (const u of users.slice(s.heard)) log({ type: "user", text: u.content.slice(0, 2000) })
    s.heard = Math.max(s.heard, users.length)
    if (!users.length) { const line = s.opener ?? this.deps.openers()[0]!.line; yield line; return }

    const turnKey = users.length
    const { textStream, final } = this.deps.replyStream(history.map((m) => ({ role: m.role, content: m.content })), signal)
    let said = ""
    let settled = false
    const record = (row: Record<string, unknown>) => {
      settled = true
      if (s.answered.has(turnKey)) return
      s.answered.add(turnKey)
      s.turns++
      log({ type: "assistant", ...row })
    }
    try {
      for await (const d of textStream) { said += d; yield d }
      const t = await final
      if (!t.reply) { record({ text: EMPTY_REPLY, fallback: true, ms: t.ms }); yield EMPTY_REPLY; return }
      record({ text: t.reply, ms: t.ms, usage: t.usage, checks: t.checks })
    } finally {
      s.lastSeen = Date.now()
      if (!settled && said.trim()) record({ text: said.trim(), interrupted: true })
    }
  }

  /** Ends every session idle for longer than `idleMs` — the visitor walked away without a goodbye. */
  sweep(idleMs: number, now = Date.now()): string[] {
    const stale = [...this.sessions.entries()].filter(([, s]) => now - s.lastSeen > idleMs).map(([id]) => id)
    for (const id of stale) this.endSession(id)
    return stale
  }

  async turn(id: string, raw: string): Promise<Turn> {
    const s = this.sessions.get(id)
    if (!s) throw new SessionError("not_found", "no such session")
    if (s.ended) throw new SessionError("ended", "session is over")
    const text = raw.trim()
    if (!text) throw new SessionError("empty", "say something")
    if (text.length > MAX_TEXT) throw new SessionError("too_long", `at most ${MAX_TEXT} characters`)
    if (s.turns >= this.maxTurns) throw new SessionError("over", "this conversation has gone on long enough")
    s.lastSeen = Date.now()
    const log = (row: unknown) => appendFileSync(s.file, JSON.stringify(row) + "\n")
    s.messages.push({ role: "user", content: text })
    log({ type: "user", text })
    const { reply, ms, usage, checks } = await this.deps.reply(s.messages)
    s.messages.push({ role: "assistant", content: reply })
    s.turns++
    log({ type: "assistant", text: reply, ms, usage, checks })
    const flagged = [checks.leaks.length && "leak", checks.taboo.length && "taboo", checks.groupSpeak.length && "group-speak", checks.eyeDialect.length && "dialect", checks.slang.length && "slang"].filter((x): x is string => Boolean(x))
    return { turn: s.turns, reply: { en: reply, zh: await this.translate(reply) }, flagged, ms }
  }

  /** Closes the conversation and folds it into the world on the serial lane: evolve → stage → refill. */
  endSession(id: string): { turns: number; queued: boolean } {
    const s = this.sessions.get(id)
    if (!s) throw new SessionError("not_found", "no such session")
    s.ended = true
    this.sessions.delete(id)
    const queued = s.turns > 0
    if (queued) {
      this.enqueue("evolve", async () => {
        this.busy = "evolving"
        this.lastEvolve = await this.deps.evolve()
        const stage = this.deps.stage.read()
        if (stage.index !== this.appliedStage) { this.busy = "stage"; await this.deps.stage.apply(); this.appliedStage = stage.index }
      })
      this.queueRefill()
    }
    return { turns: s.turns, queued }
  }

  private enqueue(label: string, job: () => Promise<void>): void {
    this.lane = this.lane.then(job).catch((e) => { this.lastError = `${label}: ${(e as Error).message.slice(0, 200)}` }).finally(() => { this.busy = null })
  }

  private queueRefill(): void {
    if (this.refillQueued) return
    this.refillQueued = true
    this.enqueue("stories", async () => {
      this.refillQueued = false
      if (this.unserved().length >= this.minPool) return
      this.busy = "stories"
      await this.deps.makeStories(`live-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}`)
    })
  }

  /** Every accepted story on disk, newest run first, then by index. */
  private scanStories(): StoryFile[] {
    const dir = this.dirs.stories
    if (!existsSync(dir)) return []
    const runs = readdirSync(dir).filter((d) => !d.startsWith(".") && statSync(join(dir, d)).isDirectory())
      .sort((a, b) => statSync(join(dir, b)).mtimeMs - statSync(join(dir, a)).mtimeMs || b.localeCompare(a))
    const out: StoryFile[] = []
    for (const run of runs) {
      for (const f of readdirSync(join(dir, run)).filter((x) => /^\d+\.json$/.test(x)).sort((a, b) => Number.parseInt(a, 10) - Number.parseInt(b, 10))) {
        const file = join(dir, run, f)
        const r = JSON.parse(readFileSync(file, "utf8")) as { zh?: string; seed: { signal: { name: string }; ground: { name: string }; triple: { collides: string } }; accepted: { story: string } | null }
        if (!r.accepted) continue
        out.push({ id: `${run}/${f.replace(/\.json$/, "")}`, file, en: r.accepted.story, zh: r.zh ?? null, signal: r.seed.signal.name, ground: r.seed.ground.name, breaks: r.seed.triple.collides })
      }
    }
    return out
  }

  private unserved(): StoryFile[] { return this.scanStories().filter((s) => !this.served.has(s.id)) }

  async nextStory(): Promise<Story | null> {
    const pool = this.unserved()
    const s = pool[0]
    if (pool.length - 1 < this.minPool) this.queueRefill()
    if (!s) return null
    this.served.add(s.id)
    writeFileSync(join(this.dirs.stories, ".served.json"), JSON.stringify([...this.served], null, 2))
    let zh = s.zh
    if (!zh) {
      zh = await this.translate(s.en)
      if (zh) { const r = JSON.parse(readFileSync(s.file, "utf8")) as Record<string, unknown>; writeFileSync(s.file, JSON.stringify({ ...r, zh }, null, 2)) }
    }
    const { file: _file, ...story } = s
    return { ...story, zh }
  }

  state(): State {
    const stage = this.deps.stage.read()
    const vp = join(this.dirs.graph, "visitors.json")
    const visitors: Graph = existsSync(vp) ? (JSON.parse(readFileSync(vp, "utf8")) as Graph) : { entities: [], relations: [] }
    const names = new Map(visitors.entities.map((e) => [e.key, e.name]))
    const signals = visitors.relations.filter((r) => r.type === "signifier_of" && r.target === ARCHETYPE_KEY).map((r) => names.get(r.source) ?? r.source)
    const all = this.scanStories()
    return {
      character: this.opts.character, model: this.opts.model, stage,
      sessions: { open: this.sessions.size, started: this.started },
      graph: { nodes: visitors.entities.filter((e) => e.key !== ARCHETYPE_KEY).length, signals },
      stories: { ready: all.filter((s) => !this.served.has(s.id)).length, served: all.filter((s) => this.served.has(s.id)).length },
      busy: this.busy, lastEvolve: this.lastEvolve, lastError: this.lastError,
    }
  }

  /** For tests and a clean shutdown: resolves when the lane is idle. */
  idle(): Promise<void> { return this.lane }
}
