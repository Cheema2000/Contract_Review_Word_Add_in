import { describe, expect, it } from "vitest";
import {
  countOccurrences,
  escapeWordSearch,
  leadingWordCandidates,
  locateInOriginal,
  minimizeReplacement,
  normalizeForMatch,
  planWordSearch,
  quoteIsInText,
  WORD_SEARCH_MAX,
} from "../src/text.js";

describe("normalizeForMatch", () => {
  it("unifies quotes, dashes, case and whitespace", () => {
    expect(normalizeForMatch("  Vendor’s “fees” –  annual cap ")).toBe(`vendor's "fees" - annual cap`);
  });
});

describe("locateInOriginal", () => {
  const doc = "The Vendor’s  total liability shall not exceed fees.";

  it("returns the document's own characters for a model-written quote", () => {
    const found = locateInOriginal(doc, "vendor's total LIABILITY");
    expect(found?.text).toBe("Vendor’s  total liability");
    expect(doc.slice(found!.start, found!.end)).toBe(found!.text);
  });

  it("returns null when the text is not there", () => {
    expect(locateInOriginal(doc, "unlimited liability")).toBeNull();
    expect(locateInOriginal(doc, "   ")).toBeNull();
  });

  it("works when the match is at the very end", () => {
    expect(locateInOriginal(doc, "exceed fees.")?.text).toBe("exceed fees.");
  });
});

describe("countOccurrences", () => {
  it("counts normalized, non-overlapping matches", () => {
    expect(countOccurrences("This Agreement. this agreement. THIS AGREEMENT", "this agreement")).toBe(3);
    expect(countOccurrences("abc", "xyz")).toBe(0);
  });
});

describe("quoteIsInText", () => {
  it("ignores curly quotes and spacing", () => {
    expect(quoteIsInText(`Vendor's  fees`, `the Vendor’s fees`)).toBe(true);
  });
});

describe("planWordSearch", () => {
  it("searches short text directly", () => {
    expect(planWordSearch("THREE TIMES THE FEES")).toEqual({ kind: "whole", text: "THREE TIMES THE FEES" });
  });

  it("splits text longer than 255 characters into start and end anchors", () => {
    const long = Array.from({ length: 60 }, (_, i) => `word${i}`).join(" "); // ~400 chars
    const plan = planWordSearch(long);
    expect(plan.kind).toBe("span");
    if (plan.kind !== "span") return;
    expect(plan.start.length).toBeLessThanOrEqual(WORD_SEARCH_MAX);
    expect(plan.end.length).toBeLessThanOrEqual(WORD_SEARCH_MAX);
    expect(long.startsWith(plan.start)).toBe(true);
    expect(long.endsWith(plan.end)).toBe(true);
    // Cut at word boundaries, never mid-word.
    expect(plan.start.endsWith(" ")).toBe(false);
    expect(long.split(" ")).toContain(plan.start.split(" ").at(-1));
  });

  it("uses anchors for text that spans paragraphs, even when short", () => {
    expect(planWordSearch("First paragraph.\rSecond paragraph.")).toEqual({
      kind: "span",
      start: "First paragraph.",
      end: "Second paragraph.",
    });
  });

  it("keeps escaped anchors within Word's limit", () => {
    const plan = planWordSearch("^".repeat(300));
    if (plan.kind !== "span") throw new Error("expected span");
    expect(escapeWordSearch(plan.start).length).toBeLessThanOrEqual(WORD_SEARCH_MAX);
  });
});

describe("escapeWordSearch", () => {
  it("doubles carets so Word doesn't read them as special codes", () => {
    expect(escapeWordSearch("x^p")).toBe("x^^p");
  });
  it("writes tabs and non-breaking spaces as Word codes", () => {
    expect(escapeWordSearch("a\tb c")).toBe("a^tb^sc");
  });
});

describe("leadingWordCandidates", () => {
  const sentence =
    "IN NO EVENT SHALL VENDOR'S TOTAL LIABILITY EXCEED THREE TIMES THE FEES PAID UNDER THIS AGREEMENT.";

  it("returns shorter and shorter leading pieces, longest first", () => {
    expect(leadingWordCandidates(sentence)).toEqual([
      "IN NO EVENT SHALL VENDOR'S TOTAL LIABILITY EXCEED THREE TIMES THE FEES",
      "IN NO EVENT SHALL VENDOR'S TOTAL LIABILITY EXCEED",
      "IN NO EVENT SHALL VENDOR'S",
      "IN NO EVENT",
    ]);
  });

  it("never returns the text itself", () => {
    expect(leadingWordCandidates("only four words here")).toEqual(["only four words"]);
  });

  it("uses the first paragraph of multi-paragraph text", () => {
    expect(leadingWordCandidates("One two three four.\rSecond paragraph", [3])).toEqual(["One two three"]);
  });
});

describe("minimizeReplacement", () => {
  it("drops the words shared at both ends", () => {
    expect(
      minimizeReplacement(
        "three times the fees paid under this agreement",
        "the fees paid in the twelve months preceding the claim under this agreement",
      ),
    ).toEqual({
      find: "three times the fees paid",
      replace: "the fees paid in the twelve months preceding the claim",
      prefix: "",
    });
  });

  it("reports the shared prefix", () => {
    expect(minimizeReplacement("shall not exceed three times", "shall not exceed one times")).toEqual({
      find: "three",
      replace: "one",
      prefix: "shall not exceed ",
    });
  });

  it("returns an empty find for a pure insertion", () => {
    expect(minimizeReplacement("this agreement", "this agreement and its orders").find).toBe("");
  });
});
