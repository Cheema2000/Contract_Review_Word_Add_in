/**
 * Runs the review model on the 30 hand-labelled CUAD clauses and prints clause-type
 * accuracy and flag precision/recall.
 *
 *   npm run eval                 all 30 clauses (about 30 model calls)
 *   npm run eval -- --limit 5    the first 5 (a cheap smoke run)
 *
 * Calls Claude directly, never through the cache: the eval must measure the model.
 * Writes the full results to evals/results/<timestamp>.json.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { BUNDLED_PLAYBOOKS } from "@contract-review/shared/bundled";
import { mapWithConcurrency } from "@contract-review/shared";
import { ClaudeAnalyzer } from "../src/llm/claude.js";
import { toRiskFlags } from "../src/review/analyzeClause.js";
import { score, toMarkdown, type Scored } from "./metrics.js";

try {
  process.loadEnvFile(new URL("../.env", import.meta.url));
} catch {}

interface GoldItem {
  id: string;
  contract: string;
  text: string;
  expected: { clauseType: string; flags: string[] };
  rationale: string;
}

const gold = JSON.parse(readFileSync(new URL("./gold.json", import.meta.url), "utf8")) as { items: GoldItem[] };
const limitArg = process.argv.indexOf("--limit");
const items = limitArg > 0 ? gold.items.slice(0, Number(process.argv[limitArg + 1])) : gold.items;

const playbook = BUNDLED_PLAYBOOKS[0]!;
const model = process.env.CLAUDE_MODEL ?? "claude-opus-5-5";
const analyzer = new ClaudeAnalyzer(model);

console.log(`Evaluating ${items.length} clauses with ${model} against ${playbook.id} v${playbook.version}…`);
const started = performance.now();
const usage = { input: 0, output: 0, cacheRead: 0 };

const runs = await mapWithConcurrency(
  items,
  5,
  async (item) => {
    const result = await analyzer.analyze(item.text, playbook);
    usage.input += result.usage.inputTokens;
    usage.output += result.usage.outputTokens;
    usage.cacheRead += result.usage.cacheReadTokens;
    const flags = toRiskFlags(result.output, playbook, item.text);
    return { clauseType: result.output.clauseType, flags: flags.map((f) => f.ruleId), explanations: flags.map((f) => `${f.ruleId}: ${f.explanation}`) };
  },
  (done, total) => process.stdout.write(`\r  ${done}/${total}`),
);
console.log("\n");

const failed = runs.filter((r) => r.status === "rejected");
if (failed.length > 0) {
  console.error(`${failed.length} clause(s) failed and are excluded from the scores:`);
  runs.forEach((r, i) => r.status === "rejected" && console.error(`  ${items[i]!.id}: ${String(r.reason)}`));
}

const scored: (Scored & { explanations: string[]; rationale: string })[] = [];
runs.forEach((r, i) => {
  if (r.status !== "fulfilled") return;
  const item = items[i]!;
  scored.push({ id: item.id, expected: item.expected, predicted: r.value, explanations: r.value.explanations, rationale: item.rationale });
});

const report = score(scored);
const date = new Date().toISOString().slice(0, 10);
console.log(toMarkdown(report, { model, date }));

console.log("\nPer rule (tp / fp / fn):");
for (const [rule, c] of Object.entries(report.perRule).sort()) console.log(`  ${rule.padEnd(7)} ${c.tp} / ${c.fp} / ${c.fn}`);

if (report.mistakes.length > 0) {
  console.log("\nMistakes (check the label as well as the model):");
  for (const m of report.mistakes) {
    const s = scored.find((x) => x.id === m.id)!;
    console.log(`  ${m.id} ${m.kind}: ${m.detail}`);
    console.log(`      label: ${s.rationale}`);
    for (const e of s.explanations.filter((e) => e.startsWith(m.detail))) console.log(`      model: ${e}`);
  }
}

// Rough cost at Opus 5.5 list prices ($4 / $20 per million input / output tokens, $0.20 cache reads).
const cost = (usage.input * 4 + usage.output * 20 + usage.cacheRead * 0.2) / 1_000_000;
const seconds = ((performance.now() - started) / 1000).toFixed(0);
console.log(`\n${seconds}s · ${usage.input} input + ${usage.cacheRead} cached + ${usage.output} output tokens · ≈ $${cost.toFixed(2)}`);

mkdirSync(new URL("./results/", import.meta.url), { recursive: true });
const file = new URL(`./results/${new Date().toISOString().replace(/[:.]/g, "-")}.json`, import.meta.url);
writeFileSync(file, JSON.stringify({ model, date, playbook: `${playbook.id}@v${playbook.version}`, report, scored, usage }, null, 2) + "\n");
console.log(`Results: ${file.pathname}`);
