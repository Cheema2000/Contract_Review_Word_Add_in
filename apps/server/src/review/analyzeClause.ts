import { createHash } from "node:crypto";
import {
  SEVERITY_RANK,
  locateInOriginal,
  type AnalyzeClauseInput,
  type ClauseAnalysis,
  type Playbook,
  type RiskFlag,
} from "@contract-review/shared";
import type { ClauseAnalyzer, ModelOutput } from "../llm/analyzer.js";
import type { PlaybookRepository, PrecedentRepository, ReviewRepository } from "../db/repositories.js";

export interface ReviewDeps {
  playbooks: PlaybookRepository;
  reviews: ReviewRepository;
  analyzer: ClauseAnalyzer;
  precedents: PrecedentRepository;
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

  const flags = await attachPrecedents(deps.precedents, playbook, input.text, toRiskFlags(result.output, playbook, input.text));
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
    cached: result.cached ?? false,
    createdAt: new Date(),
  });

  return {
    reviewId,
    clauseType,
    clauseTypeLabel: playbook.clauseTypes.find((t) => t.id === clauseType)?.label ?? "Other",
    flags,
    playbook: { id: playbook.id, version: playbook.version },
    model: result.model,
    cached: result.cached ?? false,
  };
}

/**
 * Turn the model's raw flags into what we return. The model is good at judgement and
 * bad at bookkeeping, so we only trust it for judgement:
 *  - severity and title come from the playbook, not the model;
 *  - a rule flagged twice is kept once;
 *  - a quote that is not actually in the clause is replaced with null, and one that
 *    is gets the clause's exact characters (Word needs them to find it).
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
      // The clause's own characters (curly quotes etc.), so Word can search for it.
      quote: locateInOriginal(clauseText, raw.quote)?.text ?? null,
      preferredLanguage: rule.preferredLanguage,
      precedents: [], // filled in by attachPrecedents
    });
  }

  return flags.sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity]);
}

/**
 * Retrieval: give every flag the 2 CUAD clauses that best match this clause, searched
 * within the CUAD categories of the flag's rule. One search per clause type, not per flag.
 * A type with no CUAD categories (indemnification) searches all of them.
 */
export async function attachPrecedents(
  repo: PrecedentRepository,
  playbook: Playbook,
  clauseText: string,
  flags: RiskFlag[],
): Promise<RiskFlag[]> {
  const byType = new Map<string, Promise<RiskFlag["precedents"]>>();
  return Promise.all(
    flags.map(async (flag) => {
      const rule = playbook.rules.find((r) => r.id === flag.ruleId)!;
      if (!byType.has(rule.clauseType)) {
        const categories = playbook.clauseTypes.find((t) => t.id === rule.clauseType)?.cuadCategories ?? [];
        byType.set(rule.clauseType, repo.search(clauseText, categories, 2));
      }
      return { ...flag, precedents: await byType.get(rule.clauseType)! };
    }),
  );
}

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}
