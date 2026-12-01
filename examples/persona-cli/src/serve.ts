/**
 * @input  .persona-seed.json, the book via REST, env PERSONA_TOKEN + model keys; stages.json; ideas/.
 * @output `pnpm serve [--port 8787] [--env a,b] [--scale N] [--dry] [--model id] [--translate-model id]
 *         [--cors origin] [--idle 120]`: the HTTP front of the character for another web app — see
 *         router.ts for the routes and embed/index.html for the drop-in screen. `--dry` keeps every
 *         write off the book (evolve dry, stage read-only): the rehearsal switch. With FISH_API_KEY
 *         (+ FISH_AGENT_ID) set it also mints Fish voice sessions; /v1/chat/completions answers
 *         Fish's Custom LLM calls whether or not it minted. `--idle` seconds of silence end a session.
 * @pos    persona-cli — M3. Runs beside the exhibition screen (a venue laptop with a firewall bypass);
 *         keys and the private layer never leave this process.
 */
import { createServer } from "node:http"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { protectedAnchors } from "./checks.js"
import { arg } from "./cli-main.js"
import { kevinReply, kevinStream } from "./converse.js"
import { CreaderRest } from "./creader-rest.js"
import { evolveAll } from "./evolve.js"
import { mintFishSession } from "./fish.js"
import { loadCharacter } from "./load-character.js"
import { loadOpeners } from "./openers.js"
import { buildPersonaSystemPrompt } from "./persona-prompt.js"
import { loadEnvFile, resolveModel } from "./providers.js"
import { makeRouter, type Req } from "./router.js"
import { PersonaRuntime } from "./runtime.js"
import { applyStage, readStageState } from "./stage.js"
import { generateStories } from "./stories.js"
import { translatorWith } from "./translate.js"

const DEFAULT_MODEL = "gpt-5.5"
const DEFAULT_TRANSLATE_MODEL = "deepseek-chat"
/** The agent kevin-voice ships with; FISH_AGENT_ID overrides it. */
const DEFAULT_FISH_AGENT = "af95d8f55bbc456b863ef5c53ddda954"

