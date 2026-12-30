import {
  countOccurrences,
  locateInOriginal,
  minimizeReplacement,
  type RedlineEdit,
  type RedlineSuggestion,
  type SuggestRedlineInput,
} from "@contract-review/shared";
import type { RedlineModelOutput } from "../llm/analyzer.js";
import { PlaybookNotFoundError, type ReviewDeps } from "./analyzeClause.js";

export class RuleNotFoundError extends Error {
  constructor(ruleId: string) {
    super(`The playbook has no rule "${ruleId}".`);
    this.name = "RuleNotFoundError";
  }
}

/** Thrown when none of the model's edits can be applied safely. */
export class NoSafeEditError extends Error {
  constructor() {
    super("Couldn't draft a redline that can be placed reliably in this clause. Try re-analyzing it.");
    this.name = "NoSafeEditError";
  }
}

/** Load the exact playbook version → ask the model → make the edits safe → save → return. */
export async function suggestRedline(deps: ReviewDeps, input: SuggestRedlineInput): Promise<RedlineSuggestion> {
  const playbook = await deps.playbooks.getVersion(input.playbook.id, input.playbook.version);
  if (!playbook) throw new PlaybookNotFoundError(`${input.playbook.id} v${input.playbook.version}`);
  const rule = playbook.rules.find((r) => r.id === input.ruleId);
  if (!rule) throw new RuleNotFoundError(input.ruleId);

  const result = await deps.analyzer.suggestRedline(input.clauseText, playbook, rule, input.explanation);
  const edits = toSafeEdits(result.output, input.clauseText);
  if (edits.length === 0) throw new NoSafeEditError();

  const summary = result.output.summary.trim();
  await deps.reviews.addRedline(input.reviewId, {
    ruleId: rule.id,
    edits,
    summary,
    model: result.model,
    createdAt: new Date(),
  });

  return { ruleId: rule.id, edits, summary };
}

/**
 * The add-in will search Word for each edit's `find`/`anchor`, so every edit we
 * return must be findable and unambiguous. For each model edit:
 *   1. it must occur in the clause EXACTLY ONCE (else Word could change the wrong spot);
 *   2. we swap in the clause's own characters (curly quotes etc.) so Word's search matches;
 *   3. replacements are shrunk to the words that really change;
 *   4. edits that overlap an earlier edit are dropped.
 */
export function toSafeEdits(output: RedlineModelOutput, clauseText: string): RedlineEdit[] {
  const placed: { start: number; end: number; edit: RedlineEdit }[] = [];

  for (const raw of output.edits) {
    const target = raw.type === "replace" ? raw.find : raw.anchor;
    if (countOccurrences(clauseText, target) !== 1) continue;
    const loc = locateInOriginal(clauseText, target);
    if (!loc) continue;

    let edit: RedlineEdit;
    let { start, end } = loc;

    if (raw.type === "replace") {
      const shrunk = shrinkReplace(clauseText, loc.text, raw.replace, loc.start);
      edit = shrunk.edit;
      start = shrunk.start;
      end = shrunk.end;
    } else {
      edit = { type: "insert_after", anchor: loc.text, text: withLeadingSpace(raw.text) };
    }

    if (placed.some((p) => start < p.end && p.start < end)) continue; // overlaps
    placed.push({ start, end, edit });
  }

  return placed.sort((a, b) => a.start - b.start).map((p) => p.edit);
}

/**
 * Use the minimized replacement if its smaller `find` is still unique in the clause;
 * otherwise keep the original. A pure insertion ("X" → "X and Y") becomes insert_after.
 */
function shrinkReplace(
  clause: string,
  find: string,
  replace: string,
  findStart: number,
): { edit: RedlineEdit; start: number; end: number } {
  const original = { edit: { type: "replace", find, replace } as RedlineEdit, start: findStart, end: findStart + find.length };
  const m = minimizeReplacement(find, replace);

  if (m.find === "" && m.replace !== "" && replace.startsWith(find)) {
    return { ...original, edit: { type: "insert_after", anchor: find, text: withLeadingSpace(replace.slice(find.length)) } };
  }
  if (m.find === "" || countOccurrences(clause, m.find) !== 1) return original;

  const loc = locateInOriginal(clause, m.find);
  if (!loc) return original;
  return { edit: { type: "replace", find: loc.text, replace: m.replace }, start: loc.start, end: loc.end };
}

/** Inserted text must not glue onto the previous word: "AGREEMENT.IN NO EVENT". */
function withLeadingSpace(text: string): string {
  return /^[\s,.;:)]/.test(text) ? text : ` ${text}`;
}
