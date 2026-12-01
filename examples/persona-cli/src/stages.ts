/**
 * @input  stages.json (authored arc) and the interaction count (number of conversations so far).
 * @output currentStage(), releasedTitles(): which [hidden] notes are now [told]; stagePlan(): the
 *         retitles and additions to apply at a transition. Pure.
 * @pos    persona-cli — M3. The private layer evolves on the author's schedule, not by whichever
 *         visitor pushed hardest. Code moves notes; it never invents them.
 */
import { z } from "zod"

export const StageTableSchema = z.object({
  stages: z.array(z.object({
    at: z.number().int().min(0),
    name: z.string().max(80),
    released: z.array(z.string().max(200)),
    adds: z.array(z.object({ title: z.string().max(200), body: z.string().max(2000) })),
  })).min(1),
})
export type StageTable = z.infer<typeof StageTableSchema>
export type Stage = StageTable["stages"][number]

export const HIDDEN = "[hidden]"
export const TOLD = "[told]"

export function parseStageTable(raw: unknown): StageTable {
  const t = StageTableSchema.parse(raw)
  const ats = t.stages.map((s) => s.at)
  for (let i = 1; i < ats.length; i++) if (ats[i]! <= ats[i - 1]!) throw new Error("stages.json: `at` must strictly increase")
  if (ats[0] !== 0) throw new Error("stages.json: the first stage must start at 0")
  const seen = new Set<string>()
  for (const s of t.stages) for (const r of s.released) { if (seen.has(r)) throw new Error(`stages.json: "${r}" released twice`); seen.add(r) }
  return t
}

/** Interactions are counted; `scale` divides the thresholds so a simulation can walk the arc cheaply. */
export function currentStage(table: StageTable, interactions: number, scale = 1): { index: number; stage: Stage } {
  let index = 0
  for (let i = 0; i < table.stages.length; i++) if (interactions >= table.stages[i]!.at / scale) index = i
  return { index, stage: table.stages[index]! }
}

/** Every title released at or before the stage, in order. */
export function releasedTitles(table: StageTable, stageIndex: number): string[] {
  return table.stages.slice(0, stageIndex + 1).flatMap((s) => s.released)
}

export interface StagePlan { retitle: { from: string; to: string }[]; add: { title: string; body: string }[] }

/** What changes in the book when the arc reaches `stageIndex`: released secrets become [told], additions appear. */
export function stagePlan(table: StageTable, stageIndex: number): StagePlan {
  const retitle = releasedTitles(table, stageIndex).map((from) => ({ from, to: from.replace(HIDDEN, TOLD) }))
  const add = table.stages.slice(0, stageIndex + 1).flatMap((s) => s.adds)
  return { retitle, add }
}

export function toldTitle(hiddenTitle: string): string {
  return hiddenTitle.startsWith(HIDDEN) ? hiddenTitle.replace(HIDDEN, TOLD) : hiddenTitle
}
