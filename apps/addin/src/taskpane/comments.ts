import type { ClauseAnalysis, RiskFlag } from "@contract-review/shared";

/**
 * The text of the Word comment. It always cites the rule id and playbook version, so
 * anyone reading the document later can trace the comment back to the exact rule.
 */
export function buildComment(flag: RiskFlag, playbook: ClauseAnalysis["playbook"], changeSummary?: string): string {
  const severity = flag.severity[0]!.toUpperCase() + flag.severity.slice(1);
  const lines = [`[${flag.ruleId}] ${flag.ruleTitle} (${severity} risk)`, "", flag.explanation];
  if (changeSummary) lines.push("", `Suggested change: ${changeSummary}`);
  lines.push("", `Source: playbook "${playbook.id}" v${playbook.version}, rule ${flag.ruleId}.`);
  return lines.join("\n");
}
