import { TRPCError } from "@trpc/server";
import { AnalyzeClauseInput, ClauseAnalysis, RedlineSuggestion, SuggestRedlineInput } from "@contract-review/shared";
import { publicProcedure, router } from "./trpc.js";
import { analyzeClause, PlaybookNotFoundError } from "./review/analyzeClause.js";
import { NoSafeEditError, RuleNotFoundError, suggestRedline } from "./review/suggestRedline.js";
import { AnalyzerError } from "./llm/analyzer.js";

const reviewRouter = router({
  /**
   * A mutation, not a query: it has a side effect (it saves a review) and costs money,
   * so it must never be cached or retried automatically the way a GET could be.
   *
   * .input() validates what the client sent; .output() validates what we send back.
   */
  analyzeClause: publicProcedure
    .input(AnalyzeClauseInput)
    .output(ClauseAnalysis)
    .mutation(async ({ ctx, input }) => {
      try {
        return await analyzeClause(ctx, input);
      } catch (err) {
        throw toTRPCError(err, "review.analyzeClause");
      }
    }),

  /** Drafts minimal edits that fix one flagged rule. The add-in applies them as tracked changes. */
  suggestRedline: publicProcedure
    .input(SuggestRedlineInput)
    .output(RedlineSuggestion)
    .mutation(async ({ ctx, input }) => {
      try {
        return await suggestRedline(ctx, input);
      } catch (err) {
        throw toTRPCError(err, "review.suggestRedline");
      }
    }),
});

export const appRouter = router({
  review: reviewRouter,
});

/**
 * Only the TYPE of the router is exported to the add-in. The client gets full
 * autocomplete and type checking for every procedure without importing any server code.
 */
export type AppRouter = typeof appRouter;

function toTRPCError(err: unknown, procedure: string): TRPCError {
  if (err instanceof PlaybookNotFoundError || err instanceof RuleNotFoundError) {
    return new TRPCError({ code: "NOT_FOUND", message: err.message });
  }
  if (err instanceof NoSafeEditError) {
    return new TRPCError({ code: "UNPROCESSABLE_CONTENT", message: err.message });
  }
  if (err instanceof AnalyzerError) {
    const code =
      err.kind === "rate_limit" ? "TOO_MANY_REQUESTS" : err.kind === "refusal" ? "UNPROCESSABLE_CONTENT" : "INTERNAL_SERVER_ERROR";
    return new TRPCError({ code, message: err.message, cause: err });
  }
  console.error(`Unexpected error in ${procedure}:`, err);
  return new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Something went wrong on the server." });
}
