/**
 * Scoring for the eval. Pure functions: no model, no I/O, so they are unit-tested.
 *
 * Flags are scored as a set per clause: an expected rule the model also flagged is a
 * true positive, an extra rule is a false positive, a missed rule is a false negative.
 */

export interface Scored {
  id: string;
  expected: { clauseType: string; flags: string[] };
  predicted: { clauseType: string; flags: string[] };
}

export interface Counts {
  tp: number;
  fp: number;
  fn: number;
}

export interface EvalReport {
  items: number;
  clauseTypeAccuracy: number;
  flags: Counts & { precision: number; recall: number; f1: number };
  /** Per rule, only rules that were expected or predicted at least once. */
  perRule: Record<string, Counts>;
  /** Clauses that should produce no flags and didn't. */
  cleanClausesCorrect: { correct: number; total: number };
  mistakes: { id: string; kind: "clauseType" | "falsePositive" | "falseNegative"; detail: string }[];
}

export function score(results: Scored[]): EvalReport {
  const perRule: Record<string, Counts> = {};
  const total: Counts = { tp: 0, fp: 0, fn: 0 };
  const mistakes: EvalReport["mistakes"] = [];
  let typeCorrect = 0;
  let clean = 0;
  let cleanCorrect = 0;

  const bump = (rule: string, key: keyof Counts) => {
    perRule[rule] ??= { tp: 0, fp: 0, fn: 0 };
    perRule[rule][key]++;
    total[key]++;
  };

  for (const r of results) {
    if (r.predicted.clauseType === r.expected.clauseType) typeCorrect++;
    else mistakes.push({ id: r.id, kind: "clauseType", detail: `expected ${r.expected.clauseType}, got ${r.predicted.clauseType}` });

    const expected = new Set(r.expected.flags);
    const predicted = new Set(r.predicted.flags);
    for (const rule of predicted) {
      if (expected.has(rule)) bump(rule, "tp");
      else {
        bump(rule, "fp");
        mistakes.push({ id: r.id, kind: "falsePositive", detail: rule });
      }
    }
    for (const rule of expected) {
      if (!predicted.has(rule)) {
        bump(rule, "fn");
        mistakes.push({ id: r.id, kind: "falseNegative", detail: rule });
      }
    }

    if (expected.size === 0) {
      clean++;
      if (predicted.size === 0) cleanCorrect++;
    }
  }

  const precision = ratio(total.tp, total.tp + total.fp);
  const recall = ratio(total.tp, total.tp + total.fn);
  return {
    items: results.length,
    clauseTypeAccuracy: ratio(typeCorrect, results.length),
    flags: { ...total, precision, recall, f1: precision + recall === 0 ? 0 : (2 * precision * recall) / (precision + recall) },
    perRule,
    cleanClausesCorrect: { correct: cleanCorrect, total: clean },
    mistakes,
  };
}

/** 0/0 is reported as 1 (nothing to get wrong), not NaN. */
function ratio(n: number, d: number): number {
  return d === 0 ? 1 : n / d;
}

const pct = (x: number) => `${(x * 100).toFixed(0)}%`;

/** The table that goes in the README. */
export function toMarkdown(report: EvalReport, meta: { model: string; date: string }): string {
  const f = report.flags;
  const lines = [
    `| Metric | Result |`,
    `|---|---|`,
    `| Clause-type accuracy | ${pct(report.clauseTypeAccuracy)} (${Math.round(report.clauseTypeAccuracy * report.items)}/${report.items}) |`,
    `| Flag precision | ${pct(f.precision)} (${f.tp}/${f.tp + f.fp}) |`,
    `| Flag recall | ${pct(f.recall)} (${f.tp}/${f.tp + f.fn}) |`,
    `| Flag F1 | ${pct(f.f1)} |`,
    `| Clean clauses with no false flags | ${report.cleanClausesCorrect.correct}/${report.cleanClausesCorrect.total} |`,
    ``,
    `<sub>${report.items} hand-labelled CUAD clauses · ${meta.model} · ${meta.date}</sub>`,
  ];
  return lines.join("\n");
}
