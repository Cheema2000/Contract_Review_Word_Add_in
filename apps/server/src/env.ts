import { z } from "zod";

/**
 * Configuration comes from environment variables, validated once at startup.
 * A missing or malformed value stops the server immediately with a clear message,
 * instead of failing later in the middle of a request.
 */

// Load apps/server/.env if it exists (Node 21+). Real environment variables win.
try {
  process.loadEnvFile(new URL("../.env", import.meta.url));
} catch {
  // No .env file: rely on the real environment.
}

const EnvSchema = z.object({
  PORT: z.coerce.number().int().positive().default(4000),
  MONGODB_URI: z
    .string({ error: "MONGODB_URI is not set. Copy apps/server/.env.example to apps/server/.env and fill it in." })
    .regex(/^mongodb(\+srv)?:\/\//, "MONGODB_URI must start with mongodb:// or mongodb+srv://"),
  MONGODB_DB: z.string().default("contract_review"),
  CLAUDE_MODEL: z.string().default("claude-opus-5-5"),
  /** Comma-separated browser origins allowed to call the API (production add-in host). */
  CORS_ORIGINS: z
    .string()
    .default("")
    .transform((s) => s.split(",").map((o) => o.trim().replace(/\/$/, "")).filter(Boolean)),
  // The Anthropic SDK reads ANTHROPIC_API_KEY (or an `ant auth login` profile) by itself,
  // so it is deliberately not listed here: we never handle the key in our own code.
});

export type Env = z.infer<typeof EnvSchema>;

export function loadEnv(): Env {
  const result = EnvSchema.safeParse(process.env);
  if (!result.success) {
    console.error("Invalid server configuration:\n" + z.prettifyError(result.error));
    process.exit(1);
  }
  return result.data;
}
