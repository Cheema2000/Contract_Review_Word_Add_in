import express from "express";
import { createExpressMiddleware } from "@trpc/server/adapters/express";
import { appRouter, type Context } from "./index.js";

export interface AppOptions {
  /**
   * Origins allowed to call the API from a browser, e.g. "https://you.github.io".
   * In development the add-in's dev server proxies /trpc (same origin), so none are needed.
   * In production the add-in is on a static host and the API elsewhere: different origins.
   */
  corsOrigins?: string[];
}

/** Builds the Express app. Kept separate from main.ts so tests can create it too. */
export function createApp(deps: Context, options: AppOptions = {}) {
  const app = express();
  const allowed = new Set(options.corsOrigins ?? []);

  // CORS, by hand: echo the origin back only if it is on the allow-list, and answer the
  // browser's preflight (OPTIONS) request that precedes a JSON POST from another origin.
  app.use((req, res, next) => {
    const origin = req.headers.origin;
    if (origin && allowed.has(origin)) {
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Vary", "Origin");
      res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
      res.setHeader("Access-Control-Allow-Headers", "content-type");
      res.setHeader("Access-Control-Max-Age", "600");
    }
    if (req.method === "OPTIONS") {
      res.sendStatus(origin && allowed.has(origin) ? 204 : 403);
      return;
    }
    next();
  });

  app.get("/health", (_req, res) => {
    res.json({ ok: true });
  });

  app.use(
    "/trpc",
    createExpressMiddleware({
      router: appRouter,
      createContext: () => deps,
    }),
  );

  return app;
}
