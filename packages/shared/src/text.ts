/**
 * Text matching shared by the server and the add-in.
 *
 * Text that comes out of Word differs from what a model writes back in small ways:
 * curly vs straight quotes, en dashes vs hyphens, non-breaking spaces, line breaks.
 * We compare text in a NORMALIZED form, but we act on the ORIGINAL characters,
 * because Word's search needs the exact characters that are in the document.
 */

/** Map one character to its normalized form (may be "" or several characters). */
function normalizeChar(ch: string): string {
  if (/[‘’‛′]/.test(ch)) return "'";
  if (/[“”‟″]/.test(ch)) return '"';
  if (/[‐-―−]/.test(ch)) return "-";
  if (/[\s ]/.test(ch)) return " ";
  return ch.toLowerCase();
}

/**
 * Normalize `s`, remembering for every normalized character which original
 * character it came from. Runs of whitespace collapse to one space.
 */
function normalizeWithMap(s: string): { text: string; sourceIndex: number[] } {
  let text = "";
  const sourceIndex: number[] = [];
  for (let i = 0; i < s.length; i++) {
    const n = normalizeChar(s[i]!);
    if (n === " " && text.endsWith(" ")) continue; // collapse whitespace runs
    for (const c of n) {
      text += c;
      sourceIndex.push(i);
    }
  }
  return { text, sourceIndex };
}

export function normalizeForMatch(s: string): string {
  return normalizeWithMap(s).text.trim();
}

export interface Located {
  /** Index of the first original character. */
  start: number;
  /** Index after the last original character. */
  end: number;
  /** The original characters, exactly as they appear in the haystack. */
  text: string;
}

/**
 * Find `needle` in `haystack` using normalized comparison, and return the matching
 * stretch of the ORIGINAL haystack. Example: needle "Vendor's fees" in a haystack
 * containing "Vendor’s  fees" returns "Vendor’s  fees", which Word can search for.
 */
export function locateInOriginal(haystack: string, needle: string): Located | null {
  const n = normalizeForMatch(needle);
  if (n.length === 0) return null;
  const h = normalizeWithMap(haystack);
  const at = h.text.indexOf(n);
  if (at < 0) return null;
  const start = h.sourceIndex[at]!;
  const end = h.sourceIndex[at + n.length - 1]! + 1;
  return { start, end, text: haystack.slice(start, end) };
}

/** How many times `needle` occurs in `haystack` (normalized, non-overlapping). */
export function countOccurrences(haystack: string, needle: string): number {
  const n = normalizeForMatch(needle);
  if (n.length === 0) return 0;
  const h = normalizeForMatch(haystack);
  let count = 0;
  for (let at = h.indexOf(n); at >= 0; at = h.indexOf(n, at + n.length)) count++;
  return count;
}

export function quoteIsInText(quote: string, text: string): boolean {
  return locateInOriginal(text, quote) !== null;
}

// ---------------------------------------------------------------------------
// Word search helpers
// ---------------------------------------------------------------------------

/** Word's body.search() rejects search strings longer than this. */
export const WORD_SEARCH_MAX = 255;

/**
 * "^" starts a special code in Word search (^p = paragraph mark), so a literal caret
 * must be doubled. Tabs and non-breaking spaces are written as their codes (^t, ^s).
 */
export function escapeWordSearch(text: string): string {
  return text.replace(/\^/g, "^^").replace(/\t/g, "^t").replace(/ /g, "^s");
}

export type SearchPlan =
  /** Short, single-paragraph text: search for it directly. */
  | { kind: "whole"; text: string }
  /** Long or multi-paragraph text: find `start` and `end`, then take the range between them. */
  | { kind: "span"; start: string; end: string };

const PARAGRAPH_BREAK = /[\r\n\v\f\u2028\u2029]+/;

/**
 * Decide how to find `text` with Word's search, which (1) accepts at most 255
 * characters and (2) cannot match across paragraph marks.
 *
 * Long text is found by its two ends: search for the first ~200 characters, search
 * for the last ~200 characters after it, and join the two ranges.
 */
export function planWordSearch(text: string, anchorLength = 200): SearchPlan {
  const segments = text.split(PARAGRAPH_BREAK).map((s) => s.trim()).filter((s) => s.length > 0);
  if (segments.length === 0) throw new Error("Cannot search for empty text");

  const only = segments[0]!;
  if (segments.length === 1 && escapeWordSearch(only).length <= WORD_SEARCH_MAX) {
    return { kind: "whole", text: only };
  }
  const start = fitAnchor(segments[0]!, anchorLength, "start");
  const end = fitAnchor(segments[segments.length - 1]!, anchorLength, "end");
  return { kind: "span", start, end };
}

/** Take up to `max` characters from one end of `s`, cut at a word boundary, escaped length ≤ 255. */
function fitAnchor(s: string, max: number, from: "start" | "end"): string {
  let piece = from === "start" ? s.slice(0, max) : s.slice(-max);
  if (piece.length < s.length) {
    // Avoid cutting mid-word: drop the partial word at the cut.
    const trimmed = from === "start" ? piece.replace(/\s+\S*$/, "") : piece.replace(/^\S*\s+/, "");
    if (trimmed.length > 0) piece = trimmed;
  }
  while (escapeWordSearch(piece).length > WORD_SEARCH_MAX) {
    piece = from === "start" ? piece.slice(0, -1) : piece.slice(1);
  }
  return piece.trim();
}

/**
 * Shorter and shorter leading pieces of `text` (12, 8, 5, 3 words), each shorter than
 * the text itself. Used when the exact text can't be found, for example because part
 * of it is now a tracked deletion: the start of the passage usually still matches.
 * Only for placing COMMENTS. Edits must match exactly, never approximately.
 */
export function leadingWordCandidates(text: string, wordCounts = [12, 8, 5, 3]): string[] {
  const first = text.split(PARAGRAPH_BREAK).map((s) => s.trim()).find((s) => s.length > 0) ?? "";
  const words = first.split(/\s+/).filter((w) => w.length > 0);
  const out: string[] = [];
  for (const n of wordCounts) {
    if (n >= words.length && first === text.trim()) continue; // not shorter than the original
    const candidate = words.slice(0, n).join(" ");
    if (candidate.length > 0 && !out.includes(candidate)) out.push(candidate);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Edit minimization
// ---------------------------------------------------------------------------

/**
 * Shrink a replacement to the words that actually change, so the tracked change in
 * Word shows only those words struck through.
 *
 *   find:    "three times the fees paid under this agreement"
 *   replace: "the fees paid in the twelve months preceding the claim under this agreement"
 *   result:  find "three times the fees paid", replace "the fees paid in the twelve months preceding the claim"
 *
 * Returns the middle part of `find` and `replace` after dropping the words they share
 * at the start and end. Comparison is word by word, so words are never split.
 */
export function minimizeReplacement(find: string, replace: string): { find: string; replace: string; prefix: string } {
  const a = find.split(/(\s+)/); // keeps whitespace tokens: ["three", " ", "times", ...]
  const b = replace.split(/(\s+)/);

  let p = 0;
  while (p < a.length && p < b.length && a[p] === b[p]) p++;
  let s = 0;
  while (s < a.length - p && s < b.length - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++;

  return {
    find: a.slice(p, a.length - s).join("").trim(),
    replace: b.slice(p, b.length - s).join("").trim(),
    prefix: a.slice(0, p).join(""),
  };
}
