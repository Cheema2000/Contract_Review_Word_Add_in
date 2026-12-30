import { z } from "zod";
import { CUAD_CATEGORIES } from "./cuad.js";

/**
 * A real clause from another contract (from CUAD), shown next to a flag as precedent:
 * "here is how other agreements word this". Retrieved by keyword search.
 */
export const Precedent = z.object({
  id: z.string(),
  category: z.enum(CUAD_CATEGORIES),
  /** CUAD's file name for the source contract, e.g. "ACME_2019-EX-10.1-LICENSE AGREEMENT". */
  contract: z.string(),
  text: z.string(),
});
export type Precedent = z.infer<typeof Precedent>;
