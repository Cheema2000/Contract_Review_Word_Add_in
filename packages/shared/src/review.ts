import { z } from "zod";
import { ClauseType, Severity } from "./playbook.js";
import { Precedent } from "./precedent.js";

/**
 * The API contract for reviewing one clause. The add-in and the server both import
 * these schemas, so a change here is a compile error on whichever side is out of date.
 */

/** What the add-in sends. Validated by tRPC on the server before our code runs. */
export const AnalyzeClauseInput = z.object({
  text: z
    .string()
    .trim()
    .min(20, "Select a full clause (at least 20 characters).")
    .max(20_000, "That selection is too long for a single clause. Select one clause at a time."),
  playbookId: z.string().min(1),
});
export type AnalyzeClauseInput = z.infer<typeof AnalyzeClauseInput>;

/** A clause can be one of our types, or something the playbook doesn't cover. */
export const DetectedClauseType = z.union([ClauseType, z.literal("other")]);
export type DetectedClauseType = z.infer<typeof DetectedClauseType>;

/** One problem found in the clause, tied to the playbook rule it breaks. */
export const RiskFlag = z.object({
  ruleId: z.string(),
  ruleTitle: z.string(),
  /** Comes from the playbook, never from the model. */
  severity: Severity,
  /** Plain-English reason, written by the model for the lawyer. */
  explanation: z.string(),
  /**
   * The exact words in the clause that cause the problem, or null if the model's
   * quote could not be found in the text. Phase 3 searches the document for it.
   */
  quote: z.string().nullable(),
  /** The playbook's preferred wording for this rule: the citation for any suggested fix. */
  preferredLanguage: z.string(),
  /** Up to 2 clauses from real contracts (CUAD) on the same topic, found by keyword search. */
  precedents: z.array(Precedent).max(2),
});
export type RiskFlag = z.infer<typeof RiskFlag>;

/** What the server returns. */
export const ClauseAnalysis = z.object({
  reviewId: z.string(),
  clauseType: DetectedClauseType,
  clauseTypeLabel: z.string(),
  /** Sorted by severity, high first. */
  flags: z.array(RiskFlag),
  playbook: z.object({ id: z.string(), version: z.number().int() }),
  model: z.string(),
  /** True when the answer came from the server's cache (instant and free). */
  cached: z.boolean(),
});
export type ClauseAnalysis = z.infer<typeof ClauseAnalysis>;

// ---------------------------------------------------------------------------
// Phase 3: redlines
// ---------------------------------------------------------------------------

/**
 * One small change to the clause. Two kinds, so Word can show each as a clean
 * tracked change instead of deleting and retyping text that didn't change:
 *  - replace: strike `find`, insert `replace`;
 *  - insert_after: keep `anchor`, insert `text` right after it (for missing protections).
 * `find` and `anchor` are the document's exact characters and occur once in the clause.
 */
export const RedlineEdit = z.discriminatedUnion("type", [
  z.object({ type: z.literal("replace"), find: z.string().min(1), replace: z.string() }),
  z.object({ type: z.literal("insert_after"), anchor: z.string().min(1), text: z.string().min(1) }),
]);
export type RedlineEdit = z.infer<typeof RedlineEdit>;

export const SuggestRedlineInput = z.object({
  reviewId: z.string(),
  /** The same clause text that was analyzed. */
  clauseText: AnalyzeClauseInput.shape.text,
  playbook: z.object({ id: z.string(), version: z.number().int() }),
  ruleId: z.string(),
  /** The flag's explanation, so the redline fixes the problem that was found. */
  explanation: z.string().max(2_000),
});
export type SuggestRedlineInput = z.infer<typeof SuggestRedlineInput>;

export const RedlineSuggestion = z.object({
  ruleId: z.string(),
  edits: z.array(RedlineEdit).min(1),
  /** One sentence describing the change, used in the Word comment. */
  summary: z.string(),
});
export type RedlineSuggestion = z.infer<typeof RedlineSuggestion>;
