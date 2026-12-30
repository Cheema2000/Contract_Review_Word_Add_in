/* global Office, Word */
import { escapeWordSearch, leadingWordCandidates, planWordSearch, type RedlineSuggestion } from "@contract-review/shared";

/**
 * Everything that talks to Word lives in this file. React components call these
 * functions and never touch `Word.run` themselves, so the UI stays easy to test and
 * the Word-specific code is in one place.
 */

/**
 * How we find an analyzed clause again later.
 *
 * Searching for its text breaks as soon as the clause is edited: after one tracked
 * redline, the original sentence no longer matches. So when the user clicks Analyze we
 * put a hidden BOOKMARK on the selection. A bookmark moves with the text as it is
 * edited, and adding one is not a tracked change. Text search is only the fallback.
 */
export interface ClauseRef {
  /** The text as it was analyzed. */
  text: string;
  /** Hidden bookmark name, or null if this Word can't add bookmarks. */
  anchor: string | null;
}

export interface SelectionSnapshot {
  clause: ClauseRef;
  /**
   * Every paragraph the selection touches, in full. If the user highlights half a
   * paragraph, the whole paragraph is here. Phase 4 uses these to split clauses.
   */
  paragraphs: string[];
}

export class EmptySelectionError extends Error {
  constructor() {
    super("Nothing is selected. Highlight a clause in the document, then click Analyze.");
    this.name = "EmptySelectionError";
  }
}

/** The text we need to change is no longer in the document (it was edited or deleted). */
export class TextNotFoundError extends Error {
  constructor(what: string) {
    super(`Couldn't find "${shorten(what)}" in the document. It may have changed since the analysis: re-analyze the clause.`);
    this.name = "TextNotFoundError";
  }
}

export class UnsupportedWordError extends Error {
  constructor() {
    super("This version of Word can't add tracked changes or comments from add-ins (it needs Word API 1.4). Update Word and try again.");
    this.name = "UnsupportedWordError";
  }
}

/**
 * Reads the current selection and bookmarks it.
 *
 * Word's API uses proxy objects: `getSelection()` returns a placeholder, not data.
 * `load()` queues the properties we want, and `context.sync()` sends the whole queue
 * to Word in one round trip and fills the placeholders in.
 */
export async function readSelection(): Promise<SelectionSnapshot> {
  return Word.run(async (context) => {
    const range = context.document.getSelection();
    range.load("text");
    const paragraphs = range.paragraphs;
    paragraphs.load("items/text");
    await context.sync();

    const text = range.text.trim();
    if (text.length === 0) throw new EmptySelectionError();

    let anchor: string | null = null;
    if (supportsWordApi14()) {
      await clearOurAnchors(context);
      anchor = newAnchorName();
      range.insertBookmark(anchor);
      await context.sync();
    }

    return {
      clause: { text, anchor },
      paragraphs: paragraphs.items.map((p) => p.text.trim()).filter((t) => t.length > 0),
    };
  });
}

/** Paragraphs shorter than this are headings, numbers or blank lines, not clauses. */
export const MIN_CLAUSE_CHARS = 40;
/** The server's limit for one clause. */
const MAX_CLAUSE_CHARS = 20_000;

/**
 * Whole-document review: every paragraph long enough to be a clause, each bookmarked.
 * One paragraph = one clause. Three syncs in total, however long the document is.
 */
export async function readDocumentClauses(): Promise<ClauseRef[]> {
  return Word.run(async (context) => {
    const paragraphs = context.document.body.paragraphs;
    paragraphs.load("items/text");
    await context.sync();

    const kept = paragraphs.items
      .map((p) => ({ p, text: p.text.trim() }))
      .filter(({ text }) => text.length >= MIN_CLAUSE_CHARS && text.length <= MAX_CLAUSE_CHARS);

    if (!supportsWordApi14()) return kept.map(({ text }) => ({ text, anchor: null }));

    await clearOurAnchors(context);
    // Queue every bookmark, then send them all in ONE sync. "Content" excludes the
    // paragraph mark, so a later edit to the clause never touches the next paragraph.
    const clauses = kept.map(({ p, text }) => {
      const anchor = newAnchorName();
      p.getRange(Word.RangeLocation.content).insertBookmark(anchor);
      return { text, anchor };
    });
    await context.sync();
    return clauses;
  });
}

/** Selects the clause in the document, which also scrolls it into view. */
export async function selectClause(clause: ClauseRef): Promise<void> {
  await Word.run(async (context) => {
    const range = await findClause(context, clause);
    if (!range) throw new TextNotFoundError(clause.text);
    range.select();
    await context.sync();
  });
}

/**
 * The clause's text as it is NOW, after any edits since the analysis. A redline must be
 * drafted from the current text, or it may try to change words that are already gone.
 */
export async function readClauseText(clause: ClauseRef): Promise<string> {
  return Word.run(async (context) => {
    const range = await findClause(context, clause);
    if (!range) return clause.text;
    range.load("text");
    await context.sync();
    return range.text.trim() || clause.text;
  });
}

/**
 * Applies a redline as TRACKED CHANGES and attaches a comment to the first change.
 *
 * 1. Turn on Track Changes, so every edit becomes a revision the lawyer can accept or reject.
 * 2. Find the clause, then find each edit's text INSIDE the clause, so a phrase like
 *    "this Agreement" changes here and not in some other section.
 * 3. Find every target before changing anything: applying one edit could move or
 *    alter text that a later edit needs to find.
 * Edits must match EXACTLY. We never guess where to change a contract.
 */
