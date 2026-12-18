import { z } from "zod";
import { ClauseType, Severity } from "./playbook.js";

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
});
export type ClauseAnalysis = z.infer<typeof ClauseAnalysis>;
