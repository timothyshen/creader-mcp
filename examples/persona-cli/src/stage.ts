/**
 * @input  stages.json, sessions/*.jsonl (the interaction count), the seeded book.
 * @output `pnpm stage [--scale N] [--apply] [--include-simulated]`: prints the current stage; with
 *         --apply, retitles the released [hidden] notes to [told] and creates the stage's additions.
 *         Idempotent, two-way. `readStageState` / `applyStage` are the callable halves serve.ts uses.
 * @pos    persona-cli — M3. The only writer of the private layer after seeding, and it only moves
 *         what the author listed.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { arg, isMain } from "./cli-main.js"
import { CreaderRest } from "./creader-rest.js"
import { loadEnvFile } from "./providers.js"
import { currentStage, HIDDEN, parseStageTable, stagePlan, TOLD, type Stage, type StagePlan } from "./stages.js"

export interface StageState { interactions: number; sessions: number; scale: number; index: number; stage: Stage; plan: StagePlan }

/** Where the arc stands at today's count. Simulated conversations rehearse the arc; they only count when asked. */
export function readStageState({ includeSimulated, scale }: { includeSimulated: boolean; scale: number }): StageState {
  const table = parseStageTable(JSON.parse(readFileSync("stages.json", "utf8")))
  const files = existsSync("sessions") ? readdirSync("sessions").filter((f) => f.endsWith(".jsonl")) : []
  const isSimulated = (f: string) => { try { return JSON.parse(readFileSync(join("sessions", f), "utf8").split("\n")[0] ?? "{}").simulated === true } catch { return false } }
  const counted = includeSimulated ? files : files.filter((f) => !isSimulated(f))
  const { index, stage } = currentStage(table, counted.length, scale)
  return { interactions: counted.length, sessions: files.length, scale, index, stage, plan: stagePlan(table, index) }
}

/**
 * Makes the book match the arc, in both directions: released secrets become [told]; anything [told]
 * that the arc has not released (a rehearsal that counted, a table edit) goes back to [hidden].
 */
export async function applyStage(plan: StagePlan): Promise<void> {
  const state = JSON.parse(readFileSync(".persona-seed.json", "utf8")) as { bookId: string }
  const api = CreaderRest.fromEnv()
  type Note = { id: string; title: string }
  const notes = await api.call<Note[]>("GET", `/api/books/${state.bookId}/notes`)
  const releasedTo = new Set(plan.retitle.map((r) => r.to))
  for (const r of plan.retitle) {
    const hit = notes.find((n) => n.title === r.from)
    if (hit) { await api.call("PATCH", `/api/notes/${hit.id}`, { title: r.to }); console.error(`  told: ${r.to}`) }
  }
  for (const n of notes.filter((n) => n.title.startsWith(TOLD) && !releasedTo.has(n.title))) {
    await api.call("PATCH", `/api/notes/${n.id}`, { title: n.title.replace(TOLD, HIDDEN) }); console.error(`  hidden again: ${n.title.replace(TOLD, HIDDEN)}`)
  }
  for (const a of plan.add) {
    if (notes.some((n) => n.title === a.title || n.title === a.title.replace(HIDDEN, TOLD))) continue
    await api.call("POST", `/api/books/${state.bookId}/notes`, { title: a.title, content: a.body, noteType: "general" })
    console.error(`  added: ${a.title}`)
  }
}

async function main() {
  for (const f of (arg("env") ?? "").split(",").map((x) => x.trim()).filter(Boolean)) loadEnvFile(f)
  const s = readStageState({ includeSimulated: process.argv.includes("--include-simulated"), scale: Number(arg("scale") ?? 1) })
  console.log(`interactions ${s.interactions} of ${s.sessions} sessions (scale ${s.scale}) → stage ${s.index} "${s.stage.name}": told ${s.plan.retitle.length}, added ${s.plan.add.length}`)
  if (process.argv.includes("--apply")) await applyStage(s.plan)
}

if (isMain(import.meta.url)) main().catch((e) => {
  console.error(e.message ?? e)
  process.exit(1)
})
