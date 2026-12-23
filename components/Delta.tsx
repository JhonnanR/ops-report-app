/** The change between two percentages, e.g. "+15%" (green) or "-10%" (red). Nothing when there's no change. */
export default function Delta({
  from,
  to,
}: {
  from: number | null | undefined;
  to: number | null | undefined;
}) {
  const d = Math.round((to ?? 0) - (from ?? 0));
  if (d === 0) return null;
  return (
    <span className={`delta ${d > 0 ? "up" : "down"}`}>
      {d > 0 ? `+${d}%` : `${d}%`}
    </span>
  );
}
