/**
 * The 41 clause categories annotated in CUAD (Contract Understanding Atticus Dataset).
 * Names match the column headers in CUAD v1's master_clauses.csv.
 *
 * We keep this list so a playbook can say which CUAD labels correspond to each of
 * our clause types. In Phase 5 (RAG) and Phase 6 (evals) that mapping tells us which
 * CUAD examples to use as precedents and as gold labels.
 */
export const CUAD_CATEGORIES = [
  "Document Name",
  "Parties",
  "Agreement Date",
  "Effective Date",
  "Expiration Date",
  "Renewal Term",
  "Notice Period To Terminate Renewal",
  "Governing Law",
  "Most Favored Nation",
  "Competitive Restriction Exception",
  "Non-Compete",
  "Exclusivity",
  "No-Solicit Of Customers",
  "No-Solicit Of Employees",
  "Non-Disparagement",
  "Termination For Convenience",
  "Rofr/Rofo/Rofn",
  "Change Of Control",
  "Anti-Assignment",
  "Revenue/Profit Sharing",
  "Price Restrictions",
  "Minimum Commitment",
  "Volume Restriction",
  "Ip Ownership Assignment",
  "Joint Ip Ownership",
  "License Grant",
  "Non-Transferable License",
  "Affiliate License-Licensor",
  "Affiliate License-Licensee",
  "Unlimited/All-You-Can-Eat-License",
  "Irrevocable Or Perpetual License",
  "Source Code Escrow",
  "Post-Termination Services",
  "Audit Rights",
  "Uncapped Liability",
  "Cap On Liability",
  "Liquidated Damages",
  "Warranty Duration",
  "Insurance",
  "Covenant Not To Sue",
  "Third Party Beneficiary",
] as const;

export type CuadCategory = (typeof CUAD_CATEGORIES)[number];
