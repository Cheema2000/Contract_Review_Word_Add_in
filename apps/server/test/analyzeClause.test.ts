import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { TRPCError } from "@trpc/server";
import { BUNDLED_PLAYBOOKS } from "@contract-review/shared/bundled";
import type { Playbook } from "@contract-review/shared";
import { appRouter } from "../src/index.js";
import { createApp } from "../src/app.js";
import { MemoryPlaybookRepository, MemoryReviewRepository } from "../src/db/memory.js";
import {
  AnalyzerError,
  buildModelOutputSchema,
  buildSystemPrompt,
  type AnalyzerResult,
  type ClauseAnalyzer,
  type ModelOutput,
} from "../src/llm/analyzer.js";
import { quoteIsInText } from "../src/review/analyzeClause.js";

const PLAYBOOK = BUNDLED_PLAYBOOKS[0]!;

// Word typically uses curly apostrophes, which is exactly what trips up naive matching.
const CLAUSE =
  "IN NO EVENT SHALL VENDOR’S TOTAL LIABILITY EXCEED THREE TIMES (3X) THE FEES PAID UNDER THIS AGREEMENT. " +
  "Customer may recover all damages, including lost profits.";

/** Returns a canned answer and records what it was asked. */
class FakeAnalyzer implements ClauseAnalyzer {
  calls: { text: string; playbook: Playbook }[] = [];
  constructor(private readonly respond: () => ModelOutput | Promise<ModelOutput>) {}
  async analyze(text: string, playbook: Playbook): Promise<AnalyzerResult> {
    this.calls.push({ text, playbook });
    return {
      output: await this.respond(),
      model: "fake-model",
      usage: { inputTokens: 100, outputTokens: 50, cacheReadTokens: 0 },
    };
  }
}

function setup(respond: () => ModelOutput | Promise<ModelOutput>) {
  const playbooks = new MemoryPlaybookRepository();
  void playbooks.upsert(PLAYBOOK);
  const reviews = new MemoryReviewRepository();
  const analyzer = new FakeAnalyzer(respond);
  const ctx = { playbooks, reviews, analyzer };
  return { ...ctx, caller: appRouter.createCaller(ctx) };
}

