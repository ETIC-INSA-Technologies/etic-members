export function Loading({ label = "Chargement…" }: { label?: string }) {
  return <div className="loading-block">{label}</div>;
}
