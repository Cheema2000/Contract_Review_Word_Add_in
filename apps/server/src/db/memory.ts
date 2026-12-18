import type { Playbook } from "@contract-review/shared";
import type { NewReview, PlaybookRepository, ReviewRepository } from "./repositories.js";

/** In-memory storage for tests. Same behaviour as the Mongo versions, no database. */

export class MemoryPlaybookRepository implements PlaybookRepository {
  private readonly versions: Playbook[] = [];

  async getLatest(id: string): Promise<Playbook | null> {
    const matching = this.versions.filter((p) => p.id === id);
    return matching.sort((a, b) => b.version - a.version)[0] ?? null;
  }

  async upsert(playbook: Playbook): Promise<void> {
    const i = this.versions.findIndex((p) => p.id === playbook.id && p.version === playbook.version);
    if (i >= 0) this.versions[i] = playbook;
    else this.versions.push(playbook);
  }
}

export class MemoryReviewRepository implements ReviewRepository {
  readonly saved: (NewReview & { id: string })[] = [];

  async insert(review: NewReview): Promise<string> {
    const id = `review-${this.saved.length + 1}`;
    this.saved.push({ ...review, id });
    return id;
  }
}
