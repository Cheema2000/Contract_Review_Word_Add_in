import type { CuadCategory, DetectedClauseType, Playbook, Precedent, RedlineEdit, RiskFlag } from "@contract-review/shared";

/**
 * The review logic depends on these interfaces, not on MongoDB. Production uses the
 * Mongo versions (mongo.ts); tests use the in-memory versions (memory.ts). This is
 * the "repository pattern": storage is a detail you can swap.
 */

export interface PlaybookRepository {
  /** The newest version of a playbook, or null if no playbook has that id. */
  getLatest(id: string): Promise<Playbook | null>;
  /** One exact version: a redline must use the same rules as the analysis it fixes. */
  getVersion(id: string, version: number): Promise<Playbook | null>;
  /** Store one version. Storing the same id + version again replaces it. */
  upsert(playbook: Playbook): Promise<void>;
}

/** Everything we keep about one analysis. */
export interface NewReview {
  playbookId: string;
  playbookVersion: number;
  clauseText: string;
  /** sha256 of the clause text. Phase 7 uses (hash, playbook version) as a cache key. */
  clauseHash: string;
  clauseType: DetectedClauseType;
  flags: RiskFlag[];
  model: string;
  usage: { inputTokens: number; outputTokens: number; cacheReadTokens: number };
  latencyMs: number;
  /** Served from the analysis cache (no model call, no cost). */
  cached: boolean;
  createdAt: Date;
}

/** A redline the lawyer asked for, kept with the review it belongs to. */
export interface RedlineRecord {
  ruleId: string;
  edits: RedlineEdit[];
  summary: string;
  model: string;
  createdAt: Date;
}

export interface ReviewRepository {
  /** Saves the review and returns its id. */
  insert(review: NewReview): Promise<string>;
  /** Appends a redline to a review. Unknown review ids are ignored. */
  addRedline(reviewId: string, redline: RedlineRecord): Promise<void>;
}

export interface PrecedentRepository {
  /**
   * Keyword search: the precedents that best match `query`, limited to `categories`
   * (an empty list searches every category). Best match first.
   */
  search(query: string, categories: readonly CuadCategory[], limit: number): Promise<Precedent[]>;
  /** Insert or replace precedents by id. */
  upsertMany(precedents: Precedent[]): Promise<void>;
}
