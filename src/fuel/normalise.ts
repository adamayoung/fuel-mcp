/** Prices outside this band (pence per litre) are treated as entry errors and ignored. */
export const MIN_PPL = 50;
export const MAX_PPL = 500;

/**
 * Forecourts have entered prices in pounds (1.339), pence (133.9) and tenths of a penny (1339),
 * and the feed has carried zeros. Bring the first and last back to pence, then reject anything
 * still outside 50p to 500p. Returns undefined for a price we can't trust.
 */
export function normalisePpl(value: unknown): number | undefined {
  const raw = typeof value === 'string' ? Number(value.trim()) : value;
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) return undefined;
  let ppl = raw;
  if (ppl < 10) ppl *= 100;
  else if (ppl >= 1000) ppl /= 10;
  ppl = Math.round(ppl * 10) / 10;
  return ppl >= MIN_PPL && ppl <= MAX_PPL ? ppl : undefined;
}
