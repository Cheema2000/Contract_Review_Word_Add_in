/**
 * Playbooks that ship with the code. The server seeds MongoDB with these on startup.
 * Kept out of index.ts so the add-in bundle doesn't carry the playbook JSON.
 */
import vendorSaasV1 from "../playbooks/vendor-saas-v1.json" with { type: "json" };
import cuadPrecedents from "../data/cuad-precedents.json" with { type: "json" };
import { Playbook } from "./playbook.js";
import { Precedent } from "./precedent.js";

export const BUNDLED_PLAYBOOKS: Playbook[] = [Playbook.parse(vendorSaasV1)];

/** 96 CUAD clauses (CC BY 4.0) used as precedent. Built by scripts/build-precedents.ts. */
export const BUNDLED_PRECEDENTS: Precedent[] = Precedent.array().parse(cuadPrecedents);
