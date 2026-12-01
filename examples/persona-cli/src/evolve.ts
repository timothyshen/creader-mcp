/**
 * @input  sessions/*.jsonl (conversations), graph/evolved.json (what was already folded in), the
 *         seeded book, env keys.
 * @output `pnpm evolve [--env a,b] [--dry]`: new conversations → extraction with the visitor rules →
 *         graph/visitors/<session>.json → graph/visitors.json (merged) → the book, plus
 *         `signifier_of` links from visitor-born signals to the archetype note.
 * @pos    persona-cli — M3. The public layer grows from what people say to him; provenance is the
 *         session id, so any conversation can be rolled back as a unit.
 */
import { generateObject } from "ai"
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { applyLoadPlan } from "./book-writer.js"
import { arg, isMain } from "./cli-main.js"
import { CreaderRest } from "./creader-rest.js"
import { ExtractionSchema, mergeExtractions, type Extraction, type Graph } from "./graph-extract.js"
import { planLoad } from "./graph-load.js"
import { loadEnvFile, resolveModel } from "./providers.js"
import { ARCHETYPE_KEY, triageVisitorExtraction, VISITOR_EXTRACT_SYSTEM } from "./visitor-extract.js"

const EXTRACT_MODEL = "gpt-5.6-luna"

export function transcriptOf(jsonl: string): string {
  const lines: string[] = []
  for (const raw of jsonl.split("\n").filter(Boolean)) {
    const row = JSON.parse(raw) as { type: string; text?: string }
    if (row.type === "user" && row.text) lines.push(`Visitor: ${row.text}`)
    if (row.type === "assistant" && row.text) lines.push(`Kevin: ${row.text}`)
  }
  return lines.join("\n")
}

/**
 * `--rollback <session-prefix>`: undo what matching conversations added — their rows leave the book
 * (relations first), their per-session files go, the merged visitor graph is rebuilt. Rows that the
 * source graph also owns are kept (only their bodies were touched).
 */
async function rollback(prefix: string): Promise<void> {
  const { planLoad } = await import("./graph-load.js")
  const dir = join("graph", "visitors")
  const files = existsSync(dir) ? readdirSync(dir).filter((f) => f.startsWith(`visitor_${prefix}`)) : []
  if (!files.length) { console.log(`nothing to roll back for ${prefix}`); return }
  const base = JSON.parse(readFileSync(join("graph", "graph.json"), "utf8")) as Graph
  const baseKeys = new Set(base.entities.map((e) => e.key))
  const parts = files.map((f) => JSON.parse(readFileSync(join(dir, f), "utf8")) as { source: string; kept: Extraction })
  const doomed = mergeExtractions(parts.map((p) => ({ source: p.source, extraction: p.kept })))
  const plan = planLoad(doomed, new Set(doomed.entities.map((e) => e.key).filter((k) => k !== ARCHETYPE_KEY && !baseKeys.has(k))))
  const state = JSON.parse(readFileSync(".persona-seed.json", "utf8")) as { bookId: string }
  const api = CreaderRest.fromEnv()
  type Row = { id: string; name?: string; title?: string }
  type Rel = { id: string; sourceId: string; targetId: string }
  const b = state.bookId
  const rows = {
    location: await api.call<Row[]>("GET", `/api/books/${b}/locations`),
    event: await api.call<Row[]>("GET", `/api/books/${b}/timeline-events`),
    note: await api.call<Row[]>("GET", `/api/books/${b}/notes`),
  }
  const rels = await api.call<Rel[]>("GET", `/api/books/${b}/semantic-relations`)
  const paths = { location: "/api/locations", event: "/api/timeline-events", note: "/api/notes" } as const
  let deleted = 0, relsDeleted = 0, retired = 0
  // Deleting needs the key's `delete` scope. Without it, rows are renamed `[retired] …` instead: every
  // reader here keys on title prefixes, so a retired row is invisible to prompts and samplers.
  let canDelete = true
  const retire = async (kind: keyof typeof paths, hit: Row) => {
    const name = `[retired] ${(hit.name ?? hit.title ?? "").replace(/^\[retired\] /, "")}`.slice(0, 190)
    await api.call("PATCH", `${paths[kind]}/${hit.id}`, kind === "note" ? { title: name } : kind === "location" ? { name } : { title: name })
    retired++
  }
  for (const row of plan.rows) {
    const hit = rows[row.kind].find((r) => (r.name ?? r.title) === row.name)
    if (!hit) continue
    if (canDelete) {
      try {
        for (const r of rels.filter((x) => x.sourceId === hit.id || x.targetId === hit.id)) { await api.call("DELETE", `/api/semantic-relations/${r.id}`); relsDeleted++ }
        await api.call("DELETE", `${paths[row.kind]}/${hit.id}`)
        deleted++
        continue
      } catch (e) {
        if (!/'delete' scope/.test((e as Error).message)) throw e
        canDelete = false
        console.error("  the API key lacks the delete scope; retiring rows by name instead")
      }
    }
    await retire(row.kind, hit)
  }
  for (const f of files) rmSync(join(dir, f))
  // The sessions stay listed as consumed: a rolled-back conversation must not be folded in again by the next run.
  const remaining = readdirSync(dir).filter((x) => x.endsWith(".json")).map((x) => JSON.parse(readFileSync(join(dir, x), "utf8")) as { source: string; kept: Extraction })
  const stub = { type: "concept" as const, name: "Kevin Nguyen (archetype)", aliases: [], role: "context" as const, description: "stub for linking", evidence: "" }
  writeFileSync(join("graph", "visitors.json"), JSON.stringify(mergeExtractions(remaining.map((a) => ({ source: a.source, extraction: { entities: [...a.kept.entities, stub], relations: a.kept.relations } }))), null, 2))
  console.log(JSON.stringify({ rolledBack: prefix, sessions: files.length, rowsDeleted: deleted, rowsRetired: retired, relationsDeleted: relsDeleted, keptBecauseInSourceGraph: plan.rows.length - deleted - retired }))
}

