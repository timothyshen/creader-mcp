import { describe, expect, it } from "vitest"
import type { Extraction } from "../src/graph-extract.js"
import { triageVisitorExtraction } from "../src/visitor-extract.js"

const transcript = "Visitor: You look like my cousin Minh in Westminster, he drinks that Sharetea on Bolsa every night.\nKevin: Sharetea's fine. Bolsa after nine is where everybody ends up anyway.\nVisitor: My uncle calls guys like you fuckboys, no offense."
const x: Extraction = {
  entities: [
    { type: "person", name: "Minh", aliases: [], role: "context", description: "the visitor's cousin", evidence: "my cousin Minh in Westminster" },
    { type: "signifier", name: "Sharetea on Bolsa", aliases: ["Sharetea"], role: "signal", description: "boba shop", evidence: "he drinks that Sharetea on Bolsa every night" },
    { type: "place", name: "Bolsa after nine", aliases: [], role: "context", description: "where everybody ends up", evidence: "Bolsa after nine is where everybody ends up anyway" },
    { type: "concept", name: "fuckboys", aliases: [], role: "counter", description: "label", evidence: "My uncle calls guys like you fuckboys" },
    { type: "signifier", name: "invented thing", aliases: [], role: "signal", description: "", evidence: "nobody said this sentence" },
  ],
  relations: [{ source: "Sharetea on Bolsa", target: "Minh", type: "attributed_to", evidence: "he drinks that Sharetea on Bolsa every night" }],
}

describe("automatic triage of what visitors say", () => {
  const { kept, dropped } = triageVisitorExtraction(x, transcript)
  it("never stores a person, drops the label, drops the unanchored, keeps the place and the shop", () => {
    expect(kept.entities.map((e) => e.name)).toEqual(["Sharetea on Bolsa", "Bolsa after nine"])
    expect(dropped.join(" | ")).toMatch(/person "Minh"/)
    expect(dropped.join(" | ")).toMatch(/blocked "fuckboys"/)
    expect(dropped.join(" | ")).toMatch(/not anchored/)
  })
  it("drops relations to dropped nodes and links every signal to the archetype", () => {
    expect(kept.relations.some((r) => r.target === "Minh")).toBe(false)
    expect(kept.relations.some((r) => r.source === "Sharetea on Bolsa" && r.type === "signifier_of" && r.target === "Kevin Nguyen (archetype)")).toBe(true)
  })
  it("caps a conversation's contribution", () => {
    const many: Extraction = { entities: Array.from({ length: 8 }, (_, i) => ({ type: "signifier" as const, name: `thing ${i}`, aliases: [], role: "signal" as const, description: "", evidence: `Bolsa after nine is where everybody ends up anyway` })), relations: [] }
    expect(triageVisitorExtraction(many, transcript, 5).kept.entities).toHaveLength(5)
  })
})
