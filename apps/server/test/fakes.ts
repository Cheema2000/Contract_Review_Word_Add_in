import { BUNDLED_PLAYBOOKS, BUNDLED_PRECEDENTS } from "@contract-review/shared/bundled";
import type { Playbook, PlaybookRule } from "@contract-review/shared";
import { appRouter } from "../src/index.js";
import { MemoryPlaybookRepository, MemoryPrecedentRepository, MemoryReviewRepository } from "../src/db/memory.js";
import type {
  AnalyzerResult,
  ClauseAnalyzer,
  ModelOutput,
  RedlineModelOutput,
  RedlineResult,
} from "../src/llm/analyzer.js";

export const PLAYBOOK = BUNDLED_PLAYBOOKS[0]!;

type Respond<T> = () => T | Promise<T>;
const USAGE = { inputTokens: 100, outputTokens: 50, cacheReadTokens: 0 };

/** Returns canned answers and records what it was asked. */
export class FakeAnalyzer implements ClauseAnalyzer {
  analyzeCalls: { text: string; playbook: Playbook }[] = [];
  redlineCalls: { text: string; playbook: Playbook; rule: PlaybookRule; explanation: string }[] = [];

  constructor(
    private readonly respondAnalyze: Respond<ModelOutput> = () => ({ clauseType: "other", flags: [] }),
    private readonly respondRedline: Respond<RedlineModelOutput> = () => ({ summary: "", edits: [] }),
  ) {}

  async analyze(text: string, playbook: Playbook): Promise<AnalyzerResult> {
    this.analyzeCalls.push({ text, playbook });
    return { output: await this.respondAnalyze(), model: "fake-model", usage: USAGE };
  }

  async suggestRedline(text: string, playbook: Playbook, rule: PlaybookRule, explanation: string): Promise<RedlineResult> {
    this.redlineCalls.push({ text, playbook, rule, explanation });
    return { output: await this.respondRedline(), model: "fake-model", usage: USAGE };
  }
}

/** Real router + in-memory storage + fake model. */
export function setup(opts: { analyze?: Respond<ModelOutput>; redline?: Respond<RedlineModelOutput> } = {}) {
  const playbooks = new MemoryPlaybookRepository();
  void playbooks.upsert(PLAYBOOK);
  const reviews = new MemoryReviewRepository();
  const analyzer = new FakeAnalyzer(opts.analyze, opts.redline);
  const precedents = new MemoryPrecedentRepository();
  void precedents.upsertMany(BUNDLED_PRECEDENTS);
  const ctx = { playbooks, reviews, analyzer, precedents };
  return { ...ctx, caller: appRouter.createCaller(ctx) };
}
