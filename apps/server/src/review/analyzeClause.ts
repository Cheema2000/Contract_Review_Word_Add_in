import { createHash } from "node:crypto";
import {
  SEVERITY_RANK,
  type AnalyzeClauseInput,
  type ClauseAnalysis,
  type Playbook,
  type RiskFlag,
} from "@contract-review/shared";
import type { ClauseAnalyzer, ModelOutput } from "../llm/analyzer.js";
import type { PlaybookRepository, ReviewRepository } from "../db/repositories.js";

export interface ReviewDeps {
  playbooks: PlaybookRepository;
  reviews: ReviewRepository;
  analyzer: ClauseAnalyzer;
}

export class PlaybookNotFoundError extends Error {
  constructor(id: string) {
    super(`No playbook with id "${id}".`);
    this.name = "PlaybookNotFoundError";
  }
}

/** Load playbook → ask the model → check its answer → save → return. */
export async function analyzeClause(deps: ReviewDeps, input: AnalyzeClauseInput): Promise<ClauseAnalysis> {
  const playbook = await deps.playbooks.getLatest(input.playbookId);
  if (!playbook) throw new PlaybookNotFoundError(input.playbookId);

  const started = performance.now();
  const result = await deps.analyzer.analyze(input.text, playbook);
  const latencyMs = Math.round(performance.now() - started);

  const flags = toRiskFlags(result.output, playbook, input.text);
  const clauseType = result.output.clauseType as ClauseAnalysis["clauseType"];

  const reviewId = await deps.reviews.insert({
    playbookId: playbook.id,
    playbookVersion: playbook.version,
    clauseText: input.text,
    clauseHash: sha256(input.text),
    clauseType,
    flags,
    model: result.model,
    usage: result.usage,
    latencyMs,
    createdAt: new Date(),
  });

  return {
    reviewId,
    clauseType,
    clauseTypeLabel: playbook.clauseTypes.find((t) => t.id === clauseType)?.label ?? "Other",
    flags,
    playbook: { id: playbook.id, version: playbook.version },
    model: result.model,
  };
}

/**
 * Turn the model's raw flags into what we return. The model is good at judgement and
 * bad at bookkeeping, so we only trust it for judgement:
 *  - severity and title come from the playbook, not the model;
 *  - a rule flagged twice is kept once;
 *  - a quote that is not actually in the clause is replaced with null.
 */
export function toRiskFlags(output: ModelOutput, playbook: Playbook, clauseText: string): RiskFlag[] {
  const seen = new Set<string>();
  const flags: RiskFlag[] = [];

  for (const raw of output.flags) {
    const rule = playbook.rules.find((r) => r.id === raw.ruleId);
    if (!rule || seen.has(rule.id)) continue;
    seen.add(rule.id);

    flags.push({
      ruleId: rule.id,
      ruleTitle: rule.title,
      severity: rule.severity,
      explanation: raw.explanation.trim(),
      quote: quoteIsInText(raw.quote, clauseText) ? raw.quote.trim() : null,
    });
  }

  return flags.sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity]);
}

/**
 * True if `quote` appears in `text`, ignoring differences Word introduces: curly vs
 * straight quotes and apostrophes, dash variants, non-breaking spaces and runs of
 * whitespace. Phase 3 needs this same normalisation to find the quote in Word.
 */
export function quoteIsInText(quote: string, text: string): boolean {
  const q = normalizeForMatch(quote);
  return q.length > 0 && normalizeForMatch(text).includes(q);
}

export function normalizeForMatch(s: string): string {
  return s
    .replace(/[‘’‛′]/g, "'")
    .replace(/[“”‟″]/g, '"')
    .replace(/[‐-―−]/g, "-")
    .replace(/[\s ]+/g, " ")
    .trim()
    .toLowerCase();
}

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}
