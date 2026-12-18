import { initTRPC } from "@trpc/server";
import type { ReviewDeps } from "./review/analyzeClause.js";

/**
 * The context is what every procedure receives besides its input. Ours carries the
 * dependencies (storage, LLM). Phase 7 adds the signed-in user here.
 */
export type Context = ReviewDeps;

const t = initTRPC.context<Context>().create();

export const router = t.router;
export const publicProcedure = t.procedure;
