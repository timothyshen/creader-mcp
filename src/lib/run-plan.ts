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

import type { RunPlanPreview } from "./types.js"

/** `48320` → `48,320`, because a price is read by a human through a model. */
function groupDigits(n: number): string {
  return n.toLocaleString("en-US")
}

/**
 * One line of price, plus the caveats that change what the price means.
 *
 * `subject` names what was priced ("Chapter chap_1", "Article art_2") so the
 * caller can tell two plans apart when it prices several before choosing.
 */
export function formatRunPlan(plan: RunPlanPreview, subject: string): string {
  const budget = plan.costBudget

  // A local pass is not a cheap run, it is a different run: no model is called,
  // so there is nothing to reserve and nothing to bill.
  if (budget === "local" || plan.llmCalls === 0) {
    return [
      `${subject} · ${budget}: costs nothing.`,
      plan.llmCalls === 0 && budget !== "local"
        ? "No model calls are planned — on this book and channel the deep run has nothing to call, so it would come back as the local pass."
        : "A local pass makes no model calls and reserves none of the owner's allowance.",
    ].join(" ")
  }

  const lines = [
    `${subject} · ${budget}: ${plan.llmCalls} model call${plan.llmCalls === 1 ? "" : "s"}, ` +
      (plan.tokenUnit === "weighted"
        ? `~${groupDigits(plan.estimatedTokens)} tokens reserved against the owner's monthly allowance.`
        : `~${groupDigits(plan.estimatedTokens)} provider tokens, billed to the owner's own API key — not to a Creader allowance.`),
  ]

  if (plan.webSearchTokens > 0) {
    // Reserved as a ceiling, billed as made: saying "included" without "up to"
    // would overstate what the run actually costs.
    lines.push(
      `Up to ${groupDigits(plan.webSearchTokens)} of those are the web check's searches, which are reserved at their cap and billed only for the searches actually made.`
    )
  } else if (plan.tokenUnit === "raw") {
    lines.push(
      "Web searches, if this run makes any, are not in that figure: the provider bills them against the same key separately."
    )
  }

  if (plan.secondOpinion) {
    lines.push("A second reader re-reads the findings; its re-reads are already counted above.")
  }

  lines.push("Nothing is spent by asking: this is a read, and it calls no model.")
  return lines.join(" ")
}
