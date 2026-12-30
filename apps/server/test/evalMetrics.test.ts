import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { score, toMarkdown } from "../evals/metrics.js";
import { PLAYBOOK } from "./fakes.js";

describe("eval scoring", () => {
  const report = score([
    { id: "a", expected: { clauseType: "governing_law", flags: ["GOV-01"] }, predicted: { clauseType: "governing_law", flags: ["GOV-01"] } },
    { id: "b", expected: { clauseType: "limitation_of_liability", flags: ["LOL-02", "LOL-03"] }, predicted: { clauseType: "limitation_of_liability", flags: ["LOL-02", "LOL-01"] } },
    { id: "c", expected: { clauseType: "other", flags: [] }, predicted: { clauseType: "governing_law", flags: [] } },
    { id: "d", expected: { clauseType: "other", flags: [] }, predicted: { clauseType: "other", flags: ["GOV-01"] } },
  ]);

  it("computes clause-type accuracy and micro precision/recall", () => {
    expect(report.clauseTypeAccuracy).toBe(0.75);
    expect(report.flags).toMatchObject({ tp: 2, fp: 2, fn: 1 });
    expect(report.flags.precision).toBe(0.5);
    expect(report.flags.recall).toBeCloseTo(2 / 3);
    expect(report.cleanClausesCorrect).toEqual({ correct: 1, total: 2 });
  });

  it("breaks counts down per rule and lists every mistake", () => {
    expect(report.perRule["GOV-01"]).toEqual({ tp: 1, fp: 1, fn: 0 });
    expect(report.perRule["LOL-03"]).toEqual({ tp: 0, fp: 0, fn: 1 });
    expect(report.mistakes.map((m) => `${m.id}:${m.kind}`)).toEqual(["b:falsePositive", "b:falseNegative", "c:clauseType", "d:falsePositive"]);
  });

  it("renders the README table", () => {
    const md = toMarkdown(report, { model: "m", date: "2026-12-30" });
    expect(md).toContain("| Flag precision | 50% (2/4) |");
    expect(md).toContain("| Clause-type accuracy | 75% (3/4) |");
  });

  it("treats 0/0 as perfect, not NaN", () => {
    const empty = score([{ id: "x", expected: { clauseType: "other", flags: [] }, predicted: { clauseType: "other", flags: [] } }]);
    expect(empty.flags.precision).toBe(1);
    expect(empty.flags.recall).toBe(1);
  });
});

describe("gold set", () => {
  const gold = JSON.parse(readFileSync(new URL("../evals/gold.json", import.meta.url), "utf8")) as {
    items: { id: string; text: string; expected: { clauseType: string; flags: string[] } }[];
  };

  it("has 30 items, each labelled with real clause types and rule ids", () => {
    const types = new Set([...PLAYBOOK.clauseTypes.map((t) => t.id), "other"]);
    const rules = new Map(PLAYBOOK.rules.map((r) => [r.id, r.clauseType]));
    expect(gold.items).toHaveLength(30);
    for (const item of gold.items) {
      expect(types.has(item.expected.clauseType), item.id).toBe(true);
      for (const flag of item.expected.flags) expect(rules.has(flag), `${item.id} ${flag}`).toBe(true);
      expect(item.text.length).toBeGreaterThanOrEqual(20); // the API's minimum
    }
    expect(new Set(gold.items.map((i) => i.id)).size).toBe(30);
  });
});
