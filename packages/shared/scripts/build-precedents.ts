/**
 * Builds data/cuad-precedents.json: a small, committed sample of real contract clauses
 * from CUAD (the Contract Understanding Atticus Dataset, CC BY 4.0), used as "precedent"
 * in reviews.
 *
 * Usage (download CUAD's data.zip from github.com/TheAtticusProject/cuad and unzip it first):
 *   npx tsx packages/shared/scripts/build-precedents.ts /path/to/CUADv1.json
 *
 * Deterministic: the same input always produces the same file.
 */
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { BUNDLED_PLAYBOOKS } from "../src/bundled.js";
import type { Precedent } from "../src/precedent.js";

const PER_CATEGORY = 8;
const MIN_CHARS = 120;
const MAX_CHARS = 900;

interface Squad {
  data: { title: string; paragraphs: { qas: { id: string; answers: { text: string }[] }[] }[] }[];
}

const input = process.argv[2];
if (!input) {
  console.error("Usage: build-precedents.ts /path/to/CUADv1.json");
  process.exit(1);
}
const cuad = JSON.parse(readFileSync(input, "utf8")) as Squad;

// Only the CUAD categories our playbook actually maps clause types to.
const wanted = new Set(BUNDLED_PLAYBOOKS.flatMap((p) => p.clauseTypes.flatMap((t) => t.cuadCategories)));

const candidates = new Map<string, Precedent[]>();
for (const doc of cuad.data) {
  for (const paragraph of doc.paragraphs) {
    for (const qa of paragraph.qas) {
      const category = qa.id.split("__").at(-1)!;
      if (!wanted.has(category as Precedent["category"])) continue;
      for (const answer of qa.answers) {
        const text = answer.text.replace(/\s+/g, " ").trim();
        if (text.length < MIN_CHARS || text.length > MAX_CHARS) continue;
        const list = candidates.get(category) ?? [];
        list.push({ id: hash(`${doc.title}|${category}|${text}`), category: category as Precedent["category"], contract: doc.title, text });
        candidates.set(category, list);
      }
    }
  }
}

const out: Precedent[] = [];
for (const category of [...wanted].sort()) {
  // Order by hash for a spread across contracts, then at most one clause per contract.
  const seen = new Set<string>();
  const picked = (candidates.get(category) ?? [])
    .sort((a, b) => a.id.localeCompare(b.id))
    .filter((p) => !seen.has(p.contract) && seen.add(p.contract))
    .slice(0, PER_CATEGORY);
  console.log(`${category.padEnd(36)} ${picked.length}`);
  out.push(...picked);
}

const target = new URL("../data/cuad-precedents.json", import.meta.url);
writeFileSync(target, JSON.stringify(out, null, 2) + "\n");
console.log(`\nWrote ${out.length} precedents to ${target.pathname}`);

function hash(s: string): string {
  return createHash("sha256").update(s).digest("hex").slice(0, 16);
}
