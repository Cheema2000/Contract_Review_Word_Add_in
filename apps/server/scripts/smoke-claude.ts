/**
 * Calls the real Claude API once on a sample clause. No MongoDB, no Word.
 * Usage: npm run smoke -w @contract-review/server [-- "your clause text"]
 */
import { BUNDLED_PLAYBOOKS } from "@contract-review/shared/bundled";
import { ClaudeAnalyzer } from "../src/llm/claude.js";
import { toRiskFlags } from "../src/review/analyzeClause.js";
import { AnalyzerError } from "../src/llm/analyzer.js";

try {
  process.loadEnvFile(new URL("../.env", import.meta.url));
} catch {}

const clause =
  process.argv[2] ??
  "IN NO EVENT SHALL VENDOR'S TOTAL LIABILITY EXCEED THREE TIMES THE FEES PAID UNDER THIS AGREEMENT. " +
    "THE FOREGOING LIMITATION SHALL NOT APPLY TO VENDOR'S INDEMNIFICATION OBLIGATIONS.";

const playbook = BUNDLED_PLAYBOOKS[0]!;
const model = process.env.CLAUDE_MODEL ?? "claude-opus-5-5";

console.log(`Reviewing with ${model} against ${playbook.id} v${playbook.version}…\n`);
const started = performance.now();
const result = await new ClaudeAnalyzer(model).analyze(clause, playbook).catch((err: unknown) => {
  console.error(`✗ ${err instanceof AnalyzerError ? `${err.message} (${err.kind})` : String(err)}`);
  process.exit(1);
});
const seconds = ((performance.now() - started) / 1000).toFixed(1);

console.log(`Clause type: ${result.output.clauseType}`);
for (const flag of toRiskFlags(result.output, playbook, clause)) {
  console.log(`\n[${flag.severity.toUpperCase()}] ${flag.ruleId} ${flag.ruleTitle}`);
  console.log(`  ${flag.explanation}`);
  console.log(`  quote: ${flag.quote === null ? "(not found in clause)" : `"${flag.quote}"`}`);
}
console.log(
  `\n${seconds}s · model ${result.model} · ${result.usage.inputTokens} in / ${result.usage.outputTokens} out` +
    ` · ${result.usage.cacheReadTokens} cached`,
);
