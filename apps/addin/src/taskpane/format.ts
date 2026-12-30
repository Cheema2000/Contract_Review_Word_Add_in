/**
 * CUAD names contracts after their SEC filing, e.g.
 * "UpjohnInc_20200121_10-12G_EX-2.6_11948692_EX-2.6_Manufacturing Agreement_ Supply Agreement".
 * Shown as "UpjohnInc · Supply Agreement".
 */
export function prettyContractName(cuadTitle: string): string {
  const parts = cuadTitle.split("_").map((p) => p.trim()).filter(Boolean);
  const company = parts[0] ?? cuadTitle;
  const kind = (parts[parts.length - 1] ?? "")
    .replace(/^\d{4}-EX-[\d.]+-?/i, "") // "1999-EX-10-DISTRIBUTOR AGREEMENT" → "DISTRIBUTOR AGREEMENT"
    .toLowerCase()
    .replace(/\b\w/g, (c: string) => c.toUpperCase());
  return kind && parts.length > 1 ? `${company} · ${kind}` : company;
}

export function shorten(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}
