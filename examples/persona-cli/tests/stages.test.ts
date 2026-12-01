import { describe, expect, it } from "vitest"
import { currentStage, parseStageTable, releasedTitles, stagePlan } from "../src/stages.js"
import { readFileSync } from "node:fs"

const table = parseStageTable(JSON.parse(readFileSync("stages.json", "utf8")))

describe("the arc — secrets are released by the author's count, never by a visitor", () => {
  it("starts at the door with nothing told and walks the stages by interaction count", () => {
    expect(currentStage(table, 0).stage.name).toBe("the door")
    expect(currentStage(table, 99).index).toBe(0)
    expect(currentStage(table, 100).index).toBe(1)
    expect(currentStage(table, 4999).index).toBe(3)
    expect(currentStage(table, 5000).index).toBe(4)
  })
  it("compresses thresholds for a simulation without changing the order", () => {
    expect(currentStage(table, 5, 100).index).toBe(2)
    expect(currentStage(table, 50, 100).index).toBe(4)
  })
  it("releases cumulatively and turns [hidden] into [told] in the plan", () => {
    expect(releasedTitles(table, 2)).toEqual(["[hidden] Dad: the drives", "[hidden] Grandma: Vietnamese"])
    const plan = stagePlan(table, 4)
    expect(plan.retitle.map((r) => r.to)).toContain("[told] Dennis: the Uber")
    expect(plan.add.map((a) => a.title)).toEqual(["[hidden] Tiffany: she knows he saw"])
  })
  it("refuses a table that releases the same secret twice or starts after zero", () => {
    expect(() => parseStageTable({ stages: [{ at: 0, name: "a", released: ["x"], adds: [] }, { at: 1, name: "b", released: ["x"], adds: [] }] })).toThrow(/twice/)
    expect(() => parseStageTable({ stages: [{ at: 5, name: "a", released: [], adds: [] }] })).toThrow(/start at 0/)
  })
})
