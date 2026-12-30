import { SEVERITY_RANK, type ClauseAnalysis, type RiskFlag } from "@contract-review/shared";

/** One flag from a whole-document review, with where it came from. */
export interface Issue<C> {
  /** Unique across the document: the same rule can fire in several paragraphs. */
  key: string;
  clause: C;
  /** Position of the clause among the reviewed paragraphs, from 0. */
  index: number;
  analysis: ClauseAnalysis;
  flag: RiskFlag;
}

export interface DocumentReview<C> {
  issues: Issue<C>[];
  scanned: number;
  /** Clauses answered from the server's cache (instant, free). */
  cachedCount: number;
  /** Clauses whose analysis failed, with the first error, so failures are visible, not silent. */
  failed: { count: number; firstError?: unknown };
}

/**
 * Flattens per-clause results into one list: high severity first, and within the same
 * severity in document order, so the lawyer reads the worst problems top-down.
 */
export function buildDocumentReview<C>(
  clauses: readonly C[],
  results: readonly PromiseSettledResult<ClauseAnalysis>[],
): DocumentReview<C> {
  const issues: Issue<C>[] = [];
  let failedCount = 0;
  let firstError: unknown;
  let cachedCount = 0;

  results.forEach((result, index) => {
    if (result.status === "rejected") {
      failedCount++;
      firstError ??= result.reason;
      return;
    }
    const analysis = result.value;
    if (analysis.cached) cachedCount++;
    for (const flag of analysis.flags) {
      issues.push({ key: `${analysis.reviewId}:${flag.ruleId}`, clause: clauses[index]!, index, analysis, flag });
    }
  });

  issues.sort((a, b) => SEVERITY_RANK[a.flag.severity] - SEVERITY_RANK[b.flag.severity] || a.index - b.index);
  return { issues, scanned: clauses.length, cachedCount, failed: { count: failedCount, firstError } };
}
