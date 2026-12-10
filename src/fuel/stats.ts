/** Linear-interpolated percentile of sorted values (0..1). */
export function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return Number.NaN;
  const index = (sorted.length - 1) * p;
  const lo = Math.floor(index);
  const hi = Math.ceil(index);
  const a = sorted[lo] ?? 0;
  const b = sorted[hi] ?? a;
  return round1(a + (b - a) * (index - lo));
}

export function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

export interface Summary {
  stations: number;
  minPpl: number;
  p25Ppl: number;
  medianPpl: number;
  maxPpl: number;
}

export function summarise(values: readonly number[]): Summary | undefined {
  if (values.length === 0) return undefined;
  const sorted = [...values].sort((a, b) => a - b);
  return {
    stations: sorted.length,
    minPpl: sorted[0] ?? 0,
    p25Ppl: percentile(sorted, 0.25),
    medianPpl: percentile(sorted, 0.5),
    maxPpl: sorted[sorted.length - 1] ?? 0,
  };
}
