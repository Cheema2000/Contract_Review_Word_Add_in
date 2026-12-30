import { BUNDLED_PLAYBOOKS, BUNDLED_PRECEDENTS } from "@contract-review/shared/bundled";
import { loadEnv } from "./env.js";
import {
  connectMongo,
  MongoAnalysisCache,
  MongoPlaybookRepository,
  MongoPrecedentRepository,
  MongoReviewRepository,
} from "./db/mongo.js";
import { CachedAnalyzer } from "./llm/cached.js";
import { ClaudeAnalyzer } from "./llm/claude.js";
import { createApp } from "./app.js";

/** Composition root: the one place that creates the real dependencies and wires them up. */
async function main() {
  const env = loadEnv();

  const { client, db } = await connectMongo(env.MONGODB_URI, env.MONGODB_DB);
  console.log(`Connected to MongoDB database "${env.MONGODB_DB}"`);

  const playbooks = new MongoPlaybookRepository(db);
  for (const playbook of BUNDLED_PLAYBOOKS) {
    await playbooks.upsert(playbook); // idempotent seed
    console.log(`Seeded playbook ${playbook.id} v${playbook.version} (${playbook.rules.length} rules)`);
  }

  const precedents = new MongoPrecedentRepository(db);
  await precedents.upsertMany(BUNDLED_PRECEDENTS); // idempotent seed
  console.log(`Seeded ${BUNDLED_PRECEDENTS.length} CUAD precedents`);

  const app = createApp({
    playbooks,
    reviews: new MongoReviewRepository(db),
    // Claude (with timeout + retries) wrapped in the analysis cache.
    analyzer: new CachedAnalyzer(new ClaudeAnalyzer(env.CLAUDE_MODEL), new MongoAnalysisCache(db), env.CLAUDE_MODEL),
    precedents,
  }, { corsOrigins: env.CORS_ORIGINS });

  const server = app.listen(env.PORT, () => {
    console.log(`API listening on http://localhost:${env.PORT}/trpc (model: ${env.CLAUDE_MODEL})`);
  });

  // Close connections cleanly on Ctrl+C or when tsx restarts the process.
  const shutdown = () => {
    server.close();
    void client.close();
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}

main().catch((err) => {
  console.error("Server failed to start:", err instanceof Error ? err.message : err);
  process.exit(1);
});
