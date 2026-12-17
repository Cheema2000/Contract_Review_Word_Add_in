import { describe, expect, it } from "vitest";
import playbookJson from "../playbooks/vendor-saas-v1.json";
import { Playbook, rulesForClauseType } from "../src/playbook.js";

// A deep copy we can break on purpose in each test.
const fresh = () => structuredClone(playbookJson);

describe("vendor-saas playbook", () => {
  it("is valid", () => {
    const result = Playbook.safeParse(playbookJson);
    expect(result.success, result.success ? "" : result.error.message).toBe(true);
  });

  it("has between 10 and 15 rules", () => {
    const pb = Playbook.parse(playbookJson);
    expect(pb.rules.length).toBeGreaterThanOrEqual(10);
    expect(pb.rules.length).toBeLessThanOrEqual(15);
  });

  it("returns only the rules for one clause type", () => {
    const pb = Playbook.parse(playbookJson);
    const ids = rulesForClauseType(pb, "limitation_of_liability").map((r) => r.id);
    expect(ids).toEqual(["LOL-01", "LOL-02", "LOL-03"]);
  });
});

describe("Playbook schema rejects", () => {
  it("duplicate rule ids", () => {
    const pb = fresh();
    pb.rules[1]!.id = pb.rules[0]!.id;
    expect(Playbook.safeParse(pb).success).toBe(false);
  });

  it("an unknown severity", () => {
    const pb = fresh();
    (pb.rules[0] as { severity: string }).severity = "critical";
    expect(Playbook.safeParse(pb).success).toBe(false);
  });

  it("a CUAD category that does not exist", () => {
    const pb = fresh();
    pb.clauseTypes[0]!.cuadCategories = ["Liability Cap"];
    expect(Playbook.safeParse(pb).success).toBe(false);
  });

  it("a clause type with no rules", () => {
    const pb = fresh();
    pb.rules = pb.rules.filter((r) => r.clauseType !== "non_compete");
    expect(Playbook.safeParse(pb).success).toBe(false);
  });

  it("a badly formatted rule id", () => {
    const pb = fresh();
    pb.rules[0]!.id = "liability-1";
    expect(Playbook.safeParse(pb).success).toBe(false);
  });
});
