/* global Word */

/**
 * Everything that talks to Word lives in this file. React components call these
 * functions and never touch `Word.run` themselves, so the UI stays easy to test and
 * the Word-specific code is in one place.
 */

export interface SelectionSnapshot {
  /** Exactly the characters the user highlighted. */
  text: string;
  /**
   * Every paragraph the selection touches, in full. If the user highlights half a
   * paragraph, the whole paragraph is here. Later phases use these as the clause.
   */
  paragraphs: string[];
}

export class EmptySelectionError extends Error {
  constructor() {
    super("Nothing is selected. Highlight a clause in the document, then click Analyze.");
    this.name = "EmptySelectionError";
  }
}

/**
 * Reads the current selection.
 *
 * Word's API uses proxy objects: `getSelection()` returns a placeholder, not data.
 * `load()` queues the properties we want, and `context.sync()` sends the whole queue
 * to Word in one round trip and fills the placeholders in. Reading the selection's
 * text and its paragraphs costs one sync, not two.
 */
export async function readSelection(): Promise<SelectionSnapshot> {
  return Word.run(async (context) => {
    const range = context.document.getSelection();
    range.load("text");

    const paragraphs = range.paragraphs;
    paragraphs.load("items/text");

    await context.sync(); // the only round trip to Word

    const text = range.text.trim();
    if (text.length === 0) throw new EmptySelectionError();

    return {
      text,
      paragraphs: paragraphs.items.map((p) => p.text.trim()).filter((t) => t.length > 0),
    };
  });
}
