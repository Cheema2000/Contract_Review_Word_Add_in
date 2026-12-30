import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { TRPCError } from "@trpc/server";
import { createApp } from "../src/app.js";
import { AnalyzerError, buildModelOutputSchema, buildSystemPrompt } from "../src/llm/analyzer.js";
import { PLAYBOOK, setup } from "./fakes.js";

// Word typically uses curly apostrophes, which is exactly what trips up naive matching.
const CLAUSE =
  "IN NO EVENT SHALL VENDOR’S TOTAL LIABILITY EXCEED THREE TIMES (3X) THE FEES PAID UNDER THIS AGREEMENT. " +
  "Customer may recover all damages, including lost profits.";

describe("review.analyzeClause", () => {
  it("returns flags with severity and title from the playbook, high severity first", async () => {
    const { caller } = setup({ analyze: () => ({
      clauseType: "limitation_of_liability",
      flags: [
        { ruleId: "LOL-03", explanation: "Lost profits are recoverable.", quote: "including lost profits" },
        // Straight apostrophe here, curly in the clause: must still match.
        { ruleId: "LOL-02", explanation: "Cap is 3x fees.", quote: "VENDOR'S TOTAL LIABILITY EXCEED THREE TIMES (3X)" },
      ],
    }) });

    const result = await caller.review.analyzeClause({ text: CLAUSE, playbookId: "vendor-saas" });

    expect(result.clauseType).toBe("limitation_of_liability");
    expect(result.clauseTypeLabel).toBe("Limitation of Liability");
    expect(result.playbook).toEqual({ id: "vendor-saas", version: 1 });
    expect(result.flags.map((f) => [f.ruleId, f.severity])).toEqual([
      ["LOL-02", "high"],
      ["LOL-03", "medium"],
    ]);
    expect(result.flags[0]!.ruleTitle).toBe("Cap no higher than 12 months' fees");
    // Returned in the clause's own characters (curly apostrophe), so Word can find it.
    expect(result.flags[0]!.quote).toBe("VENDOR\u2019S TOTAL LIABILITY EXCEED THREE TIMES (3X)");
  });

  it("cites the rule's preferred language and up to 2 CUAD precedents from the rule's categories", async () => {
    const { caller } = setup({ analyze: () => ({
      clauseType: "limitation_of_liability",
      flags: [{ ruleId: "LOL-02", explanation: "Cap is 3x fees.", quote: "THREE TIMES (3X)" }],
    }) });
    const [flag] = (await caller.review.analyzeClause({ text: CLAUSE, playbookId: "vendor-saas" })).flags;

    expect(flag!.preferredLanguage).toBe(PLAYBOOK.rules.find((r) => r.id === "LOL-02")!.preferredLanguage);
    expect(flag!.precedents.length).toBeGreaterThan(0);
    expect(flag!.precedents.length).toBeLessThanOrEqual(2);
    for (const p of flag!.precedents) expect(["Cap On Liability", "Uncapped Liability"]).toContain(p.category);
  });

  it("searches every category for a clause type CUAD doesn't cover (indemnification)", async () => {
    const { caller } = setup({ analyze: () => ({
      clauseType: "indemnification",
      flags: [{ ruleId: "IND-01", explanation: "Indemnity is capped.", quote: "TOTAL LIABILITY" }],
    }) });
    const [flag] = (await caller.review.analyzeClause({ text: CLAUSE, playbookId: "vendor-saas" })).flags;
    expect(flag!.precedents.length).toBeGreaterThan(0);
  });

  it("replaces a quote that is not in the clause with null", async () => {
    const { caller } = setup({ analyze: () => ({
      clauseType: "limitation_of_liability",
      flags: [{ ruleId: "LOL-02", explanation: "Cap too high.", quote: "liability shall be unlimited" }],
    }) });
    const result = await caller.review.analyzeClause({ text: CLAUSE, playbookId: "vendor-saas" });
    expect(result.flags[0]!.quote).toBeNull();
  });

  it("keeps a rule flagged twice only once", async () => {
    const { caller } = setup({ analyze: () => ({
      clauseType: "limitation_of_liability",
      flags: [
        { ruleId: "LOL-02", explanation: "First.", quote: "THREE TIMES" },
        { ruleId: "LOL-02", explanation: "Duplicate.", quote: "THREE TIMES" },
      ],
    }) });
    const result = await caller.review.analyzeClause({ text: CLAUSE, playbookId: "vendor-saas" });
    expect(result.flags).toHaveLength(1);
  });

  it("saves the review with its playbook version, hash and usage", async () => {
    const { caller, reviews } = setup({ analyze: () => ({ clauseType: "other", flags: [] }) });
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
    const { caller, playbooks, analyzer } = setup({ analyze: () => ({ clauseType: "other", flags: [] }) });
    await playbooks.upsert({ ...PLAYBOOK, version: 2 });
    const result = await caller.review.analyzeClause({ text: CLAUSE, playbookId: "vendor-saas" });
    expect(result.playbook.version).toBe(2);
    expect(analyzer.analyzeCalls[0]!.playbook.version).toBe(2);
  });

  it("rejects a selection that is too short, without calling the model", async () => {
    const { caller, analyzer } = setup({ analyze: () => ({ clauseType: "other", flags: [] }) });
    await expect(caller.review.analyzeClause({ text: "Short.", playbookId: "vendor-saas" })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    expect(analyzer.analyzeCalls).toHaveLength(0);
  });

  it("returns NOT_FOUND for an unknown playbook", async () => {
    const { caller } = setup({ analyze: () => ({ clauseType: "other", flags: [] }) });
    await expect(caller.review.analyzeClause({ text: CLAUSE, playbookId: "nope" })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });

  it("maps model errors to friendly tRPC errors", async () => {
    const { caller } = setup({ analyze: () => {
      throw new AnalyzerError("Too many requests to Claude.", "rate_limit");
    } });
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

describe("HTTP: the add-in's view of the API", () => {
  let server: Server;
  let base: string;

  beforeEach(async () => {
    const { playbooks, reviews, analyzer, precedents } = setup({ analyze: () => ({
      clauseType: "limitation_of_liability",
      flags: [{ ruleId: "LOL-02", explanation: "Cap is 3x fees.", quote: "THREE TIMES (3X)" }],
    }) });
    server = createApp({ playbooks, reviews, analyzer, precedents }).listen(0);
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

describe("CORS", () => {
  let server: Server;
  let base: string;
  beforeEach(async () => {
    const { playbooks, reviews, analyzer, precedents } = setup();
    server = createApp({ playbooks, reviews, analyzer, precedents }, { corsOrigins: ["https://addin.example"] }).listen(0);
    await new Promise((resolve) => server.once("listening", resolve));
    base = `http://localhost:${(server.address() as AddressInfo).port}`;
  });
  afterEach(() => server.close());

  const preflight = (origin: string) =>
    fetch(`${base}/trpc/review.analyzeClause`, {
      method: "OPTIONS",
      headers: { origin, "access-control-request-method": "POST", "access-control-request-headers": "content-type" },
    });

  it("allows the configured add-in origin", async () => {
    const res = await preflight("https://addin.example");
    expect(res.status).toBe(204);
    expect(res.headers.get("access-control-allow-origin")).toBe("https://addin.example");
  });

  it("refuses any other origin", async () => {
    const res = await preflight("https://evil.example");
    expect(res.status).toBe(403);
    expect(res.headers.get("access-control-allow-origin")).toBeNull();
  });
});
