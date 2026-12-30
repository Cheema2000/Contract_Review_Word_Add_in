import { describe, expect, it } from "vitest";
import type { ClauseAnalysis, RiskFlag, Severity } from "@contract-review/shared";
import { buildDocumentReview } from "../src/taskpane/issues";
import { prettyContractName } from "../src/taskpane/format";

const flag = (ruleId: string, severity: Severity): RiskFlag => ({
  ruleId,
  ruleTitle: ruleId,
  severity,
  explanation: "",
  quote: null,
  preferredLanguage: "",
  precedents: [],
});

const analysis = (reviewId: string, flags: RiskFlag[]): ClauseAnalysis => ({
  reviewId,
  clauseType: "other",
  clauseTypeLabel: "Other",
  flags,
  playbook: { id: "vendor-saas", version: 1 },
  model: "m",
  cached: false,
});

const ok = (value: ClauseAnalysis): PromiseSettledResult<ClauseAnalysis> => ({ status: "fulfilled", value });

describe("buildDocumentReview", () => {
  it("ranks by severity, then document order, with keys unique across paragraphs", () => {
    const review = buildDocumentReview(
      ["p0", "p1", "p2"],
      [
        ok(analysis("r0", [flag("GOV-01", "medium")])),
        ok(analysis("r1", [flag("LOL-03", "medium"), flag("LOL-02", "high")])),
        ok(analysis("r2", [flag("LOL-02", "high")])),
      ],
    );
    expect(review.issues.map((i) => [i.clause, i.flag.ruleId])).toEqual([
      ["p1", "LOL-02"],
      ["p2", "LOL-02"],
      ["p0", "GOV-01"],
      ["p1", "LOL-03"],
    ]);
    expect(new Set(review.issues.map((i) => i.key)).size).toBe(4);
    expect(review.scanned).toBe(3);
  });

  it("counts failed clauses and keeps the first error", () => {
    const boom = new Error("boom");
    const review = buildDocumentReview(
      ["p0", "p1", "p2"],
      [{ status: "rejected", reason: boom }, ok(analysis("r1", [])), { status: "rejected", reason: new Error("later") }],
    );
    expect(review.failed).toEqual({ count: 2, firstError: boom });
    expect(review.issues).toEqual([]);
  });
});

describe("prettyContractName", () => {
  it("shortens CUAD's filing-style names", () => {
    expect(prettyContractName("UpjohnInc_20200121_10-12G_EX-2.6_11948692_EX-2.6_Manufacturing Agreement_ Supply Agreement")).toBe(
      "UpjohnInc · Supply Agreement",
    );
    expect(prettyContractName("LIMEENERGYCO_09_09_1999-EX-10-DISTRIBUTOR AGREEMENT")).toBe("LIMEENERGYCO · Distributor Agreement");
  });
});
