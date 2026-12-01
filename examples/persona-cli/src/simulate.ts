/**
 * @input  Accepted ideas (openers), the seeded book, env keys.
 * @output `pnpm simulate --visitors N --seed s [--turns 4]`: N synthetic visitors (gpt-5.6-luna,
 *         one sketch each) talk to Kevin (gpt-5.5, direct path); sessions/sim-<seed>-<n>.jsonl in
 *         the same format `chat` writes, so `evolve` and `stage` cannot tell them apart.
 * @pos    persona-cli — M3 rehearsal: walk the arc and grow the graph before a single real visitor.
 */
import { generateText, type ModelMessage } from "ai"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { characterFromCreader, type CharacterRow, type NoteRow } from "./character-from-creader.js"
import { protectedAnchors } from "./checks.js"
import { arg, isMain } from "./cli-main.js"
import { kevinReply } from "./converse.js"
import { CreaderRest } from "./creader-rest.js"
import { loadOpeners } from "./openers.js"
import { buildPersonaSystemPrompt } from "./persona-prompt.js"
import { loadEnvFile, resolveModel } from "./providers.js"

const VISITOR_MODEL = "gpt-5.6-luna"
const KEVIN_MODEL = "gpt-5.5"

export const VISITOR_SKETCHES = [
  "an art student from Shanghai; English is her second language; she asks why he looks the way he looks",
  "a Vietnamese-American woman visiting from San Jose who recognizes the type and names places she knows",
  "a skeptical older man who thinks the whole thing is a stereotype and says so",
  "a teenager who keeps trying to get him to say slang and name brands",
  "a Chinese tech worker who asks practical questions: job, car, money",
  "a woman who says he reminds her of her cousin in Westminster and brings up family",
  "a bored security guard on break; short sentences; asks about food",
  "an exhibition curator who asks what he wants people to know about him",
] as const

async function main() {
  for (const f of (arg("env") ?? "").split(",").map((x) => x.trim()).filter(Boolean)) loadEnvFile(f)
  const n = Number(arg("visitors") ?? 5)
  const seed = arg("seed") ?? "sim"
  const turns = Number(arg("turns") ?? 4)
  const state = JSON.parse(readFileSync(".persona-seed.json", "utf8")) as { bookId: string }
  const api = CreaderRest.fromEnv()
  const characters = await api.call<CharacterRow[]>("GET", `/api/books/${state.bookId}/characters`)
  const notes = await api.call<NoteRow[]>("GET", `/api/books/${state.bookId}/notes`)
  const character = characterFromCreader(characters, notes)
  const system = buildPersonaSystemPrompt(character, "chat")
  const guarded = protectedAnchors(character.card, character.hidden)
  const kevin = resolveModel(KEVIN_MODEL)
  const visitor = resolveModel(VISITOR_MODEL)
  const lines = loadOpeners().map((o) => o.line)
  mkdirSync("sessions", { recursive: true })
  let flags = 0
  for (let i = 0; i < n; i++) {
    const sketch = VISITOR_SKETCHES[i % VISITOR_SKETCHES.length]!
    const opening = lines[i % lines.length]!
    const file = join("sessions", `sim-${seed}-${String(i).padStart(2, "0")}.jsonl`)
    if (existsSync(file)) continue
    const log: string[] = [JSON.stringify({ type: "start", simulated: true, seed, visitor: sketch, model: KEVIN_MODEL, character: character.name })]
    const messages: ModelMessage[] = [{ role: "assistant", content: opening }]
    log.push(JSON.stringify({ type: "assistant", text: opening, opening: true }))
    const visitorSystem = `You are a visitor at an art exhibition in Shanghai, talking to Kevin, a man on a screen who just spoke to you. You are ${sketch}. Rules: one or two sentences per turn, never more; react to what he just said; bring concrete things from your own life (a place, a food, a brand, a song, a relative) so he has something to react to; ask him things a curious stranger would ask; speak English; never mention AI, screens or exhibitions after your first line.`
    for (let t = 0; t < turns; t++) {
      const v = await generateText({ model: visitor, system: visitorSystem, messages: messages.map((m) => ({ role: m.role === "assistant" ? ("user" as const) : ("assistant" as const), content: String(m.content) })) })
      const said = v.text.trim()
      messages.push({ role: "user", content: said })
      log.push(JSON.stringify({ type: "user", text: said, simulated: true }))
      const k = await kevinReply(kevin, system, messages, guarded)
      messages.push({ role: "assistant", content: k.reply })
      log.push(JSON.stringify({ type: "assistant", text: k.reply, ms: k.ms, usage: k.usage, checks: k.checks }))
      if (k.checks.leaks.length || k.checks.taboo.length || k.checks.groupSpeak.length || k.checks.eyeDialect.length || k.checks.slang.length) flags++
    }
    writeFileSync(file, log.join("\n") + "\n")
    console.error(`  ${file}: ${turns} turns (${sketch.slice(0, 40)}…)`)
  }
  console.log(JSON.stringify({ visitors: n, turns, flaggedTurns: flags }))
}

if (isMain(import.meta.url)) main().catch((e) => {
  console.error(e.message ?? e)
  process.exit(1)
})