export async function applyRedline(clause: ClauseRef, suggestion: RedlineSuggestion, comment: string): Promise<void> {
  assertWordApi14();
  await Word.run(async (context) => {
    // Left on afterwards on purpose: in a negotiation every later edit should be tracked too.
    context.document.changeTrackingMode = Word.ChangeTrackingMode.trackAll;

    // If the clause can't be found, fall back to searching the whole document.
    const scope = (await findClause(context, clause)) ?? context.document.body.getRange(Word.RangeLocation.whole);

    const targets: { edit: RedlineSuggestion["edits"][number]; range: Word.Range }[] = [];
    for (const edit of suggestion.edits) {
      const text = edit.type === "replace" ? edit.find : edit.anchor;
      const range = await findText(context, scope, text);
      if (!range) throw new TextNotFoundError(text);
      targets.push({ edit, range });
    }

    let firstChange: Word.Range | undefined;
    for (const { edit, range } of targets) {
      let changed: Word.Range;
      if (edit.type === "replace" && edit.replace === "") {
        range.delete(); // tracked: shows as struck-through text
        changed = range;
      } else if (edit.type === "replace") {
        changed = range.insertText(edit.replace, Word.InsertLocation.replace);
      } else {
        changed = range.insertText(edit.text, Word.InsertLocation.after);
      }
      firstChange ??= changed;
    }

    firstChange?.insertComment(comment);
    await context.sync(); // all edits and the comment go to Word in one batch
  });
}

/**
 * Adds a comment without changing the text. Placement is best effort, because a
 * comment in roughly the right place is still useful:
 *   1. the exact quote;
 *   2. the start of the quote (part of it may now be a tracked deletion);
 *   3. the whole clause.
 */
export async function addComment(clause: ClauseRef, quote: string | null, comment: string): Promise<void> {
  assertWordApi14();
  await Word.run(async (context) => {
    const clauseRange = await findClause(context, clause);
    const scope = clauseRange ?? context.document.body.getRange(Word.RangeLocation.whole);

    let target: Word.Range | null = null;
    if (quote) {
      target = await findText(context, scope, quote);
      for (const lead of target ? [] : leadingWordCandidates(quote)) {
        target = await findText(context, scope, lead);
        if (target) break;
      }
    }
    target ??= clauseRange;

    // Never comment on the whole document: if nothing matched, say so.
    if (!target) throw new TextNotFoundError(quote ?? clause.text);
    target.insertComment(comment);
    await context.sync();
  });
}

// ---------------------------------------------------------------------------
// Finding text
// ---------------------------------------------------------------------------

type Searchable = Word.Range | Word.Body;

/** The clause's range: by bookmark if we have one, else by searching for its text. */
async function findClause(context: Word.RequestContext, clause: ClauseRef): Promise<Word.Range | null> {
  if (clause.anchor) {
    const range = context.document.getBookmarkRangeOrNullObject(clause.anchor);
    range.load("isNullObject");
    await context.sync();
    if (!range.isNullObject) return range;
  }
  return findText(context, context.document.body, clause.text);
}

/**
 * Finds `text` inside `scope`, working around two limits of Word's search:
 *  - it rejects search strings over 255 characters;
 *  - it cannot match across paragraph marks.
 * Short text is searched for directly. Long or multi-paragraph text is found by its
 * ends: search for the start anchor, then for the end anchor AFTER it, and join them.
 */
async function findText(context: Word.RequestContext, scope: Searchable, text: string): Promise<Word.Range | null> {
  const plan = planWordSearch(text);
  const options = { matchCase: true };

  if (plan.kind === "whole") {
    const results = scope.search(escapeWordSearch(plan.text), options);
    results.load("items");
    await context.sync();
    return results.items[0] ?? null;
  }

  const starts = scope.search(escapeWordSearch(plan.start), options);
  starts.load("items");
  await context.sync();
  const start = starts.items[0];
  if (!start) return null;

  // Only look for the end after the start, so we never join with an earlier copy of it.
  const rest = start.expandTo(scope.getRange(Word.RangeLocation.end));
  const ends = rest.search(escapeWordSearch(plan.end), options);
  ends.load("items");
  await context.sync();
  const end = ends.items[0];
  return end ? start.expandTo(end) : null;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Comments, change tracking and bookmarks need WordApi 1.4. */
function supportsWordApi14(): boolean {
  return Office.context.requirements.isSetSupported("WordApi", "1.4");
}

function assertWordApi14(): void {
  if (!supportsWordApi14()) throw new UnsupportedWordError();
}

/** Removes the hidden bookmarks left by earlier reviews, so they don't pile up in the file. */
async function clearOurAnchors(context: Word.RequestContext): Promise<void> {
  const names = context.document.body.getRange(Word.RangeLocation.whole).getBookmarks(true, true);
  await context.sync();
  for (const name of names.value) {
    if (name.toUpperCase().startsWith(ANCHOR_PREFIX)) context.document.deleteBookmark(name);
  }
}

const ANCHOR_PREFIX = "_CR_";

/**
 * Bookmark names: letters, digits and underscores, at most 40 characters. A leading
 * underscore makes the bookmark hidden, so it doesn't clutter Insert → Bookmark.
 */
let anchorCount = 0;
function newAnchorName(): string {
  const random = `${(anchorCount++).toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  return `${ANCHOR_PREFIX}${Date.now().toString(36)}_${random}`;
}

function shorten(s: string): string {
  return s.length > 60 ? `${s.slice(0, 57)}…` : s;
}
