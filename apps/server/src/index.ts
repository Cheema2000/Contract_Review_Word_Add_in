/**
 * The package's public surface. The add-in imports `type AppRouter` from here, and
 * because it is a type-only import, no server code ends up in the add-in bundle.
 */
export { appRouter, type AppRouter } from "./router.js";
export type { Context } from "./trpc.js";