export interface EvolveSummary { sessions: number; nodes: number; dropped: number; dry?: true; created?: number; updated?: number; linkedToArchetype?: number }

/** Folds every conversation not yet folded into the visitor graph and (unless dry) the book. */
export async function evolveAll({ dry }: { dry: boolean }): Promise<EvolveSummary> {
  mkdirSync(join("graph", "visitors"), { recursive: true })
  const evolvedPath = join("graph", "evolved.json")
  const evolved = new Set<string>(existsSync(evolvedPath) ? (JSON.parse(readFileSync(evolvedPath, "utf8")) as string[]) : [])
  const sessions = existsSync("sessions") ? readdirSync("sessions").filter((f) => f.endsWith(".jsonl")).sort() : []
  const fresh = sessions.filter((f) => !evolved.has(f))
  const model = fresh.length ? resolveModel(EXTRACT_MODEL) : null
  const parts: { source: string; extraction: Extraction }[] = []
  let droppedTotal = 0
  for (const f of fresh) {
    const transcript = transcriptOf(readFileSync(join("sessions", f), "utf8"))
    if (transcript.split("\n").length < 3) { evolved.add(f); continue }
    const r = await generateObject({ model: model!, schema: ExtractionSchema, system: VISITOR_EXTRACT_SYSTEM, prompt: transcript })
    const { kept, dropped } = triageVisitorExtraction(r.object, transcript)
    droppedTotal += dropped.length
    const source = `visitor:${f.replace(/\.jsonl$/, "")}`
    writeFileSync(join("graph", "visitors", `${source.replace(/[:]/g, "_")}.json`), JSON.stringify({ source, kept, dropped }, null, 2))
    parts.push({ source, extraction: kept })
    console.error(`  ${f}: +${kept.entities.length} (${kept.entities.map((e) => `${e.type}:${e.name}`).join(", ") || "nothing"})${dropped.length ? ` · dropped ${dropped.length}` : ""}`)
    evolved.add(f)
  }
  // Rebuild the visitor graph from every folded session so a rollback is a file delete plus a rerun.
  const all = readdirSync(join("graph", "visitors")).filter((x) => x.endsWith(".json")).map((x) => JSON.parse(readFileSync(join("graph", "visitors", x), "utf8")) as { source: string; kept: Extraction })
  // A stub archetype entity rides along so the `signifier_of` links survive the merge; it is never loaded.
  const stub = { type: "concept" as const, name: "Kevin Nguyen (archetype)", aliases: [], role: "context" as const, description: "stub for linking", evidence: "" }
  const visitors: Graph = mergeExtractions(all.map((a) => ({ source: a.source, extraction: { entities: [...a.kept.entities, stub], relations: a.kept.relations } })))
  writeFileSync(join("graph", "visitors.json"), JSON.stringify(visitors, null, 2))
  if (dry) { writeFileSync(evolvedPath, JSON.stringify([...evolved], null, 2)); return { sessions: fresh.length, nodes: visitors.entities.length, dropped: droppedTotal, dry: true } }

  const state = JSON.parse(readFileSync(".persona-seed.json", "utf8")) as { bookId: string }
  const api = CreaderRest.fromEnv()
  const plan = planLoad(visitors, new Set(visitors.entities.map((e) => e.key).filter((k) => k !== ARCHETYPE_KEY)))
  const res = await applyLoadPlan(api, state.bookId, plan)
  // Visitor-born signals hang off the archetype note that `ingest load` created.
  type Note = { id: string; title: string }
  type Rel = { sourceId: string; targetId: string; type: string }
  const notes = await api.call<Note[]>("GET", `/api/books/${state.bookId}/notes`)
  const arche = notes.find((n) => n.title === "[concept] Kevin Nguyen (archetype)")
  let linked = 0
  if (arche) {
    const rels = await api.call<Rel[]>("GET", `/api/books/${state.bookId}/semantic-relations`)
    for (const r of visitors.relations.filter((x) => x.type === "signifier_of" && x.target === ARCHETYPE_KEY)) {
      const s = res.ids.get(r.source)
      if (!s || rels.some((x) => x.sourceId === s.id && x.targetId === arche.id)) continue
      await api.call("POST", `/api/books/${state.bookId}/semantic-relations`, { sourceId: s.id, sourceType: s.kind, targetId: arche.id, targetType: "note", type: "signifier_of", description: r.evidence.map((q) => `[${q.source}] "${q.quote}"`).join("\n") })
      linked++
    }
  }
  writeFileSync(evolvedPath, JSON.stringify([...evolved], null, 2))
  return { sessions: fresh.length, nodes: visitors.entities.length, created: res.created, updated: res.updated, linkedToArchetype: linked, dropped: droppedTotal }
}

async function main() {
  for (const f of (arg("env") ?? "").split(",").map((x) => x.trim()).filter(Boolean)) loadEnvFile(f)
  if (arg("rollback")) { await rollback(arg("rollback")!); return }
  console.log(JSON.stringify(await evolveAll({ dry: process.argv.includes("--dry") })))
}

if (isMain(import.meta.url)) main().catch((e) => {
  console.error(e.message ?? e)
  process.exit(1)
})
