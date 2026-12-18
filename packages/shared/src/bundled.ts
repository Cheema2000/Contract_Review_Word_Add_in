/**
 * Playbooks that ship with the code. The server seeds MongoDB with these on startup.
 * Kept out of index.ts so the add-in bundle doesn't carry the playbook JSON.
 */
import vendorSaasV1 from "../playbooks/vendor-saas-v1.json" with { type: "json" };
import { Playbook } from "./playbook.js";

export const BUNDLED_PLAYBOOKS: Playbook[] = [Playbook.parse(vendorSaasV1)];
