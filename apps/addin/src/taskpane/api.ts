import { createTRPCClient, httpLink } from "@trpc/client";
// `import type`: only the router's TYPE crosses into the add-in, never server code.
import type { AppRouter } from "@contract-review/server";

/**
 * A fully typed client for the server. `api.review.analyzeClause.mutate(...)` has the
 * server's input and output types, with no hand-written API client or duplicated types.
 *
 * In development the URL is "/trpc": webpack's dev server proxies it to the API on port
 * 4000, so the browser sees a single HTTPS origin. In production it is the deployed API's
 * full URL, set at build time by API_URL (see webpack.config.js), and the API allows the
 * add-in's origin through CORS.
 */
export const api = createTRPCClient<AppRouter>({
  // httpLink, not httpBatchLink: batching would group the 5 parallel calls of a
  // whole-document review into one HTTP request that answers only when ALL 5 finish,
  // so progress would jump in steps of 5 and one slow clause would hold up the rest.
  links: [httpLink({ url: process.env.API_URL as string })],
});

/** The playbook the pane reviews with. A picker can replace this later. */
export const PLAYBOOK_ID = "vendor-saas";
