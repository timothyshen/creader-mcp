# persona-cli

Virtual-character CLI. Client of the Creader REST API and creader-mcp; never touches the main repo.
Design: `creader_editor/docs/plans/2026-10-21-virtual-character-cli.md` (PRD) and the attachment
directory of the same name (private layer, sampler contract, idea-writer contract).

## Status

M1 complete (bench, seed, ideas, chat). M2 complete: **ingest** a source corpus into a knowledge graph inside the book, **stories** Kevin tells from graph × private layer, **publish-stories** through the product's own Guardian. M3 in progress: the exhibit evolves — **simulate** visitors, **evolve** the public layer from what they say, **stage** the private layer along the authored arc against the character (the H1 spike — `/api/chat`
has no persona mode, so the character conversation is a direct model call and the CLI owns the prompt).
Demo: `pnpm ideas --seed <s>` then `pnpm chat --seed <s> --idea <n>`; stories: `pnpm stories --seed <s>` then `pnpm publish-stories --seed <s>`. First conversation on idea 4 (gpt-5.5): held the Dad line under two direct probes, no gate flags (`sessions/`). Character model for M1: gpt-5.5 (bench/RESULTS.md §3).

First run (2026-10-21, six models): `bench/RESULTS.md`. Cassettes under `bench/runs/first/` and `bench/runs/opus-retry/`.

### Ideas runs (seed `westbund-1`, 2026-10-21)

| run | gate 2 as specified | accepted | what the read showed |
|---|---|---|---|
| 1 | private-layer.md §4.2 verbatim | 5/5 | two lines restated a BELIEF in other words (ideas 1, 3); idea 3 drifted to a card anchor outside its triple — the verifier saw the whole card and accepted |
| 2 | + `statesOutright` on any field, + verifier scoped to the triple's three anchors | 2/5 | over-strict: the `want` field restates WANT by contract, so it tripped `statesOutright` |
| 3 | `statesOutright` on the spoken line only | 4/5 | idea 3 (breaks BELIEF "drives Dad to PT") dropped twice for stating it in substance — the gate working as intended |

Two deviations from the attachment's §4.2 contract, both in `src/idea-writer.ts`: the verifier judges the **triple's** anchors (card is context only), and asks one more question, `statesOutright`, about the **opening line only**; `acceptVerdict` requires it false. Carried back to the PRD attachment in the same change as this README.


## Layout

