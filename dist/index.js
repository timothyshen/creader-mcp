#!/usr/bin/env node
/**
 * Creader MCP Server
 *
 * Exposes Creader's writing platform as MCP tools:
 * books, chapters, knowledge base, articles, stats, and publishing.
 *
 * Requires CREADER_API_KEY environment variable.
 * Optionally set CREADER_API_URL (defaults to https://creader.io).
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { registerBookTools } from "./tools/books.js";
import { registerChapterTools } from "./tools/chapters.js";
import { registerStructureTools } from "./tools/structure.js";
import { registerKnowledgeTools } from "./tools/knowledge.js";
import { registerStatsTools } from "./tools/stats.js";
import { registerPublishingTools } from "./tools/publishing.js";
import { registerRelationTools } from "./tools/relations.js";
import { registerAITools } from "./tools/ai.js";
import { registerPlanTools } from "./tools/plan.js";
import { registerStyleTools } from "./tools/style.js";
import { registerEntityReviewTools } from "./tools/entities.js";
import { registerArticleTools } from "./tools/articles.js";
const server = new McpServer({ name: "creader", version: "1.12.0" }, {
    instructions: [
        "Use get_book_context to load full story context (book + chapters + characters + locations + events) in one call before writing or editing.",
        "Books must exist before creating chapters or knowledge entries.",
        "Structure: a book is organised volume → act → chapter → scene. list/create/update/delete exist for volumes, acts and scenes; acts carry their volumeId, scenes their chapterId/actId. Acts are NAMED (`name`), volumes and scenes are TITLED (`title`). Omit orderIndex to append at the end.",
        "delete_volume and delete_act are not row deletes: the server also destroys every chapter underneath — prose included — and those chapters' scenes. Both tools count the casualties first and refuse until you pass that exact number as confirmChapterCount. To keep the prose, move the chapters with update_chapter first. delete_scene takes nothing with it.",
        "Use list_chapters to see chapter IDs, then get_chapter to read content. Always get_chapter before update_chapter when writing prose — update_chapter needs the baseContentHash get_chapter returns, and rejects the write as a conflict if the editor changed the chapter meanwhile.",
        "delete_chapter is permanent and renumbers later chapters. reorder_chapters takes the COMPLETE list of chapter IDs in the new order.",
        "Two different searches, and picking the wrong one is the common mistake: search_book searches the PROSE and returns chapters with snippets — that is the only way to look inside the manuscript; search_knowledge searches entity RECORDS (character/location/event/note names and descriptions) — use its type filter to narrow. Reach for search_book before reading chapters in bulk.",
        "search_book has two modes. 'text' is exact substring and exhaustive, so nothing found means nothing is there. 'semantic' is meaning-based and only sees chapters that have been indexed — it returns an empty result rather than an error when they have not been, so never report an empty semantic search as proof the book lacks something.",
        "World constraints are notes: noteType 'rule' is a law the AI must obey, 'prohibition' is one it must never break. Creader force-injects both into every AI prompt for the book, unlike ordinary notes, so record hard world laws that way. Their count is capped per subscription tier.",
        "Two different things are called style. The FINGERPRINT (get_style) is measured from the author's own prose — sentence lengths, vocabulary diversity, tone, POV, tense — and is the thing to match when drafting or revising; null means not yet computed, never that the author has no voice. The REFERENCES (list_style_references) are passages the author chose as exemplars. Read both before writing prose into a book. There is deliberately no tool that writes the fingerprint: it is a measurement, and inventing one silently steers every later AI call on that book.",
        "Knowledge-base proposals are a review queue the writer owns, never a direct write. extract_entity_candidates reads one chapter and fills two queues in one paid call: NEW entities (list_entity_candidates) and facts about entities that already exist (list_entity_facts) — always look at both, since one call pays for both. Accepting a candidate confirms a draft record into a real entity and dismissing deletes it; accepting a fact appends to the fact log and never rewrites the author's card. Either dismissal is permanent: the name or statement is not proposed again. These are the writer's decisions about their own world — triage when they ask or when the prose plainly settles it, not to empty a queue.",
        "Before an api-heavy Guardian pass, ask what it costs: guardian_run_plan (or guardian_run_plan_article) prices the exact run you are about to make — model calls and the tokens it reserves — and calls no model itself, so asking is free. Pair it with get_quota when the owner is near their limit. The figure comes with its unit: weighted tokens come off the owner's Creader allowance, raw tokens are billed to their own API key.",
        "Deprecation notice: the 12 per-type knowledge CRUD tools (create/update/delete_ × character/location/event/note) will be consolidated into create_entity/update_entity/delete_entity with a type discriminator in v2.0.0. They remain fully functional throughout 1.x — keep using them for now.",
        "Use list_relations to see entity-to-entity relationships (e.g. character allies, location containment).",
        "AI checks: guardian_check runs the 5-layer narrative Guardian on one chapter — pick layers (1 Consistency, 2 Style & Prose, 3 Analysis, 4 Chapter & Suspense, 5 Plot Structure) and a costBudget; the default 'local' budget is free and makes no model calls, 'api-heavy' spends token quota; every budget needs the 'ai' and 'write' scopes. vector_check finds near-duplicate content and timeline inconsistencies across one book's already-indexed content.",
        "Guardian findings persist: every guardian_check run is saved to the book by the server — there is no run that leaves the book untouched — so the author sees it in their Guardian panel and Story Health counts it. Call list_guardian_issues before re-running to see what is already open — including what the author flagged in the editor — and resolve_guardian_issue (addressed by fingerprint) to close one as RESOLVED once the prose is fixed, or DISMISSED if the note was wrong. A dismissed issue stays dismissed when a later run finds it again, so dismiss deliberately.",
        "AI writing aid (spends token quota, needs the 'ai' scope): orchestrate turns an intent into a structured generation plan to guide drafting.",
        "Articles are the other kind of writing: standalone essays and posts owned by the writer, not by a book — no chapters, characters or structure, so the book tools do not apply to them. Read and write them like chapters: get_article returns a baseContentHash, update_article needs it and rejects the write as a conflict if the prose changed since that read — checked on the server where Creader's article guard is deployed, and by a re-read just before writing until it is everywhere; on a conflict, get_article again and merge.",
        "guardian_check_article always saves its findings to the writer's Guardian panel; list_article_guardian_issues and resolve_article_guardian_issue manage them by issue id. set_article_visibility puts an article in front of the public — only when the writer asks.",
    ].join(" "),
});
// Register all 81 tools
registerBookTools(server);
registerChapterTools(server);
registerStructureTools(server);
registerPlanTools(server);
registerStyleTools(server);
registerEntityReviewTools(server);
registerKnowledgeTools(server);
registerRelationTools(server);
registerAITools(server);
registerStatsTools(server);
registerPublishingTools(server);
registerArticleTools(server);
// Start stdio transport
const transport = new StdioServerTransport();
await server.connect(transport);
