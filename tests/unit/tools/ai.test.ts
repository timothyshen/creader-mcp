import { describe, it, expect, beforeEach, vi } from "vitest"
import { installFetchMock, type FetchMock } from "../../helpers/mock-fetch.js"
import { FakeMcpServer, asToolResult } from "../../helpers/fake-mcp-server.js"
import {
  fxChapter,
  fxCharacter,
  fxGuardianRun,
  fxRunPlan,
  fxPersistedIssue,
  fxLocation,
  fxPlan,
  fxVectorCheck,
} from "../../helpers/fixtures.js"

async function setup() {
  vi.resetModules()
  const { registerAITools } = await import("../../../src/tools/ai.js")
  const server = new FakeMcpServer()
  registerAITools(server as never)
  return server
}

describe("AI tools", () => {
  let fetchMock: FetchMock

  beforeEach(() => {
    fetchMock = installFetchMock()
  })

  it("registers the seven live AI tools", async () => {
    const server = await setup()
    expect(server.names().sort()).toEqual([
      "generate_outline",
      "guardian_check",
      "guardian_run_plan",
      "list_guardian_issues",
      "orchestrate",
      "resolve_guardian_issue",
      "vector_check",
    ])
  })

  it("no longer exposes the tools whose routes the product deleted", async () => {
    const server = await setup()
    // consistency_check / analyze_book / proofread fronted /guardian/quick-check,
    // /analyze and /proofread. All three were deleted on 2026-05-01 and replaced
    // by the single /guardian/run dispatcher, so every call 404'd.
    expect(server.has("consistency_check")).toBe(false)
    expect(server.has("analyze_book")).toBe(false)
    expect(server.has("proofread")).toBe(false)
    // extract_facts fronted /api/ai/extract-facts, deleted 2026-08-27 with the
    // rest of the fact-delta chain. entity-candidates is a different contract,
    // so nothing here inherits the name.
    expect(server.has("extract_facts")).toBe(false)
  })

  describe("generate_outline", () => {
    it("POSTs to /api/onboarding/generate-outline with defaults", async () => {
      const server = await setup()
      fetchMock.mockSuccess({ chapters: [{ title: "Ch 1" }] })
      const result = asToolResult(
        await server.call("generate_outline", {
          title: "X",
          premise: "y",
        })
      )
      expect(result.content[0].text).toContain("Ch 1")
      const call = fetchMock.lastCall()!
      expect(call.url).toBe("https://test.creader.local/api/onboarding/generate-outline")
      expect(call.body).toMatchObject({
        title: "X",
        description: "y",
        chapterCount: 10,
      })
    })

    it("respects an explicit chapterCount", async () => {
      const server = await setup()
      fetchMock.mockSuccess({})
      await server.call("generate_outline", { title: "X", premise: "y", chapterCount: 3 })
      expect(fetchMock.lastCall()!.body).toMatchObject({ chapterCount: 3 })
    })
  })

  describe("guardian_run_plan", () => {
    it("prices the run guardian_check would make, and says in which unit", async () => {
      const server = await setup()
      // Bare JSON: mockRaw, not mockSuccess. Through the enveloped transport this
      // body throws "API error: 200" — the same trap the search routes carry.
      fetchMock.mockRaw(fxRunPlan)

      const result = asToolResult(
        await server.call("guardian_run_plan", {
          bookId: "book_1",
          chapterId: "chap_1",
          costBudget: "api-heavy",
        })
      )

      expect(result.isError).toBeUndefined()
      // Omitted layers are spelled out: the route 400s on an empty `layers` where
      // the RUN route reads it as all five, so the default must be written here or
      // the price would not belong to the run guardian_check actually makes.
      expect(fetchMock.lastCall()!.url).toBe(
        "https://test.creader.local/api/books/book_1/guardian/run-plan" +
          "?chapterId=chap_1&layers=1%2C2%2C3%2C4%2C5&costBudget=api-heavy"
      )
      const text = result.content[0].text
      expect(text).toContain("7 model calls")
      // The number is meaningless without the unit it is in.
      expect(text).toContain("48,320 tokens reserved against the owner's monthly allowance")
      expect(text).toContain("Chapter chap_1")
    })

    it("passes an explicit layer selection and the second reader through", async () => {
      const server = await setup()
      fetchMock.mockRaw(fxRunPlan)
      await server.call("guardian_run_plan", {
        bookId: "book_1",
        chapterId: "chap_1",
        layers: [2, 5],
        costBudget: "api-light",
        secondOpinion: true,
      })
      expect(fetchMock.lastCall()!.url).toBe(
        "https://test.creader.local/api/books/book_1/guardian/run-plan" +
          "?chapterId=chap_1&layers=2%2C5&costBudget=api-light&secondOpinion=1"
      )
    })

    it("omits secondOpinion rather than sending a falsy one", async () => {
      const server = await setup()
      fetchMock.mockRaw(fxRunPlan)
      await server.call("guardian_run_plan", {
        bookId: "book_1",
        chapterId: "chap_1",
        costBudget: "api-heavy",
        secondOpinion: false,
      })
      // The route reads "1"/"true" only, but an explicit secondOpinion=false in the
      // query would read to anyone debugging as a choice the server honoured.
      expect(fetchMock.lastCall()!.url).not.toContain("secondOpinion")
    })

    it("states a raw-unit price as the owner's own provider bill", async () => {
      const server = await setup()
      // Desktop channel: the writer's own API key pays the provider, so the figure
      // is NOT allowance tokens, and searches are billed outside it.
      fetchMock.mockRaw({ ...fxRunPlan, tokenUnit: "raw", webSearchTokens: 0 })
      const result = asToolResult(
        await server.call("guardian_run_plan", {
          bookId: "book_1",
          chapterId: "chap_1",
          costBudget: "api-heavy",
        })
      )
      const text = result.content[0].text
      expect(text).toContain("own API key")
      expect(text).not.toContain("monthly allowance")
      expect(text).toContain("not in that figure")
    })

    it("calls a local pass free instead of pricing it at zero tokens", async () => {
      const server = await setup()
      fetchMock.mockRaw({
        costBudget: "local",
        llmCalls: 0,
        estimatedTokens: 0,
        webSearchTokens: 0,
        secondOpinion: false,
        tokenUnit: "weighted",
      })
      const result = asToolResult(
        await server.call("guardian_run_plan", {
          bookId: "book_1",
          chapterId: "chap_1",
          costBudget: "local",
        })
      )
      // "0 model calls, ~0 tokens" reads as a broken estimate. A local pass is a
      // different run, not a cheap one — so it is named, never priced.
      expect(result.content[0].text).toContain("costs nothing")
      expect(result.content[0].text).not.toMatch(/\d+ model call/)
      expect(result.content[0].text).not.toContain("tokens")
    })

    it("says so when a deep run has nothing to call on this channel", async () => {
      const server = await setup()
      // A desktop article, or a desktop with no key: the budget asked is deep, and
      // the server reports zero calls. Reporting the asked-for budget alone would
      // promise a pass that will come back as the local one.
      fetchMock.mockRaw({ ...fxRunPlan, llmCalls: 0, estimatedTokens: 0, webSearchTokens: 0 })
      const result = asToolResult(
        await server.call("guardian_run_plan", {
          bookId: "book_1",
          chapterId: "chap_1",
          costBudget: "api-heavy",
        })
      )
      expect(result.content[0].text).toContain("nothing to call")
    })

    it("requires the budget rather than defaulting it", async () => {
      const server = await setup()
      // guardian_check defaults to 'local'; the route defaults to 'api-heavy'. A
      // tool with a default of its own would answer a price for a third run.
      expect(
        server.validate("guardian_run_plan", { bookId: "book_1", chapterId: "chap_1" }).success
      ).toBe(false)
    })

    it("refuses a layer guardian_check cannot run", async () => {
      const server = await setup()
      // The route accepts layer 7; nothing in this server can start a run with it,
      // and a preview must never price a run its caller could not make.
      expect(
        server.validate("guardian_run_plan", {
          bookId: "book_1",
          chapterId: "chap_1",
          costBudget: "api-heavy",
          layers: [7],
        }).success
      ).toBe(false)
    })

    it("surfaces the route's own refusal", async () => {
      const server = await setup()
      fetchMock.mockHttpError(404, { error: "Book not found" })
      const result = asToolResult(
        await server.call("guardian_run_plan", {
          bookId: "book_1",
          chapterId: "chap_1",
          costBudget: "api-heavy",
        })
      )
      expect(result.isError).toBe(true)
      expect(result.content[0].text).toContain("Book not found")
    })
  })

  describe("guardian_check", () => {
    it("reads the chapter, then POSTs plain text to the run dispatcher", async () => {
      const server = await setup()
      fetchMock
        .mockSuccess({ ...fxChapter, content: "<p>He had a <em>heart of gold</em>.</p>" })
        .mockRaw(fxGuardianRun)

      await server.call("guardian_check", { bookId: "book_1", chapterId: "chap_1" })

      expect(fetchMock.calls[0].method).toBe("GET")
      expect(fetchMock.calls[0].url).toBe("https://test.creader.local/api/chapters/chap_1")
      const call = fetchMock.calls[1]
      expect(call.method).toBe("POST")
      expect(call.url).toBe("https://test.creader.local/api/books/book_1/guardian/run")
      // Offsets in the response index into plainContent, so the tags must be
      // removed without spacers — anything else mislocates every finding.
      expect(call.body).toMatchObject({
        chapterId: "chap_1",
        plainContent: "He had a heart of gold.",
        htmlContent: "<p>He had a <em>heart of gold</em>.</p>",
        trigger: "manual",
      })
    })

    it("defaults to the local budget so a plain check spends no token quota", async () => {
      const server = await setup()
      fetchMock.mockSuccess(fxChapter).mockRaw(fxGuardianRun)
      await server.call("guardian_check", { bookId: "book_1", chapterId: "chap_1" })
      expect(fetchMock.calls[1].body).toMatchObject({ costBudget: "local" })
    })

    it("passes through an explicit layer selection and budget", async () => {
      const server = await setup()
      fetchMock.mockSuccess(fxChapter).mockRaw(fxGuardianRun)
      await server.call("guardian_check", {
        bookId: "book_1",
        chapterId: "chap_1",
        layers: [2, 5],
        costBudget: "api-heavy",
        locale: "zh",
      })
      expect(fetchMock.calls[1].body).toMatchObject({
        layers: [2, 5],
        costBudget: "api-heavy",
        locale: "zh",
      })
    })

    it("omits layers entirely when none are given, so the server runs all five", async () => {
      const server = await setup()
      fetchMock.mockSuccess(fxChapter).mockRaw(fxGuardianRun)
      await server.call("guardian_check", { bookId: "book_1", chapterId: "chap_1" })
      expect(fetchMock.calls[1].body).not.toHaveProperty("layers")
    })

    it("surfaces detector errors and truncation, not just the issue list", async () => {
      const server = await setup()
      fetchMock.mockSuccess(fxChapter).mockRaw(fxGuardianRun)
      const result = asToolResult(
        await server.call("guardian_check", { bookId: "book_1", chapterId: "chap_1" })
      )
      const parsed = JSON.parse(result.content[0].text)
      expect(parsed.issues).toHaveLength(1)
      expect(parsed.traceId).toBe("run-abc-1234")
      expect(parsed.tokensSpent).toBe(0)
      // A layer whose detector died covered less than the issue count implies.
      // Hiding that would report "clean" for prose nobody actually checked.
      const l2 = parsed.layers.find((l: { layer: number }) => l.layer === 2)
      expect(l2.errors).toEqual([{ detectorId: "l2.proofread", message: "provider timeout" }])
      expect(l2.truncation).toEqual({ analyzedChars: 6000, totalChars: 9000 })
    })

    it("returns a tool error when the chapter has no prose", async () => {
      const server = await setup()
      fetchMock.mockSuccess({ ...fxChapter, content: "<p></p>" })
      const result = asToolResult(
        await server.call("guardian_check", { bookId: "book_1", chapterId: "chap_1" })
      )
      expect(result.isError).toBe(true)
      expect(result.content[0].text).toContain("no content")
    })

    it("lets the run do the saving, and never writes the findings a second time", async () => {
      const server = await setup()
      fetchMock.mockSuccess(fxChapter).mockRaw(fxGuardianRun)

      const result = asToolResult(
        await server.call("guardian_check", { bookId: "book_1", chapterId: "chap_1" })
      )

      // The run route persists what it finds, in full, and retires only the
      // notes of the detectors that ran. A second POST of the narrow subset
      // blanked detector/evidence/description on those rows, resolved every
      // deep-run note a `local` check never looked for, and — capped at 200 —
      // resolved the run's own overflow. So: the chapter read, the run, nothing else.
      expect(fetchMock.calls).toHaveLength(2)
      expect(fetchMock.calls.map((c) => c.url)).not.toContain(
        "https://test.creader.local/api/books/book_1/guardian/issues"
      )
      // A run response that carries no `persisted: false` is one whose rows were written.
      expect(JSON.parse(result.content[0].text).saved).toEqual({
        persisted: true,
        count: 1,
      })
    })

    it("has no persist flag, and a caller still sending one is not rejected", async () => {
      const server = await setup()
      const { schema } = server.tools.get("guardian_check")!
      // The run route saves every run; `persist:false` never turned that off.
      expect(schema).not.toHaveProperty("persist")
      expect(
        server.validate("guardian_check", { bookId: "book_1", chapterId: "chap_1", persist: false }).success
      ).toBe(true)

      fetchMock.mockSuccess(fxChapter).mockRaw(fxGuardianRun)
      const result = asToolResult(
        await server.call("guardian_check", { bookId: "book_1", chapterId: "chap_1" })
      )
      expect(JSON.parse(result.content[0].text).saved).toEqual({ persisted: true, count: 1 })
      expect(fetchMock.lastCall()!.body).not.toHaveProperty("persist")
    })

    it("keeps the findings when the server reports its own save failed", async () => {
      const server = await setup()
      fetchMock.mockSuccess(fxChapter).mockRaw({
        ...fxGuardianRun,
        persisted: false,
        code: "GUARDIAN_PERSIST_FAILED",
      })

      const result = asToolResult(
        await server.call("guardian_check", { bookId: "book_1", chapterId: "chap_1" })
      )

      // The run happened and, on api-heavy, was already billed; the server
      // answers 200 with the flag rather than failing the request. The findings
      // come back in full with the failure attached — and it must be attached:
      // the author's panel does not have these rows, and list_guardian_issues
      // will not show them.
      expect(result.isError).toBeUndefined()
      const parsed = JSON.parse(result.content[0].text)
      expect(parsed.issues).toHaveLength(1)
      expect(parsed.saved.persisted).toBe(false)
      expect(parsed.saved).not.toHaveProperty("count")
      expect(parsed.saved.reason).toContain("GUARDIAN_PERSIST_FAILED")
    })

    it("does not report a save for a run that dispatched no layer", async () => {
      const server = await setup()
      // What the route answers when every requested layer is filtered away —
      // e.g. layers:[3] on a book whose owner switched coherence analysis off.
      // It returns before persisting, so nothing was written or reconciled.
      fetchMock.mockSuccess(fxChapter).mockRaw({
        reports: [],
        issues: [],
        techniques: [],
        deferredLayers: [3],
        durationMs: 0,
        traceId: "run-abc-5678",
        usage: { totalTokens: 0 },
        code: "GUARDIAN_NO_RUNNABLE_LAYERS",
      })

      const result = asToolResult(
        await server.call("guardian_check", { bookId: "book_1", chapterId: "chap_1", layers: [3] })
      )

      // An empty issue list with "saved, 0 rows" reads as a clean chapter.
      // Nothing was checked; say so.
      const { saved } = JSON.parse(result.content[0].text)
      expect(saved.persisted).toBe(false)
      expect(saved.reason).toContain("GUARDIAN_NO_RUNNABLE_LAYERS")
    })

    it("describes the run route as it is: always saved, and 'ai' + 'write' on every budget", async () => {
      const server = await setup()
      const { description } = server.tools.get("guardian_check")!
      // Two claims the description made that the route never backed. The run
      // route has no opt-out, so no call "leaves no trace"; and its auth gate
      // demands both scopes before the budget is even read, so 'local' is free
      // of quota but not of the 'ai' scope.
      expect(description).not.toMatch(/no trace/i)
      expect(description).not.toMatch(/persist/)
      expect(description).toContain("'ai' and 'write' scopes")
      expect(description).not.toMatch(/Saving needs the 'write' scope/)
    })

    it("propagates dispatcher HTTP errors (e.g. a key without the ai scope)", async () => {
      const server = await setup()
      fetchMock.mockSuccess(fxChapter).mockHttpError(403, { error: "This API key lacks the 'ai' scope." })
      const result = asToolResult(
        await server.call("guardian_check", { bookId: "book_1", chapterId: "chap_1" })
      )
      expect(result.isError).toBe(true)
      expect(result.content[0].text).toContain("'ai' scope")
    })
  })

  describe("vector_check", () => {
    it("uses postRaw and returns the raw response JSON-stringified", async () => {
      const server = await setup()
      fetchMock.mockRaw(fxVectorCheck)
      const result = asToolResult(
        await server.call("vector_check", { bookId: "book_1" })
      )
      expect(result.content[0].text).toContain("durationMs")
      expect(fetchMock.lastCall()!.url).toBe(
        "https://test.creader.local/api/books/book_1/guardian/vector-check"
      )
    })

    it("sends only changedSourceId and no longer promises location mismatches", async () => {
      const server = await setup()
      const { description, schema } = server.tools.get("vector_check")!
      // The route accepted sourceTypes but no checker read it, and the
      // location-mismatch checker never compared descriptions; both are gone.
      expect(schema).not.toHaveProperty("sourceTypes")
      expect(description).not.toMatch(/location/i)

      fetchMock.mockRaw(fxVectorCheck)
      await server.call("vector_check", { bookId: "book_1", changedSourceId: "loc_1" })
      expect(fetchMock.lastCall()!.body).toEqual({ changedSourceId: "loc_1" })
    })

    it("propagates HTTP errors as tool errors", async () => {
      const server = await setup()
      fetchMock.mockHttpError(500, { error: "down" })
      const result = asToolResult(
        await server.call("vector_check", { bookId: "book_1" })
      )
      expect(result.isError).toBe(true)
      expect(result.content[0].text).toContain("down")
    })
  })

  describe("list_guardian_issues", () => {
    it("GETs the open issues and narrows by chapter", async () => {
      const server = await setup()
      fetchMock.mockSuccess({ issues: [fxPersistedIssue] })
      const result = asToolResult(
        await server.call("list_guardian_issues", { bookId: "book_1", chapterId: "chap_1" })
      )
      expect(fetchMock.lastCall()!.url).toBe(
        "https://test.creader.local/api/books/book_1/guardian/issues?chapterId=chap_1"
      )
      expect(result.content[0].text).toContain("l2.cliche:heart-of-gold")
    })

    it("omits the query entirely when no chapter is given", async () => {
      const server = await setup()
      fetchMock.mockSuccess({ issues: [] })
      const result = asToolResult(await server.call("list_guardian_issues", { bookId: "book_1" }))
      expect(fetchMock.lastCall()!.url).toBe(
        "https://test.creader.local/api/books/book_1/guardian/issues"
      )
      expect(result.content[0].text).toBe("No open Guardian issues.")
    })
  })

  describe("resolve_guardian_issue", () => {
    it("PATCHes the collection by fingerprint, not by row id", async () => {
      const server = await setup()
      fetchMock.mockSuccess({
        issue: { id: "gi_1", fingerprint: "l2.cliche:heart-of-gold", status: "DISMISSED" },
      })
      const result = asToolResult(
        await server.call("resolve_guardian_issue", {
          bookId: "book_1",
          fingerprint: "l2.cliche:heart-of-gold",
          status: "DISMISSED",
        })
      )
      const call = fetchMock.lastCall()!
      expect(call.method).toBe("PATCH")
      // Fingerprint-addressed on purpose: a run returns fingerprints, never the
      // persisted row ids, so the id-addressed route cannot close what it found.
      expect(call.url).toBe("https://test.creader.local/api/books/book_1/guardian/issues")
      expect(call.body).toEqual({
        fingerprint: "l2.cliche:heart-of-gold",
        status: "DISMISSED",
      })
      expect(result.content[0].text).toContain("DISMISSED")
    })

    it("rejects a status the route does not accept", async () => {
      const server = await setup()
      expect(
        server.validate("resolve_guardian_issue", {
          bookId: "book_1",
          fingerprint: "f",
          status: "IGNORED",
        }).success
      ).toBe(false)
    })
  })

  describe("orchestrate", () => {
    it("POSTs intent with an empty outline and no context packet by default", async () => {
      const server = await setup()
      fetchMock.mockRaw({ success: true, plan: fxPlan })
      const result = asToolResult(
        await server.call("orchestrate", { intent: "Alice confronts the Queen" })
      )
      expect(result.isError).toBeUndefined()
      const call = fetchMock.lastCall()!
      expect(call.url).toBe("https://test.creader.local/api/ai/orchestrate")
      // The route's schema requires `outline`, so an omitted one must go as "".
      expect(call.body).toEqual({ intent: "Alice confronts the Queen", outline: "" })
      // The plan itself is the payload, not the {success, plan} wrapper.
      expect(result.content[0].text).toContain("no longer remembers her")
      expect(result.content[0].text).not.toContain('"success"')
    })

    it("passes an explicit outline through", async () => {
      const server = await setup()
      fetchMock.mockRaw({ success: true, plan: fxPlan })
      await server.call("orchestrate", { intent: "x", outline: "1. beat one" })
      expect(fetchMock.lastCall()!.body).toMatchObject({ outline: "1. beat one" })
    })

    it("grounds the plan in the book's characters and locations when bookId is given", async () => {
      const server = await setup()
      fetchMock
        .mockSuccess([fxCharacter])
        .mockSuccess([fxLocation])
        .mockRaw({ success: true, plan: fxPlan })

      await server.call("orchestrate", { intent: "x", bookId: "book_1" })

      const body = fetchMock.lastCall()!.body as {
        contextPacket: { entities: unknown[] }
      }
      // Names and roles only — the server keeps just the first 1,000 chars of
      // this once stringified, so descriptions would crowd out the names.
      expect(body.contextPacket.entities).toEqual([
        { name: "Alice", type: "character", role: "protagonist" },
        { name: "Wonderland", type: "location" },
      ])
    })

    it("reports a missing 'ai' scope with the server's useful sentence", async () => {
      const server = await setup()
      fetchMock.mockHttpError(403, {
        error: "Forbidden",
        type: "scope",
        message: "This API key lacks the 'ai' scope.",
      })
      const result = asToolResult(await server.call("orchestrate", { intent: "x" }))
      expect(result.isError).toBe(true)
      // "Forbidden" alone tells the caller nothing actionable.
      expect(result.content[0].text).toContain("lacks the 'ai' scope")
    })
  })

})
