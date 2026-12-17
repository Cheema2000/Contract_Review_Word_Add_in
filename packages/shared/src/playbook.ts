import { z } from "zod";
import { CUAD_CATEGORIES } from "./cuad.js";

/**
 * The clause types this product reviews. Everything else in a contract is ignored.
 * Adding a type here is a deliberate, typed change: the compiler will then point at
 * every place that needs to handle it.
 */
export const ClauseType = z.enum([
  "limitation_of_liability",
  "indemnification",
  "termination_for_convenience",
  "auto_renewal",
  "assignment_change_of_control",
  "governing_law",
  "ip_ownership",
  "non_compete",
]);
export type ClauseType = z.infer<typeof ClauseType>;

/** How bad it is if the contract breaks this rule. */
export const Severity = z.enum(["high", "medium", "low"]);
export type Severity = z.infer<typeof Severity>;

/** Lets later code sort flags: high first. */
export const SEVERITY_RANK: Record<Severity, number> = { high: 0, medium: 1, low: 2 };

export const ClauseTypeDefinition = z.object({
  id: ClauseType,
  label: z.string().min(1),
  description: z.string().min(10),
  /** CUAD labels that correspond to this type. May be empty: CUAD has no indemnification label. */
  cuadCategories: z.array(z.enum(CUAD_CATEGORIES)),
});
export type ClauseTypeDefinition = z.infer<typeof ClauseTypeDefinition>;

export const PlaybookRule = z.object({
  /** Stable id such as "LOL-01". The model cites it, comments in Word show it, evals key on it. */
  id: z.string().regex(/^[A-Z]{2,4}-\d{2}$/, 'Rule ids look like "LOL-01"'),
  clauseType: ClauseType,
  /** Short name for the UI. */
  title: z.string().min(3),
  /** The test the clause must pass, written so the LLM can check it. */
  rule: z.string().min(10),
  /** Plain-English reason the rule exists, shown to the lawyer. */
  rationale: z.string().min(10),
  severity: Severity,
  /** The wording we want. Becomes the tracked redline in Phase 3. */
  preferredLanguage: z.string().min(10),
  /** The least we will accept if the other side pushes back. */
  fallbackPosition: z.string().min(10),
});
export type PlaybookRule = z.infer<typeof PlaybookRule>;

export const Playbook = z
  .object({
    id: z.string().regex(/^[a-z0-9-]+$/),
    name: z.string().min(1),
    /** Bumped on every change. Phase 7 caches LLM results keyed on (clause hash, playbook version). */
    version: z.number().int().positive(),
    /** Whose side we are on. The same clause can be good for one party and bad for the other. */
    perspective: z.string().min(10),
    clauseTypes: z.array(ClauseTypeDefinition).min(1),
    rules: z.array(PlaybookRule).min(1),
  })
  // Checks that involve more than one field go in superRefine.
  .superRefine((playbook, ctx) => {
    const seenRuleIds = new Set<string>();
    playbook.rules.forEach((rule, i) => {
      if (seenRuleIds.has(rule.id)) {
        ctx.addIssue({ code: "custom", path: ["rules", i, "id"], message: `Duplicate rule id ${rule.id}` });
      }
      seenRuleIds.add(rule.id);
    });

    const definedTypes = new Set(playbook.clauseTypes.map((t) => t.id));
    playbook.rules.forEach((rule, i) => {
      if (!definedTypes.has(rule.clauseType)) {
        ctx.addIssue({
          code: "custom",
          path: ["rules", i, "clauseType"],
          message: `Rule ${rule.id} uses clause type "${rule.clauseType}", which is not in clauseTypes`,
        });
      }
    });

    const typesWithRules = new Set(playbook.rules.map((r) => r.clauseType));
    playbook.clauseTypes.forEach((t, i) => {
      if (!typesWithRules.has(t.id)) {
        ctx.addIssue({ code: "custom", path: ["clauseTypes", i], message: `Clause type "${t.id}" has no rules` });
      }
    });
  });
export type Playbook = z.infer<typeof Playbook>;

/** The rules to send to the LLM for one clause. Sending only these keeps prompts short. */
export function rulesForClauseType(playbook: Playbook, clauseType: ClauseType): PlaybookRule[] {
  return playbook.rules.filter((r) => r.clauseType === clauseType);
}
