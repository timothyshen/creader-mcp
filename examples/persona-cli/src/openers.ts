/**
 * @input  ideas/<seed>/<n>.json (accepted ideas with the triple they came from); BENCH_IDEA as fallback.
 * @output loadOpeners(dir): the lines the character may open with, newest idea run first, each with
 *         the triple behind it — the "why he said that" the screen shows. Dot-prefixed dirs are skipped
 *         (park a stale run as ideas/.old-<name>).
 * @pos    persona-cli — shared by simulate (rehearsal) and the server (the live hail).
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { join } from "node:path"
import { BENCH_IDEA } from "./fixture/westbund.js"

export interface Why { want: string; belief: string; self: string; breaks: string }
export interface Opener { line: string; why: Why | null }

const text = (v: unknown): string => (typeof v === "string" ? v : v && typeof v === "object" && "text" in v ? String((v as { text: unknown }).text) : "")

export function loadOpeners(dir = "ideas"): Opener[] {
  const fallback: Opener = { line: BENCH_IDEA.openingLine, why: { want: BENCH_IDEA.want, belief: BENCH_IDEA.belief, self: BENCH_IDEA.self, breaks: BENCH_IDEA.collides } }
  if (!existsSync(dir)) return [fallback]
  const runs = readdirSync(dir)
    .filter((d) => !d.startsWith(".") && statSync(join(dir, d)).isDirectory())
    .sort((a, b) => statSync(join(dir, b)).mtimeMs - statSync(join(dir, a)).mtimeMs || a.localeCompare(b))
  const out: Opener[] = []
  for (const run of runs) {
    const p = join(dir, run)
    for (const f of readdirSync(p).filter((x) => /^\d+\.json$/.test(x)).sort((a, b) => Number.parseInt(a, 10) - Number.parseInt(b, 10))) {
      const r = JSON.parse(readFileSync(join(p, f), "utf8")) as { triple?: Record<string, unknown> | null; accepted: { idea: { openingLine: string } } | null }
      if (!r.accepted) continue
      const t = r.triple
      out.push({ line: r.accepted.idea.openingLine, why: t ? { want: text(t.want), belief: text(t.belief), self: text(t.self), breaks: String(t.collides ?? "") } : null })
    }
  }
  return out.length ? out : [fallback]
}
