/**
 * Formatting for the Guardian run plan — what a deep run would cost, before it runs.
 *
 * The number is useless without its unit, and the unit is not a constant: the
 * server answers `weighted` on the hosted channel (tokens debited from the
 * owner's monthly allowance, every call priced at its own model's weight, web
 * searches included) and `raw` on the desktop channel where the writer's own
 * API key pays the provider directly (provider tokens, searches NOT counted —
 * the provider bills those separately). Printing a bare "48320 tokens" would
 * read as the allowance figure on a machine where it is nothing of the kind.
 */
import type { RunPlanPreview } from "./types.js";
/**
 * One line of price, plus the caveats that change what the price means.
 *
 * `subject` names what was priced ("Chapter chap_1", "Article art_2") so the
 * caller can tell two plans apart when it prices several before choosing.
 */
export declare function formatRunPlan(plan: RunPlanPreview, subject: string): string;
