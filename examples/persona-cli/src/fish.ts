/**
 * @input  FISH_API_KEY (server side only), the agent id, Kevin's opener.
 * @output mintFishSession(): POST https://api.fish.audio/v1/agent/sessions with
 *         `overrides.first_message` = our opener, returning Fish's SessionToken JSON untouched so
 *         the browser SDK uses it as-is. Throws UpstreamError with Fish's status and words.
 * @pos    persona-cli — the only call to Fish. The `first_message` override must be enabled on the
 *         agent; replies come from our /v1/chat/completions once the agent's Model is Custom LLM.
 *         Node's fetch ignores the OS proxy: behind one, start node with NODE_USE_ENV_PROXY=1 + HTTPS_PROXY.
 */
export class UpstreamError extends Error {
  constructor(public readonly status: number, message: string) { super(message) }
}

export interface MintInput { apiKey: string; agentId: string; firstMessage: string; name: string; metadata: Record<string, unknown> }

export async function mintFishSession(o: MintInput, fetcher: typeof fetch = fetch): Promise<{ session_id: string } & Record<string, unknown>> {
  let r: Response
  try {
    r = await fetcher("https://api.fish.audio/v1/agent/sessions", {
      method: "POST",
      headers: { Authorization: `Bearer ${o.apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ agent_id: o.agentId, name: o.name.slice(0, 128), overrides: { first_message: o.firstMessage }, metadata: o.metadata }),
      signal: AbortSignal.timeout(12_000),
    })
  } catch (e) {
    throw new UpstreamError(502, `could not reach Fish Audio: ${(e as { cause?: { code?: string } }).cause?.code ?? (e as Error).message}`)
  }
  const text = await r.text()
  if (!r.ok) throw new UpstreamError(r.status, `Fish Audio ${r.status}: ${text.slice(0, 300)}`)
  const token = JSON.parse(text) as { session_id?: unknown } & Record<string, unknown>
  if (typeof token.session_id !== "string") throw new UpstreamError(502, "Fish Audio returned a token without session_id")
  return token as { session_id: string } & Record<string, unknown>
}
