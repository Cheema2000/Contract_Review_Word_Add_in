import { createTRPCClient, httpBatchLink } from "@trpc/client";
// `import type`: only the router's TYPE crosses into the add-in, never server code.
import type { AppRouter } from "@contract-review/server";

/**
 * A fully typed client for the server. `api.review.analyzeClause.mutate(...)` has the
 * server's input and output types, with no hand-written API client or duplicated types.
 *
 * The URL is relative: in development, webpack's dev server proxies /trpc to the API
 * on port 4000 (see webpack.config.js), so the browser sees a single HTTPS origin.
 */
export const api = createTRPCClient<AppRouter>({
  links: [httpBatchLink({ url: "/trpc" })],
});

/** The playbook the pane reviews with. A picker can replace this later. */
export const PLAYBOOK_ID = "vendor-saas";
