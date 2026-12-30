import { createHash } from "node:crypto";
import type { Playbook, PlaybookRule } from "@contract-review/shared";
import { PROMPT_VERSION, type AnalyzerResult, type ClauseAnalyzer, type RedlineResult } from "./analyzer.js";

/** Where cached analyses are stored. Mongo in production, a Map in tests. */
export interface AnalysisCache {
  get(key: string): Promise<AnalyzerResult | null>;
  set(key: string, value: AnalyzerResult): Promise<void>;
}

/**
 * Decorator: wraps any ClauseAnalyzer and caches successful analyses.
 *
 * The same clause reviewed against the same playbook version gives the same answer, so
 * re-reviewing a contract (or a clause that appears in many contracts) costs nothing.
 *
 * The key includes everything that can change the answer:
 *   clause text (whitespace-normalized) + playbook id and version + model + prompt version.
 * Editing the prompt without bumping PROMPT_VERSION would serve stale answers, which is
 * why it's in the key.
 *
 * Only successes are cached; errors always go back to the model. Redlines are not cached:
 * they depend on the clause's current text and the flag being fixed.
 */
export class CachedAnalyzer implements ClauseAnalyzer {
  constructor(
    private readonly inner: ClauseAnalyzer,
    private readonly cache: AnalysisCache,
    private readonly model: string,
  ) {}

  async analyze(clauseText: string, playbook: Playbook): Promise<AnalyzerResult> {
    const key = cacheKey(clauseText, playbook, this.model);
    const hit = await this.cache.get(key).catch(warn("read")); // a cache outage must not break reviews
    if (hit) return { ...hit, cached: true, usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 } };

    const result = await this.inner.analyze(clauseText, playbook);
    await this.cache.set(key, { ...result, cached: false }).catch(warn("write"));
    return { ...result, cached: false };
  }

  suggestRedline(clauseText: string, playbook: Playbook, rule: PlaybookRule, explanation: string): Promise<RedlineResult> {
    return this.inner.suggestRedline(clauseText, playbook, rule, explanation);
  }
}

export function cacheKey(clauseText: string, playbook: Playbook, model: string): string {
  const text = clauseText.trim().replace(/\s+/g, " ");
  return createHash("sha256")
    .update(JSON.stringify([PROMPT_VERSION, model, playbook.id, playbook.version, text]))
    .digest("hex");
}

export class MemoryAnalysisCache implements AnalysisCache {
  readonly entries = new Map<string, AnalyzerResult>();
  async get(key: string) {
    return this.entries.get(key) ?? null;
  }
  async set(key: string, value: AnalyzerResult) {
    this.entries.set(key, value);
  }
}

/** Logs a cache failure and turns it into "no value", so the review carries on. */
function warn(op: string) {
  return (err: unknown): null => {
    console.warn(`Analysis cache ${op} failed:`, err instanceof Error ? err.message : err);
    return null;
  };
}
