/**
 * Usage: tsx scripts/validate-playbook.ts <path-to-playbook.json>
 * Exits with code 1 if the playbook is invalid, so CI can run it.
 */
import { readFileSync } from "node:fs";
import { z } from "zod";
import { Playbook, SEVERITY_RANK } from "../src/playbook.js";

const path = process.argv[2];
if (!path) {
  console.error("Usage: validate-playbook <path-to-playbook.json>");
  process.exit(1);
}

const result = Playbook.safeParse(JSON.parse(readFileSync(path, "utf8")));

if (!result.success) {
  console.error(`✗ ${path} is not a valid playbook:\n`);
  console.error(z.prettifyError(result.error));
  process.exit(1);
}

const pb = result.data;
console.log(`✓ ${pb.name} (v${pb.version}): ${pb.rules.length} rules across ${pb.clauseTypes.length} clause types\n`);

const sorted = [...pb.rules].sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity]);
console.table(sorted.map((r) => ({ id: r.id, severity: r.severity, clauseType: r.clauseType, title: r.title })));
