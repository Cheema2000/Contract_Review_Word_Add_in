import type { CuadCategory, Playbook, Precedent } from "@contract-review/shared";
import type { NewReview, PlaybookRepository, PrecedentRepository, RedlineRecord, ReviewRepository } from "./repositories.js";

/** In-memory storage for tests. Same behaviour as the Mongo versions, no database. */

export class MemoryPlaybookRepository implements PlaybookRepository {
  private readonly versions: Playbook[] = [];

  async getLatest(id: string): Promise<Playbook | null> {
    const matching = this.versions.filter((p) => p.id === id);
    return matching.sort((a, b) => b.version - a.version)[0] ?? null;
  }

  async getVersion(id: string, version: number): Promise<Playbook | null> {
    return this.versions.find((p) => p.id === id && p.version === version) ?? null;
  }

  async upsert(playbook: Playbook): Promise<void> {
    const i = this.versions.findIndex((p) => p.id === playbook.id && p.version === playbook.version);
    if (i >= 0) this.versions[i] = playbook;
    else this.versions.push(playbook);
  }
}

export class MemoryReviewRepository implements ReviewRepository {
  readonly saved: (NewReview & { id: string; redlines: RedlineRecord[] })[] = [];

  async insert(review: NewReview): Promise<string> {
    const id = `review-${this.saved.length + 1}`;
    this.saved.push({ ...review, id, redlines: [] });
    return id;
  }

  async addRedline(reviewId: string, redline: RedlineRecord): Promise<void> {
    this.saved.find((r) => r.id === reviewId)?.redlines.push(redline);
  }
}

/**
 * Keyword search without a database: score = number of distinct meaningful words the
 * query and the precedent share. Roughly what MongoDB's text index does, minus stemming.
 */
export class MemoryPrecedentRepository implements PrecedentRepository {
  private readonly all = new Map<string, Precedent>();

  async search(query: string, categories: readonly CuadCategory[], limit: number): Promise<Precedent[]> {
    const q = keywords(query);
    return [...this.all.values()]
      .filter((p) => categories.length === 0 || categories.includes(p.category))
      .map((p) => ({ p, score: [...keywords(p.text)].filter((w) => q.has(w)).length }))
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score || a.p.id.localeCompare(b.p.id))
      .slice(0, limit)
      .map((x) => x.p);
  }

  async upsertMany(precedents: Precedent[]): Promise<void> {
    for (const p of precedents) this.all.set(p.id, p);
  }
}

const STOPWORDS = new Set(["this", "that", "with", "from", "shall", "such", "will", "have", "been", "which", "other", "party", "parties", "agreement", "under", "into", "upon", "each", "than", "only", "their", "there", "these", "those", "without"]);

function keywords(text: string): Set<string> {
  return new Set(text.toLowerCase().match(/[a-z]{4,}/g)?.filter((w) => !STOPWORDS.has(w)) ?? []);
}
