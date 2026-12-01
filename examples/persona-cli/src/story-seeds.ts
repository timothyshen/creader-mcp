/**
 * @input  graph.json (the merged, anchored graph) + its load selection, and the character's Mind
 *         (triple-sampler). A seed string.
 * @output sampleStorySeeds(): K story seeds, each = a private triple × one signal the crowd attached
 *         to the archetype × a place or event to stand on × sometimes a counter voice. Deterministic.
 *         Also the AI-tell lexical gate (aiTells) used on the written story.
 * @pos    persona-cli — M2 step 2a. Code decides what collides with what and where; the model only
 *         tells the story.
 */
import type { Graph, GraphEntity } from "./graph-extract.js"
import { sampleTriples, type Mind, type Triple, shuffle } from "./triple-sampler.js"

export interface SeedNode { key: string; name: string; type: string; quote: string }
export interface StorySeed { index: number; seed: string; triple: Triple; signal: SeedNode; ground: SeedNode; voice: SeedNode | null }

function fnv1a(s: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) }
  return h >>> 0
}
function mulberry32(a: number): () => number {
  return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
}

const ARCHE = "kevin nguyen archetype"

function node(e: GraphEntity): SeedNode {
  return { key: e.key, name: e.name, type: e.type, quote: e.evidence[0]?.quote ?? "" }
}

export interface SeedOptions {
  seed: string
  count?: number
  /** Documents that speak about Kevin Nguyen directly (the manifest's `direct*` relations). Signals and grounds must come from one of these; the Bay Area club studies describe a scene, not him. */
  directSources?: Set<string>
  /** Places from the character's own world (fixture), always available as ground. */
  homeGrounds?: readonly SeedNode[]
  /** Nodes born recently (visitors, last night): appear `weight` times in the signal and voice pools so today's stories lean on them. */
  boost?: { keys: Set<string>; weight: number }
  /** Nodes born from visitors: they may be signals or voices, never the ground. Kevin does not live where the visitor lives. */
  visitorKeys?: Set<string>
}

/** Too coarse to stand a scene on: countries, regions, counties and whole cities. Home grounds carry the street-level places. */
const COUNTRY_LEVEL = /^(united states|usa|america|china|vietnam|asia|canada|the us|orange county|southern california|california|san francisco|san francisco bay area|bay area|los angeles|san diego|west coast)$/

function fromDirect(e: GraphEntity, direct?: Set<string>): boolean {
  return !direct || e.sources.some((s) => direct.has(s))
}

/** The signals: nodes the crowd attached to the archetype with `signifier_of`, in the loaded selection, from a direct source. */
export function signalsOf(graph: Graph, selection: Set<string>, direct?: Set<string>): GraphEntity[] {
  const keys = new Set(graph.relations.filter((r) => r.type === "signifier_of" && r.target === ARCHE && selection.has(r.source)).map((r) => r.source))
  return graph.entities.filter((e) => keys.has(e.key) && fromDirect(e, direct)).sort((a, b) => a.key.localeCompare(b.key))
}

export function sampleStorySeeds(graph: Graph, selection: Set<string>, mind: Mind, opts: SeedOptions): StorySeed[] {
  const count = opts.count ?? 5
  const rng = mulberry32(fnv1a(opts.seed))
  const weigh = <T extends { key: string }>(arr: T[]): T[] => (opts.boost ? arr.flatMap((x) => (opts.boost!.keys.has(x.key) ? Array<T>(opts.boost!.weight).fill(x) : [x])) : arr)
  const rawSignals = signalsOf(graph, selection, opts.directSources)
  // Ground is a place he could stand in: one of his own, or a graph place the crowd tied to him by an edge to the
  // archetype itself. A place a source merely mentions (the essayist's New York) is not his, and neither is a place
  // one of his signals sits in (the starter-pack scooter's Saigon). Events are things that happened in the world he
  // knows of, not scenes he was at; visitor-born places are the visitor's world.
  const tied = new Set<string>()
  for (const r of graph.relations) {
    if (r.target === ARCHE) tied.add(r.source)
    if (r.source === ARCHE) tied.add(r.target)
  }
  const graphGrounds = graph.entities
    .filter((e) => e.type === "place" && selection.has(e.key) && tied.has(e.key) && fromDirect(e, opts.directSources) && !COUNTRY_LEVEL.test(e.key) && !opts.visitorKeys?.has(e.key))
    .sort((a, b) => a.key.localeCompare(b.key))
  const grounds: (GraphEntity | SeedNode)[] = [...graphGrounds, ...(opts.homeGrounds ?? [])]
  const voices = weigh(graph.entities.filter((e) => e.roles.includes("counter") && selection.has(e.key)).sort((a, b) => a.key.localeCompare(b.key)))
  if (!rawSignals.length || !grounds.length) throw new Error("story seeds: the graph has no signals or no ground; load the neighbourhood first")
  const triples = sampleTriples(mind, { seed: opts.seed, count })
  const pick = <T>(arr: readonly T[]): T => arr[Math.floor(rng() * arr.length)]!
  // The signal pool is weighted (visitor-born keys appear `weight` times) and shuffled by the seed; a batch walks it
  // skipping keys it already used. A boosted signal is likelier to lead, never to repeat — a round-robin over the
  // alphabetical list once gave five boba stories in a row.
  const pool = shuffle(weigh(rawSignals), rng)
  const used = new Set<string>()
  const nextSignal = (): GraphEntity => {
    let s = pool.find((x) => !used.has(x.key))
    if (!s) { used.clear(); s = pool[0]! }
    used.add(s.key)
    return s
  }
  return triples.map((triple, i) => {
    const signal = nextSignal()
    const linked = graph.relations.filter((r) => (r.source === signal.key || r.target === signal.key)).map((r) => (r.source === signal.key ? r.target : r.source))
    const near = grounds.filter((g) => linked.includes(g.key))
    const ground = near.length ? pick(near) : pick(grounds)
    const voice = voices.length && rng() < 0.34 ? pick(voices) : null
    const asNode = (g: GraphEntity | SeedNode): SeedNode => ("evidence" in g ? node(g) : g)
    return { index: i, seed: opts.seed, triple, signal: node(signal), ground: asNode(ground), voice: voice ? node(voice) : null }
  })
}

/** Lexical tells of machine prose. A hit is a rejection, not a style note: the stories must read as told. */
const AI_TELLS: readonly RegExp[] = [
  /\bdelve(s|d)?\b/i, /\btapestr(y|ies)\b/i, /\ba testament to\b/i, /\bnavigat(e|ing) (the|this|that|my|our)\b/i,
  /\b(embark|embarked|embarking) on\b/i, /\bjourney\b/i, /\bvibrant\b/i, /\bbustling\b/i, /\bnestled\b/i,
  /\bin a world where\b/i, /\blittle did (i|he|she|they) know\b/i, /\bi couldn'?t help but\b/i, /\ba (sense|wave|mix) of\b/i,
  /\bit'?s not (just|about) [^.]{3,60}, it'?s (about )?/i, /\bnot (just|only) [^.]{3,40} but (also )?/i,
  /\bat the end of the day\b/i, /\bin that moment\b/i, /\bthe weight of\b/i, /\bsomething shifted\b/i, /\blet that sink in\b/i,
  /\bunspoken\b/i, /\bpalpable\b/i, /\bresonat(e|es|ed)\b/i, /\bprofound(ly)?\b/i, /\bgenuinely\b/i, /\bhonestly\?/i,
]
export function aiTells(text: string): string[] {
  const hits: string[] = []
  for (const re of AI_TELLS) { const m = text.match(re); if (m) hits.push(m[0]) }
  return hits
}
