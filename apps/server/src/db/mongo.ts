import { MongoClient, ObjectId, type Collection, type Db } from "mongodb";
import { Playbook, type CuadCategory, type Precedent } from "@contract-review/shared";
import type { NewReview, PlaybookRepository, PrecedentRepository, RedlineRecord, ReviewRepository } from "./repositories.js";
import type { AnalysisCache } from "../llm/cached.js";
import type { AnalyzerResult } from "../llm/analyzer.js";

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
 *
 * analysis_cache: _id = sha256(prompt version, model, playbook id + version, clause).
 *   A TTL index expires entries after 30 days.
 *
 * precedents: ~100 CUAD clauses, _id = precedent id, with a TEXT index on `text`.
 *   A text index tokenizes and stems English words, so "$text" search finds clauses
 *   sharing words with the query and ranks them by relevance (textScore).
 */

type PlaybookDoc = Playbook & { _id: string; createdAt: Date };
type ReviewDoc = NewReview & { redlines: RedlineRecord[] };
type PrecedentDoc = Omit<Precedent, "id"> & { _id: string };
type CacheDoc = { _id: string; value: AnalyzerResult; createdAt: Date };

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
  await reviews.createIndex({ clauseHash: 1, playbookId: 1, playbookVersion: 1 }); // cache lookups (Phase B)
  // One text index per collection. The category filter is applied to its matches.
  await db.collection<PrecedentDoc>("precedents").createIndex({ text: "text" }, { default_language: "english" });
  // TTL index: MongoDB deletes cache entries 30 days after they were written.
  await db.collection<CacheDoc>("analysis_cache").createIndex({ createdAt: 1 }, { expireAfterSeconds: 30 * 24 * 3600 });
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

  async getVersion(id: string, version: number): Promise<Playbook | null> {
    const doc = await this.col.findOne({ _id: `${id}@v${version}` });
    if (!doc) return null;
    const { _id, createdAt, ...playbook } = doc;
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
    const { insertedId } = await this.col.insertOne({ ...review, redlines: [] });
    return insertedId.toHexString();
  }

  async addRedline(reviewId: string, redline: RedlineRecord): Promise<void> {
    if (!ObjectId.isValid(reviewId)) return;
    // $push appends to the embedded array: one write, no read-modify-write race.
    await this.col.updateOne({ _id: new ObjectId(reviewId) }, { $push: { redlines: redline } });
  }
}

export class MongoPrecedentRepository implements PrecedentRepository {
  private readonly col: Collection<PrecedentDoc>;
  constructor(db: Db) {
    this.col = db.collection<PrecedentDoc>("precedents");
  }

  async search(query: string, categories: readonly CuadCategory[], limit: number): Promise<Precedent[]> {
    // $text ORs the query's words, so a few hundred characters of the clause is plenty.
    const text = query.slice(0, 1_000);
    if (!text.trim()) return [];
    const filter = categories.length > 0 ? { category: { $in: [...categories] } } : {};
    const docs = await this.col
      .find({ ...filter, $text: { $search: text } }, { projection: { score: { $meta: "textScore" } } })
      .sort({ score: { $meta: "textScore" } })
      .limit(limit)
      .toArray();
    return docs.map(({ _id, category, contract, text }) => ({ id: _id, category, contract, text }));
  }

  async upsertMany(precedents: Precedent[]): Promise<void> {
    if (precedents.length === 0) return;
    await this.col.bulkWrite(
      precedents.map(({ id, ...rest }) => ({ replaceOne: { filter: { _id: id }, replacement: rest, upsert: true } })),
    );
  }
}

export class MongoAnalysisCache implements AnalysisCache {
  private readonly col: Collection<CacheDoc>;
  constructor(db: Db) {
    this.col = db.collection<CacheDoc>("analysis_cache");
  }

  async get(key: string): Promise<AnalyzerResult | null> {
    return (await this.col.findOne({ _id: key }))?.value ?? null;
  }

  async set(key: string, value: AnalyzerResult): Promise<void> {
    await this.col.replaceOne({ _id: key }, { value, createdAt: new Date() }, { upsert: true });
  }
}
