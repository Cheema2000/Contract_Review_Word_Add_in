import { describe, expect, it } from "vitest";
import { buildRedlineSystemPrompt } from "../src/llm/analyzer.js";
import { toSafeEdits } from "../src/review/suggestRedline.js";
import { PLAYBOOK, setup } from "./fakes.js";

const CLAUSE =
  "IN NO EVENT SHALL VENDOR’S TOTAL LIABILITY EXCEED THREE TIMES THE FEES PAID UNDER THIS AGREEMENT. " +
  "THIS AGREEMENT IS GOVERNED BY THE LAWS OF TEXAS.";

const INPUT = {
  reviewId: "review-1",
  clauseText: CLAUSE,
  playbook: { id: "vendor-saas", version: 1 },
  ruleId: "LOL-02",
  explanation: "Cap is 3x total fees.",
};

describe("review.suggestRedline", () => {
  it("returns safe edits and records them on the review", async () => {
    const { caller, reviews, analyzer } = setup({
      redline: () => ({
        summary: "Capped liability at 12 months' fees per LOL-02.",
        edits: [
          {
            type: "replace",
            find: "THREE TIMES THE FEES PAID UNDER THIS AGREEMENT",
            replace: "THE FEES PAID AND PAYABLE IN THE TWELVE (12) MONTHS PRECEDING THE CLAIM",
          },
        ],
      }),
    });
    await caller.review.analyzeClause({ text: CLAUSE, playbookId: "vendor-saas" }); // creates review-1

    const result = await caller.review.suggestRedline(INPUT);

    expect(result.ruleId).toBe("LOL-02");
    expect(result.summary).toContain("12 months");
    expect(result.edits).toHaveLength(1);
    expect(analyzer.redlineCalls[0]!.rule.id).toBe("LOL-02");
    expect(analyzer.redlineCalls[0]!.explanation).toBe("Cap is 3x total fees.");
    expect(reviews.saved[0]!.redlines).toHaveLength(1);
    expect(reviews.saved[0]!.redlines[0]!.ruleId).toBe("LOL-02");
  });

  it("refuses when no edit can be placed safely", async () => {
    const { caller } = setup({
      redline: () => ({ summary: "x", edits: [{ type: "replace", find: "not in the clause", replace: "y" }] }),
    });
    await expect(caller.review.suggestRedline(INPUT)).rejects.toMatchObject({ code: "UNPROCESSABLE_CONTENT" });
  });

  it("returns NOT_FOUND for an unknown rule or playbook version", async () => {
    const { caller } = setup();
    await expect(caller.review.suggestRedline({ ...INPUT, ruleId: "LOL-99" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(caller.review.suggestRedline({ ...INPUT, playbook: { id: "vendor-saas", version: 7 } })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });
});

describe("toSafeEdits", () => {
  it("drops an edit whose text appears more than once (Word could change the wrong one)", () => {
    const edits = toSafeEdits(
      { summary: "", edits: [{ type: "replace", find: "THIS AGREEMENT", replace: "THE AGREEMENT" }] },
      CLAUSE,
    );
    expect(edits).toEqual([]);
  });

  it("swaps in the clause's own characters so Word's search matches", () => {
    const [edit] = toSafeEdits(
      { summary: "", edits: [{ type: "replace", find: "VENDOR'S TOTAL LIABILITY", replace: "EACH PARTY'S TOTAL LIABILITY" }] },
      CLAUSE,
    );
    // Minimized to the changed word, in the document's characters (curly apostrophe).
    expect(edit).toEqual({ type: "replace", find: "VENDOR’S", replace: "EACH PARTY'S" });
  });

  it("shrinks a replacement to the words that change", () => {
    const [edit] = toSafeEdits(
      {
        summary: "",
        edits: [{ type: "replace", find: "EXCEED THREE TIMES THE FEES PAID", replace: "EXCEED THE FEES PAID" }],
      },
      CLAUSE,
    );
    expect(edit).toEqual({ type: "replace", find: "THREE TIMES", replace: "" });
  });

  it("keeps the full edit when the shrunk text would be ambiguous", () => {
    // Shrinking leaves "THIS", which appears twice, so the original edit is kept.
    const [edit] = toSafeEdits(
      { summary: "", edits: [{ type: "replace", find: "UNDER THIS AGREEMENT.", replace: "UNDER THE AGREEMENT." }] },
      CLAUSE,
    );
    expect(edit).toEqual({ type: "replace", find: "UNDER THIS AGREEMENT.", replace: "UNDER THE AGREEMENT." });
  });

  it("turns 'X' → 'X plus more' into a clean insertion after X", () => {
    const [edit] = toSafeEdits(
      {
        summary: "",
        edits: [{ type: "replace", find: "LAWS OF TEXAS.", replace: "LAWS OF TEXAS. DISPUTES GO TO NEW YORK COURTS." }],
      },
      CLAUSE,
    );
    expect(edit).toEqual({ type: "insert_after", anchor: "LAWS OF TEXAS.", text: " DISPUTES GO TO NEW YORK COURTS." });
  });

  it("adds a space before inserted text that would glue onto the anchor", () => {
    const [edit] = toSafeEdits(
      { summary: "", edits: [{ type: "insert_after", anchor: "LAWS OF TEXAS.", text: "NEW SENTENCE." }] },
      CLAUSE,
    );
    expect(edit).toMatchObject({ text: " NEW SENTENCE." });
  });

  it("drops edits that overlap an earlier one and returns the rest in document order", () => {
    const edits = toSafeEdits(
      {
        summary: "",
        edits: [
          { type: "replace", find: "LAWS OF TEXAS", replace: "LAWS OF NEW YORK" },
          { type: "replace", find: "THREE TIMES", replace: "ONE TIMES" },
          { type: "replace", find: "OF TEXAS", replace: "OF DELAWARE" }, // overlaps the first
        ],
      },
      CLAUSE,
    );
    expect(edits.map((e) => (e.type === "replace" ? e.find : e.anchor))).toEqual(["THREE", "TEXAS"]);
  });
});

describe("redline prompt", () => {
  it("includes the rule, its preferred language and fallback", () => {
    const rule = PLAYBOOK.rules.find((r) => r.id === "LOL-02")!;
    const prompt = buildRedlineSystemPrompt(PLAYBOOK, rule);
    expect(prompt).toContain("LOL-02");
    expect(prompt).toContain(rule.preferredLanguage);
    expect(prompt).toContain(rule.fallbackPosition);
  });
});