async function main() {
  for (const f of (arg("env") ?? "").split(",").map((x) => x.trim()).filter(Boolean)) console.error(`loaded ${loadEnvFile(f)} env vars from ${f}`)
  const token = process.env.PERSONA_TOKEN
  if (!token || token.length < 16) throw new Error("PERSONA_TOKEN (16+ chars) is required: the exhibition app sends it as a Bearer token")
  const port = Number(arg("port") ?? 8787)
  const scale = Number(arg("scale") ?? 1)
  const dry = process.argv.includes("--dry")
  const modelId = arg("model") ?? DEFAULT_MODEL
  const cors = arg("cors") ?? "*"
  const idleMs = Number(arg("idle") ?? 120) * 1000
  const fishKey = process.env.FISH_API_KEY
  const fishAgent = process.env.FISH_AGENT_ID || DEFAULT_FISH_AGENT

  const state = JSON.parse(readFileSync(".persona-seed.json", "utf8")) as { bookId: string }
  const api = CreaderRest.fromEnv()
  const model = resolveModel(modelId)
  const translate = translatorWith(resolveModel(arg("translate-model") ?? DEFAULT_TRANSLATE_MODEL))

  // The persona is a holder, not a constant: a stage change reloads the card and the [told] notes.
  const persona = { name: "", system: "", voiceSystem: "", guarded: [] as readonly string[] }
  const reload = async () => {
    const { character } = await loadCharacter(api, state.bookId)
    persona.name = character.name
    persona.system = buildPersonaSystemPrompt(character, "chat")
    persona.voiceSystem = buildPersonaSystemPrompt(character, "voice")
    persona.guarded = protectedAnchors(character.card, character.hidden)
    console.error(`  character loaded: ${character.name}, ${character.hidden.length} hidden, ${character.told?.length ?? 0} told`)
  }
  await reload()

  const rt = new PersonaRuntime({
    reply: (messages) => kevinReply(model, persona.system, messages, persona.guarded),
    replyStream: (messages, signal) => kevinStream(model, persona.voiceSystem, messages, persona.guarded, signal),
    ...(fishKey ? { mintVoice: (o: { firstMessage: string; name: string; metadata: Record<string, unknown> }) => mintFishSession({ apiKey: fishKey, agentId: fishAgent, ...o }) } : {}),
    translate,
    evolve: () => evolveAll({ dry }),
    makeStories: (seed) => generateStories({ seed, count: 5 }),
    openers: loadOpeners,
    stage: {
      read: () => { const s = readStageState({ includeSimulated: false, scale }); return { index: s.index, name: s.stage.name, interactions: s.interactions } },
      apply: async () => { if (!dry) await applyStage(readStageState({ includeSimulated: false, scale }).plan); await reload() },
    },
  }, { character: persona.name, model: modelId })
  await rt.init()
  setInterval(() => { for (const id of rt.sweep(idleMs)) console.error(`  ended idle session ${id}`) }, 15_000)

  const route = makeRouter(rt, { token, embed: () => readFileSync(join("embed", "index.html"), "utf8") })
  const server = createServer((req, res) => {
    const headers = { "Access-Control-Allow-Origin": cors, "Access-Control-Allow-Headers": "authorization, content-type", "Access-Control-Allow-Methods": "GET, POST, OPTIONS" }
    if (req.method === "OPTIONS") { res.writeHead(204, headers); res.end(); return }
    const chunks: Buffer[] = []
    let size = 0
    req.on("data", (c: Buffer) => { size += c.length; if (size > 65536) req.destroy(); else chunks.push(c) })
    req.on("end", async () => {
      const url = new URL(req.url ?? "/", "http://localhost")
      let body: unknown = null
      try { body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : null } catch { res.writeHead(400, { ...headers, "Content-Type": "application/json" }); res.end(JSON.stringify({ error: "body is not JSON" })); return }
      // The visitor talking over him closes Fish's request; abort the model call with it.
      const abort = new AbortController()
      res.on("close", () => { if (!res.writableFinished) abort.abort() })
      const r: Req = { method: req.method ?? "GET", path: url.pathname, query: url.searchParams, headers: { authorization: req.headers.authorization }, body, signal: abort.signal }
      try {
        const out = await route(r)
        if (out.sse) {
          res.writeHead(200, { ...headers, "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache", Connection: "keep-alive", "X-Accel-Buffering": "no" })
          const t0 = Date.now()
          let first = 0
          try { for await (const frame of out.sse) { if (!first) first = Date.now() - t0; if (abort.signal.aborted) break; res.write(frame) } } catch (e) { console.error(`  ${r.path} stream broke: ${(e as Error).message}`) }
          res.end()
          console.error(`  POST ${r.path} → 200 sse (first frame ${first} ms, ${Date.now() - t0} ms${abort.signal.aborted ? ", interrupted" : ""})`)
          return
        }
        res.writeHead(out.status, { ...headers, "Content-Type": out.html ? "text/html; charset=utf-8" : "application/json; charset=utf-8" })
        res.end(out.html ? String(out.body) : JSON.stringify(out.body))
        if (r.path.startsWith("/api/")) console.error(`  ${r.method} ${r.path} → ${out.status}`)
      } catch (e) {
        console.error(`  ${r.method} ${r.path} → 500 ${(e as Error).message}`)
        res.writeHead(500, { ...headers, "Content-Type": "application/json" }); res.end(JSON.stringify({ error: "server error" }))
      }
    })
  })
  server.listen(port, () => console.error(`persona server on http://localhost:${port}  (${persona.name}, ${modelId}${dry ? ", DRY: no writes to the book" : ""})\n  embed: http://localhost:${port}/embed?token=…&presence=1\n  voice: ${fishKey ? `mints Fish sessions for agent ${fishAgent}` : "FISH_API_KEY not set — /api/voice-session answers 503"}; Custom LLM base URL = https://<public host>/v1`))
}

main().catch((e) => {
  console.error(e.message ?? e)
  process.exit(1)
})
