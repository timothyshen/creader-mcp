import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { BENCH_IDEA } from "../src/fixture/westbund.js"
import { loadOpeners } from "../src/openers.js"

let dir: string
afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }) })

const idea = (line: string, accepted = true, triple: unknown = { want: { text: "w" }, belief: { text: "b" }, self: { text: "s" }, collides: "want" }) =>
  JSON.stringify({ triple, accepted: accepted ? { idea: { title: "t", openingLine: line } } : null, attempts: [] })

describe("loadOpeners — the hail comes from accepted ideas, with the triple behind it", () => {
  it("falls back to the authored bench line when there are no ideas", () => {
    dir = mkdtempSync(join(tmpdir(), "openers-"))
    const o = loadOpeners(join(dir, "none"))
    expect(o).toHaveLength(1)
    expect(o[0]!.line).toBe(BENCH_IDEA.openingLine)
    expect(o[0]!.why?.breaks).toBe("self")
  })
  it("reads accepted ideas only, newest run first, skipping dot-prefixed runs (a parked stale card)", () => {
    dir = mkdtempSync(join(tmpdir(), "openers-"))
    for (const [run, lines, age] of [["old", ["A", "B"], 2000], ["new", ["C"], 0], [".old-cantonese", ["STALE"], 0]] as const) {
      mkdirSync(join(dir, run))
      lines.forEach((l, i) => writeFileSync(join(dir, run, `${i}.json`), idea(l, l !== "B")))
      const t = (Date.now() - age * 1000) / 1000
      utimesSync(join(dir, run), t, t)
    }
    const o = loadOpeners(dir)
    expect(o.map((x) => x.line)).toEqual(["C", "A"])
    expect(o[0]!.why).toEqual({ want: "w", belief: "b", self: "s", breaks: "want" })
  })
})
