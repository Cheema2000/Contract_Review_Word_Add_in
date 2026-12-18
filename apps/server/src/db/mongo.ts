import { MongoClient, type Collection, type Db } from "mongodb";
import { Playbook } from "@contract-review/shared";
import type { NewReview, PlaybookRepository, ReviewRepository } from "./repositories.js";

/**
 * MongoDB schema
 *
 * playbooks: one document per playbook VERSION, _id = "vendor-saas@v1".
 *   Old versions are never overwritten, so every saved review can still be traced
 *   back to the exact rules that produced it.
 *
 * reviews: one document per analysis. It REFERENCES its playbook by (id, version)
 *   rather than embedding a copy of all 14 rules. Each flag EMBEDS the rule title and
 *   severity it needs to display, so showing a review takes a single read.
 */

type PlaybookDoc = Playbook & { _id: string; createdAt: Date };
type ReviewDoc = NewReview;

export async function connectMongo(uri: string, dbName: string): Promise<{ client: MongoClient; db: Db }> {
  const client = new MongoClient(uri, { appName: "contract-review", serverSelectionTimeoutMS: 10_000 });
  await client.connect();
  const db = client.db(dbName);
  await ensureIndexes(db);
  return { client, db };
}

/** Idempotent: creating an index that already exists does nothing. */
async function ensureIndexes(db: Db): Promise<void> {
  await db.collection<PlaybookDoc>("playbooks").createIndex({ id: 1, version: -1 }, { unique: true });
  const reviews = db.collection<ReviewDoc>("reviews");
  await reviews.createIndex({ createdAt: -1 }); // "my recent reviews"
  await reviews.createIndex({ clauseHash: 1, playbookId: 1, playbookVersion: 1 }); // Phase 7 cache lookups
}

export class MongoPlaybookRepository implements PlaybookRepository {
  private readonly col: Collection<PlaybookDoc>;
  constructor(db: Db) {
    this.col = db.collection<PlaybookDoc>("playbooks");
  }

  async getLatest(id: string): Promise<Playbook | null> {
    const doc = await this.col.find({ id }).sort({ version: -1 }).limit(1).next();
    if (!doc) return null;
    const { _id, createdAt, ...playbook } = doc;
    // Data from the database is validated like any other input.
    return Playbook.parse(playbook);
  }

  async upsert(playbook: Playbook): Promise<void> {
    const _id = `${playbook.id}@v${playbook.version}`;
    await this.col.updateOne(
      { _id },
      { $set: { ...playbook }, $setOnInsert: { createdAt: new Date() } },
      { upsert: true },
    );
  }
}

export class MongoReviewRepository implements ReviewRepository {
  private readonly col: Collection<ReviewDoc>;
  constructor(db: Db) {
    this.col = db.collection<ReviewDoc>("reviews");
  }

  async insert(review: NewReview): Promise<string> {
    const { insertedId } = await this.col.insertOne({ ...review });
    return insertedId.toHexString();
  }
}