describe("review.analyzeClause", () => {
  it("returns flags with severity and title from the playbook, high severity first", async () => {
    const { caller } = setup(() => ({
      clauseType: "limitation_of_liability",
      flags: [
        { ruleId: "LOL-03", explanation: "Lost profits are recoverable.", quote: "including lost profits" },
        // Straight apostrophe here, curly in the clause: must still match.
        { ruleId: "LOL-02", explanation: "Cap is 3x fees.", quote: "VENDOR'S TOTAL LIABILITY EXCEED THREE TIMES (3X)" },
      ],
    }));

    const result = await caller.review.analyzeClause({ text: CLAUSE, playbookId: "vendor-saas" });

    expect(result.clauseType).toBe("limitation_of_liability");
    expect(result.clauseTypeLabel).toBe("Limitation of Liability");
    expect(result.playbook).toEqual({ id: "vendor-saas", version: 1 });
    expect(result.flags.map((f) => [f.ruleId, f.severity])).toEqual([
      ["LOL-02", "high"],
      ["LOL-03", "medium"],
    ]);
    expect(result.flags[0]!.ruleTitle).toBe("Cap no higher than 12 months' fees");
    expect(result.flags[0]!.quote).not.toBeNull();
  });

  it("replaces a quote that is not in the clause with null", async () => {
    const { caller } = setup(() => ({
      clauseType: "limitation_of_liability",
      flags: [{ ruleId: "LOL-02", explanation: "Cap too high.", quote: "liability shall be unlimited" }],
    }));
    const result = await caller.review.analyzeClause({ text: CLAUSE, playbookId: "vendor-saas" });
    expect(result.flags[0]!.quote).toBeNull();
  });

  it("keeps a rule flagged twice only once", async () => {
    const { caller } = setup(() => ({
      clauseType: "limitation_of_liability",
      flags: [
        { ruleId: "LOL-02", explanation: "First.", quote: "THREE TIMES" },
        { ruleId: "LOL-02", explanation: "Duplicate.", quote: "THREE TIMES" },
      ],
    }));
    const result = await caller.review.analyzeClause({ text: CLAUSE, playbookId: "vendor-saas" });
    expect(result.flags).toHaveLength(1);
  });

  it("saves the review with its playbook version, hash and usage", async () => {
    const { caller, reviews } = setup(() => ({ clauseType: "other", flags: [] }));
    const result = await caller.review.analyzeClause({ text: CLAUSE, playbookId: "vendor-saas" });

    expect(result.clauseTypeLabel).toBe("Other");
    expect(reviews.saved).toHaveLength(1);
    const saved = reviews.saved[0]!;
    expect(saved.id).toBe(result.reviewId);
    expect(saved.playbookVersion).toBe(1);
    expect(saved.clauseHash).toMatch(/^[0-9a-f]{64}$/);
    expect(saved.usage.inputTokens).toBe(100);
  });

  it("uses the newest version of the playbook", async () => {
    const { caller, playbooks, analyzer } = setup(() => ({ clauseType: "other", flags: [] }));
    await playbooks.upsert({ ...PLAYBOOK, version: 2 });
    const result = await caller.review.analyzeClause({ text: CLAUSE, playbookId: "vendor-saas" });
    expect(result.playbook.version).toBe(2);
    expect(analyzer.calls[0]!.playbook.version).toBe(2);
  });

  it("rejects a selection that is too short, without calling the model", async () => {
    const { caller, analyzer } = setup(() => ({ clauseType: "other", flags: [] }));
    await expect(caller.review.analyzeClause({ text: "Short.", playbookId: "vendor-saas" })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    expect(analyzer.calls).toHaveLength(0);
  });

  it("returns NOT_FOUND for an unknown playbook", async () => {
    const { caller } = setup(() => ({ clauseType: "other", flags: [] }));
    await expect(caller.review.analyzeClause({ text: CLAUSE, playbookId: "nope" })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });

  it("maps model errors to friendly tRPC errors", async () => {
    const { caller } = setup(() => {
      throw new AnalyzerError("Too many requests to Claude.", "rate_limit");
    });
    const err = await caller.review.analyzeClause({ text: CLAUSE, playbookId: "vendor-saas" }).catch((e) => e);
    expect(err).toBeInstanceOf(TRPCError);
    expect(err.code).toBe("TOO_MANY_REQUESTS");
    expect(err.message).toBe("Too many requests to Claude.");
  });
});

describe("model output schema", () => {
  const schema = buildModelOutputSchema(PLAYBOOK);

  it("accepts real rule ids", () => {
    expect(schema.safeParse({ clauseType: "governing_law", flags: [{ ruleId: "GOV-01", explanation: "x", quote: "y" }] }).success).toBe(true);
  });

  it("rejects a rule id that is not in the playbook", () => {
    expect(schema.safeParse({ clauseType: "governing_law", flags: [{ ruleId: "GOV-99", explanation: "x", quote: "y" }] }).success).toBe(false);
  });
});

describe("system prompt", () => {
  const prompt = buildSystemPrompt(PLAYBOOK);

  it("lists every rule", () => {
    for (const rule of PLAYBOOK.rules) expect(prompt).toContain(rule.id);
  });

  it("is identical across calls, so it can be cached", () => {
    expect(buildSystemPrompt(PLAYBOOK)).toBe(prompt);
  });
});

describe("quoteIsInText", () => {
  it("ignores curly quotes, dashes and extra whitespace", () => {
    expect(quoteIsInText(`Vendor's  fees – annual`, `the Vendor’s fees - annual`)).toBe(true);
  });
  it("rejects an empty quote", () => {
    expect(quoteIsInText("  ", "anything")).toBe(false);
  });
});

describe("HTTP: the add-in's view of the API", () => {
  let server: Server;
  let base: string;

  beforeEach(async () => {
    const { playbooks, reviews, analyzer } = setup(() => ({
      clauseType: "limitation_of_liability",
      flags: [{ ruleId: "LOL-02", explanation: "Cap is 3x fees.", quote: "THREE TIMES (3X)" }],
    }));
    server = createApp({ playbooks, reviews, analyzer }).listen(0);
    await new Promise((resolve) => server.once("listening", resolve));
    base = `http://localhost:${(server.address() as AddressInfo).port}`;
  });
  afterEach(() => server.close());

  it("serves POST /trpc/review.analyzeClause", async () => {
    const res = await fetch(`${base}/trpc/review.analyzeClause`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: CLAUSE, playbookId: "vendor-saas" }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.result.data.flags[0].ruleId).toBe("LOL-02");
  });

  it("answers 400 with a readable message for invalid input", async () => {
    const res = await fetch(`${base}/trpc/review.analyzeClause`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: "Short.", playbookId: "vendor-saas" }),
    });
    expect(res.status).toBe(400);
    expect(JSON.stringify(await res.json())).toContain("at least 20 characters");
  });
});
