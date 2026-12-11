// Percentile by nearest rank on a copy, so callers can keep appending to the source.
export function pct(values, p) {
  if (!values.length) return null;
  const s = Float64Array.from(values).sort();
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))];
}
export const round = (x, d = 1) => (x == null ? null : Math.round(x * 10 ** d) / 10 ** d);
export function summary(values) {
  return { n: values.length, p50: round(pct(values, 50)), p99: round(pct(values, 99)), max: round(pct(values, 100)) };
}