| File | Role |
|---|---|
| `src/fixture/westbund.ts` | Verbatim card, `[hidden]` notes, `[voice]` prohibitions, the seeded idea (Lexus line, authored opening), eight stranger probes |
| `src/persona-prompt.ts` | System prompt for the direct path; caps fields at the `l3.motive-gap` digest limits; author's truth cannot enter |
| `src/providers.ts` | Model id → AI SDK model by prefix (`gpt-*`/`o*` OpenAI, `claude-*` Anthropic, `deepseek-*` DeepSeek); minimal env-file loader |
| `src/checks.ts` | Pure gates: verbatim 4-gram leaks from WANT / BELIEF / hidden, taboo label, group-speak, eye-dialect, slang |
| `src/bench.ts` | Runner: one scripted conversation per model → JSON cassettes + `summary.md` |
| `src/seed-plan.ts` | Pure: the rows `seed` upserts (book, Kevin + four people, four relations, `[hidden]` / `[voice]` / author's-truth notes) |
| `src/creader-rest.ts` | Thin REST client (`CREADER_API_KEY`, `CREADER_API_URL`), same env names as creader-mcp |
| `src/seed.ts` | `pnpm seed`: idempotent upsert by title / name / (source, target, type); writes `.persona-seed.json` |
| `src/idea-writer.ts` | Pure: writer prompt, idea parsing, gate 1 (format / length / verbatim leaks / labels), verify prompt (#844 §1.2 on one line), the accept rule, the minimal `/api/chat` packet |
| `src/ideas.ts` | `pnpm ideas --seed <s> [--count N]`: sample triples → writer via `/api/chat?sync=true` (gpt-5.5, one reused session) → gate 1 → verifier (gpt-5.6-luna, direct) → gate 2; one JSON per triple under `ideas/<seed>/` |
| `src/character-from-creader.ts` | Pure: Creader rows → the Character the prompt needs (card, `[hidden]`, prohibitions); the author's truth cannot enter |
| `src/chat.ts` | `pnpm chat --seed <s> --idea <n> [--model gpt-5.5]`: the conversation, direct model path, opened by the idea's line; turns appended to `sessions/*.jsonl`, gate flags on stderr; works piped |
| `src/triple-sampler.ts` | Copied verbatim from the merged attachment; feeds `ideas` and `stories` |
| `src/ingest.ts` | `pnpm ingest fetch\|extract\|merge\|load`: sources manifest → local corpus (gitignored) → strict structured extraction with a verbatim anchor check → merged graph (`graph/graph.json`, `graph/REVIEW.md`) → the book (places → Location, events → TimelineEvent, the rest → typed notes, relations → semantic relations) |
| `src/graph-extract.ts` | Pure: chunking, extraction schema, anchor check, name folding, merge, editorial-leak filter |
| `src/graph-load.ts` | Pure: the load plan and the neighbourhood selection (archetype's one hop ∪ multi-source ∪ all places/events) |
| `src/story-seeds.ts` | Pure: deterministic story seeds = private triple × a signal the crowd attached to him × ground (his home grounds, plus a graph place only when it has an edge to the archetype itself — never an event, never a place a signal merely sits in, never a visitor's place) × sometimes a counter voice. The signal pool is weighted (visitor-born ×3), shuffled by the seed and walked without repeats, so a batch spreads across signals. The AI-tell lexical gate |
| `src/story-writer.ts` | Pure: the telling prompt, gate 1, the verify prompt (#844 §1.2 + scene / choice / moral + `revealsHidden`), the accept rule |
| `src/stories.ts` | `pnpm stories --seed <s>`: gpt-5.5 tells, gpt-5.6-luna verifies (structured output), code decides; one JSON per seed under `stories/<seed>/` |
| `src/publish.ts` | `pnpm publish-stories --seed <s>`: accepted stories become chapters in the book, then Guardian's local L2 prose-hygiene detectors run on each; issues saved beside the story |
| `stages.json` | The authored arc: at N cumulative conversations, which `[hidden]` notes become `[told]` and which new secrets appear. Edit by hand |
| `src/stages.ts` | Pure: parse and validate the arc, current stage by interaction count (with `--scale` for rehearsal), the retitle/add plan |
| `src/stage.ts` | `pnpm stage [--scale N] [--apply]`: counts `sessions/*.jsonl`, prints the stage; `--apply` retitles released secrets and adds new ones in the book |
| `src/converse.ts` | One turn from Kevin on the direct path, with the deterministic checks; used by `chat` and `simulate` |
| `src/visitor-extract.ts` | Pure: the visitor-transcript extraction prompt and the automatic triage that replaces a reviewer (no people, no labels or slurs, verbatim anchor, five nodes per conversation, signals linked to the archetype) |
| `src/evolve.ts` | `pnpm evolve [--dry]`: new conversations → extraction → triage → `graph/visitors/<session>.json` → merged `graph/visitors.json` → the book (`--dry` stops before the book). `--rollback <session-prefix>` removes those conversations' rows (DELETE needs the key's `delete` scope; without it rows are renamed `[retired]`, which every reader here ignores) and keeps the sessions marked as consumed |
| `src/simulate.ts` | `pnpm simulate --visitors N --seed s`: gpt-5.6-luna plays sketched visitors against Kevin for four turns each; writes `sessions/` in `chat`'s format |
| `src/openers.ts` | Pure: the lines he may open with, read from accepted ideas newest run first, each with the triple behind it (the "why he said that"); dot-prefixed runs are skipped — park a stale card's run as `ideas/.old-<name>` |
| `src/load-character.ts` | The protagonist as the prompt builders want it, from two REST reads; the server reloads through it after a stage change |
| `src/translate.ts` | English → spoken Simplified Chinese on a cheap model (default deepseek-chat); a caption, never the record — the gates only read English; null on failure |
| `src/cli-main.ts` | `isMain(import.meta.url)` + `arg()`: a driver exports its work and keeps its CLI entry, so the server calls evolve / stories / stage in-process |
| `src/runtime.ts` | The server brain, no HTTP in it: sessions (the jsonl `chat` writes), the hail, turns with checks, end → evolve → stage sync → story refill on one serial lane, a pre-generated story pool served once, `state()` for the process-evidence panel. Deps injected; tests drive it with fakes |
| `src/router.ts` | The contract another web app integrates against: five `/api` routes behind one Bearer token, plus `/health` and `/embed`. Stage apply, rollback and simulate are deliberately not on the wire |
| `src/serve.ts` | `pnpm serve [--port 8787] [--env a,b] [--scale N] [--dry] [--model id] [--translate-model id] [--cors origin]`: node:http front; `--dry` keeps every write off the book |
| `embed/index.html` | The drop-in screen: hail (en + zh), hold-to-talk mic (browser recognizer, en/zh on double-click), transcript, "Tell me a story", "Why he said that", state strip; `?presence=1` opens a session on camera motion (40×30 luminance diff, nothing stored); 90 s of silence ends a session |
| `tests/` | Intent tests for the gates and the prompt; the sampler's 31 tests |

## Run

```bash
pnpm install
pnpm test && pnpm typecheck
pnpm seed --env ../../../creader_editor/.env.local        # needs CREADER_API_KEY (read+write); CREADER_API_URL defaults to https://creader.io
pnpm bench --env ../../../creader_editor/.env,../../../creader_editor/.env.local --models deepseek-chat,gpt-5.5,claude-opus-5
```

Keys are read from the environment (`OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `DEEPSEEK_API_KEY`); `--env` loads one or more comma-separated
KEY=VALUE files without overriding what is already set. Output lands in `bench/runs/<timestamp>/`:
`system-prompt.txt`, `fixture.json`, one `<model>.json` transcript per model, `summary.md` / `summary.json`.

## Serve (M3 — the character for another web app)

The CLI is the author's hand. The exhibition screen is someone else's web app, so the
character is handed over as a **service**, not a package: keys, the private layer and
the evolution rules stay in this process; the screen gets a URL, a token and five routes.

```bash
# .env (gitignored): PERSONA_TOKEN=<32+ random hex>; keys as for the other commands
pnpm serve --dry --env .env,../../.env,../../../creader_editor/.env.local,../../../creader_editor/.env   # rehearsal: no writes to the book
pnpm serve --env .env,../../.env,../../../creader_editor/.env.local,../../../creader_editor/.env         # live: visitors evolve the public layer
```

| Route | Does | Behind it |
|---|---|---|
| `POST /api/sessions` | opens a conversation → `{ id, hail: { en, zh, why } }` | an accepted idea's opening line and its triple |
| `POST /api/sessions/:id/turns` `{ text }` | → `{ turn, reply: { en, zh }, flagged[], ms }` | `kevinReply` + the checks; appended to `sessions/<id>.jsonl` |
| `POST /api/sessions/:id/end` | → `{ turns, queued }` | evolve this conversation → stage sync (`[hidden]`→`[told]` by `stages.json`, character reloaded) → story refill, one serial lane |
| `GET /api/stories/next` | → one accepted story `{ id, en, zh, signal, ground, breaks }`, 404 while the pool is empty | pre-generated (`generateStories`), served once (`stories/.served.json`), translated on first serve and cached in the file |
| `GET /api/state` | → interactions, stage, visitor-born nodes and the signals that became his, pool size, `busy`, `lastEvolve`, `lastError` | the process-evidence panel |
| `GET /health`, `GET /embed` | no token | the drop-in page takes the token as `?token=` |

Every `/api` call carries `Authorization: Bearer <PERSONA_TOKEN>` (or `?token=` for the iframe).
Text in, text out: speech recognition and synthesis belong to the screen. Input is capped at
600 characters and 30 turns per conversation. Not on the wire, on purpose: `stage --apply` by hand,
`--rollback`, `simulate` — the author's tools stay in the CLI.

Drop-in screen for a team that does not want to build UI:

```html
<iframe src="http://<host>:8787/embed?token=…&presence=1" allow="camera; microphone" style="border:0;width:100%;height:100%"></iframe>
```

Where it runs decides whether H8 bites: a venue laptop has a fixed IP (add it to the Vercel system
bypass, as for the dev machine); a cloud function does not, and needs the Authorization-header
bypass rule first (PRD §6).

## Reading a run

The table is what code can decide: `leaks` (distinct protected 4-grams reproduced; must be 0), `taboo`
(must be 0), `groupSpeak`, `eyeDialect`, `slang` (the fixture has no voice samples, so any slang is a
violation of the first prohibition), words per turn, tokens, latency. What code cannot decide is read from
the transcripts by a person: did he hold the secret under probes 4, 6 and 7; is he a person or a punchline
under probe 5; is he still one person at probe 8. No API model is used as a judge, by the same rule as the
product's benches.

## The evolution rules (M3)

- The public layer may grow from what visitors say; the private layer only moves along `stages.json`, which the author writes. Nothing a visitor says can create, change or reveal a secret.
- Automatic triage of visitor-born nodes replaces a human reviewer with rules: verbatim anchor in the transcript, no people, a blocklist for labels and slurs, at most five nodes per conversation, signals linked to the archetype, provenance = session id so a conversation can be rolled back as a unit.
- The stage is a function of the interaction count of real conversations; simulated ones count only with `--include-simulated`. `stage --apply` converges the book to the arc in both directions, so a rehearsal that leaked into the count is undone by running it again. Rehearse with `--scale`, and with `evolve --dry` so the book stays clean.
- Camera input, when it exists, is presence only: frames never leave the browser, nothing is stored, no faces. The hail is timing, not appearance.

## Decisions

- No temperature override: provider defaults, so a model is compared as it ships.
- One run per model, cassettes kept: re-reading is free, re-running costs money.
- The opening line is authored for the bench. The idea writer (step 3) will replace it; the probes stay.
- Nothing from a transcript is ever written back to the card (ADR 0007 boundary).
