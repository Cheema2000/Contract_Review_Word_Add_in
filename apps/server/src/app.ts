import express from "express";
import { createExpressMiddleware } from "@trpc/server/adapters/express";
import { appRouter, type Context } from "./index.js";

/** Builds the Express app. Kept separate from main.ts so tests can create it too. */
export function createApp(deps: Context) {
  const app = express();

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
