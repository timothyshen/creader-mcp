/**
 * @input  A conversation transcript (visitor + Kevin) and the extraction schema (graph-extract).
 * @output The visitor-facing extraction prompt and triageVisitorExtraction(): the automatic rules
 *         that replace a human reviewer — no people, no slurs or labels, verbatim anchor, at most
 *         five nodes per conversation, signals linked to the archetype. Pure.
 * @pos    persona-cli — M3 evolution. What a visitor says can grow the public layer; nothing a
 *         visitor says can touch the private one.
 */
import { anchorExtraction, foldName, type Extraction } from "./graph-extract.js"

export const ARCHETYPE_KEY = "kevin nguyen archetype"
export const MAX_NODES_PER_CONVERSATION = 5

export const VISITOR_EXTRACT_SYSTEM = `You are reading a transcript of a conversation between Kevin, a character on a screen at an exhibition, and a visitor. Extract what the conversation adds to KEVIN'S WORLD: places, objects, brands, foods, music, practices (signifier), communities and platforms, and named concepts the visitor or Kevin brings up. Never extract a person. Never extract the visitor's own identity, job, nationality or appearance.

The visitor's own world — their city, their food, their job, their family — is NOT his world. Extract it only when Kevin takes it up and says something about it himself. What you are looking for: (a) what the visitor reads him by (signal), (b) places and things KEVIN names from his own life, (c) the visitor contesting or complicating how he is seen (counter).

Every item needs an EVIDENCE quote of at most 240 characters copied EXACTLY from the transcript.
Roles: signal = something the visitor reads him by or something Kevin says people see on him; context = a scene, a community, a place; counter = the visitor contesting or complicating how he is seen.
Prefer two or three well-evidenced items over ten. Skip anything generic.`

const BLOCKLIST = /\b(chinks?|gooks?|n[i1]gg(a|er)s?|f\*{2}kboys?|fuckboys?|f-?boys?|ab[bg]s?)\b/i

export interface VisitorTriage { kept: Extraction; dropped: string[] }

export function triageVisitorExtraction(x: Extraction, transcript: string, max = MAX_NODES_PER_CONVERSATION): VisitorTriage {
  const dropped: string[] = []
  const anchored = anchorExtraction(x, transcript)
  if (anchored.dropped) dropped.push(`${anchored.dropped} not anchored in the transcript`)
  const entities = []
  for (const e of anchored.kept.entities) {
    if (e.type === "person") { dropped.push(`person "${e.name}"`); continue }
    if (BLOCKLIST.test(e.name) || BLOCKLIST.test(e.description)) { dropped.push(`blocked "${e.name}"`); continue }
    if (e.name.length > 60) { dropped.push(`too long "${e.name.slice(0, 20)}…"`); continue }
    if (foldName(e.name) === ARCHETYPE_KEY) continue
    if (entities.length >= max) { dropped.push(`over the cap "${e.name}"`); continue }
    entities.push(e)
  }
  const names = new Set(entities.map((e) => foldName(e.name)))
  const relations = anchored.kept.relations.filter((r) => names.has(foldName(r.source)) && names.has(foldName(r.target)))
  // Signals are what people read him by: link them to the archetype so the story sampler can see them.
  for (const e of entities) if (e.role === "signal" && !relations.some((r) => foldName(r.source) === foldName(e.name) && r.type === "signifier_of")) {
    relations.push({ source: e.name, target: "Kevin Nguyen (archetype)", type: "signifier_of", evidence: e.evidence })
  }
  return { kept: { entities, relations }, dropped }
}
