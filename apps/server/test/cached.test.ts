import { describe, expect, it } from "vitest";
import { CachedAnalyzer, MemoryAnalysisCache, cacheKey, type AnalysisCache } from "../src/llm/cached.js";
import { AnalyzerError } from "../src/llm/analyzer.js";
import { appRouter } from "../src/index.js";
import { FakeAnalyzer, PLAYBOOK, setup } from "./fakes.js";

const CLAUSE = "This Agreement is governed by the laws of the State of Texas.";

describe("CachedAnalyzer", () => {
  it("calls the model once for the same clause and playbook version", async () => {
    const inner = new FakeAnalyzer(() => ({ clauseType: "governing_law", flags: [] }));
    const cached = new CachedAnalyzer(inner, new MemoryAnalysisCache(), "model-a");

    const first = await cached.analyze(CLAUSE, PLAYBOOK);
    const second = await cached.analyze(`  ${CLAUSE.replace(/ /g, "   ")}\n`, PLAYBOOK); // whitespace differs

    expect(inner.analyzeCalls).toHaveLength(1);
    expect(first.cached).toBe(false);
    expect(second.cached).toBe(true);
    expect(second.usage.outputTokens).toBe(0); // a cache hit costs nothing
    expect(second.output).toEqual(first.output);
  });

  it("misses when the playbook version, model or text changes", () => {
    const base = cacheKey(CLAUSE, PLAYBOOK, "model-a");
    expect(cacheKey(CLAUSE, { ...PLAYBOOK, version: 2 }, "model-a")).not.toBe(base);
    expect(cacheKey(CLAUSE, PLAYBOOK, "model-b")).not.toBe(base);
    expect(cacheKey(CLAUSE.toUpperCase(), PLAYBOOK, "model-a")).not.toBe(base); // case can matter in contracts
  });

  it("never caches a failure", async () => {
    let calls = 0;
    const inner = new FakeAnalyzer(() => {
      if (++calls === 1) throw new AnalyzerError("rate limited", "rate_limit");
      return { clauseType: "governing_law", flags: [] };
    });
    const cached = new CachedAnalyzer(inner, new MemoryAnalysisCache(), "m");
    await expect(cached.analyze(CLAUSE, PLAYBOOK)).rejects.toThrow("rate limited");
    expect((await cached.analyze(CLAUSE, PLAYBOOK)).cached).toBe(false); // retried, not served from cache
  });

  it("keeps working when the cache itself is down", async () => {
    const broken: AnalysisCache = {
      get: () => Promise.reject(new Error("mongo down")),
      set: () => Promise.reject(new Error("mongo down")),
    };
    const cached = new CachedAnalyzer(new FakeAnalyzer(), broken, "m");
    await expect(cached.analyze(CLAUSE, PLAYBOOK)).resolves.toMatchObject({ cached: false });
  });

  it("reports cached: true through the API and still saves a review", async () => {
    const { playbooks, reviews, precedents, analyzer: inner } = setup({ analyze: () => ({ clauseType: "governing_law", flags: [] }) });
    const analyzer = new CachedAnalyzer(inner, new MemoryAnalysisCache(), "m");
    const caller = appRouter.createCaller({ playbooks, reviews, precedents, analyzer });

    const a = await caller.review.analyzeClause({ text: CLAUSE, playbookId: "vendor-saas" });
    const b = await caller.review.analyzeClause({ text: CLAUSE, playbookId: "vendor-saas" });
    expect([a.cached, b.cached]).toEqual([false, true]);
    expect(reviews.saved.map((r) => r.cached)).toEqual([false, true]);
  });
});
