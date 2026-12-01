/**
 * @input  A LoadPlan (graph-load) and a CreaderRest client for one book.
 * @output applyLoadPlan(): idempotent upsert of the plan's rows and relations into the book.
 *         Shared by `ingest load` (the source graph) and `evolve` (visitor-born nodes).
 * @pos    persona-cli — the one place rows are written; provenance rides in the bodies.
 */
import type { CreaderRest } from "./creader-rest.js"
import type { LoadPlan } from "./graph-load.js"

interface Row { id: string; name?: string; title?: string }
interface Rel { sourceId: string; targetId: string; type: string }
export type Kind = "location" | "event" | "note"

export async function applyLoadPlan(api: CreaderRest, bookId: string, plan: LoadPlan, log = (m: string) => console.error(m)): Promise<{ ids: Map<string, { id: string; kind: Kind }>; created: number; updated: number; relationsCreated: number }> {
  const b = bookId
  const existing = {
    location: await api.call<Row[]>("GET", `/api/books/${b}/locations`),
    event: await api.call<Row[]>("GET", `/api/books/${b}/timeline-events`),
    note: await api.call<Row[]>("GET", `/api/books/${b}/notes`),
  }
  const ids = new Map<string, { id: string; kind: Kind }>()
  let created = 0, updated = 0
  const label = (r: Row) => r.name ?? r.title ?? ""
  for (const row of plan.rows) {
    const hit = existing[row.kind].find((r) => label(r) === row.name)
    if (row.kind === "location") {
      const body = { name: row.name, description: row.body, type: row.locationType ?? "place", tags: row.roles }
      const id = hit ? (await api.call("PATCH", `/api/locations/${hit.id}`, body), hit.id) : (await api.call<Row>("POST", `/api/books/${b}/locations`, body)).id
      ids.set(row.key, { id, kind: "location" })
    } else if (row.kind === "event") {
      const year = Number((row.name + " " + row.body).match(/\b(19|20)\d{2}\b/)?.[0] ?? 0)
      const body = { title: row.name, description: row.body, eventType: "world", importance: "background", timestamp: year }
      const id = hit ? (await api.call("PATCH", `/api/timeline-events/${hit.id}`, body), hit.id) : (await api.call<Row>("POST", `/api/books/${b}/timeline-events`, body)).id
      ids.set(row.key, { id, kind: "event" })
    } else {
      const body = { title: row.name, content: row.body, noteType: row.noteType }
      const id = hit ? (await api.call("PATCH", `/api/notes/${hit.id}`, { content: row.body, noteType: row.noteType }), hit.id) : (await api.call<Row>("POST", `/api/books/${b}/notes`, body)).id
      ids.set(row.key, { id, kind: "note" })
    }
    hit ? updated++ : created++
    if ((created + updated) % 25 === 0) log(`  ${created + updated}/${plan.rows.length} rows`)
  }
  const rels = await api.call<Rel[]>("GET", `/api/books/${b}/semantic-relations`)
  let relationsCreated = 0
  for (const r of plan.relations) {
    const s = ids.get(r.sourceKey), t = ids.get(r.targetKey)
    if (!s || !t) continue
    if (rels.some((x) => x.sourceId === s.id && x.targetId === t.id && x.type === r.type)) continue
    await api.call("POST", `/api/books/${b}/semantic-relations`, { sourceId: s.id, sourceType: s.kind, targetId: t.id, targetType: t.kind, type: r.type, description: r.description })
    relationsCreated++
  }
  return { ids, created, updated, relationsCreated }
}
