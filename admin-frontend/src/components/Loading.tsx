/**
 * Indicateur d'attente. `role="status"` + `aria-live="polite"` : le libellé est annoncé aux
 * lecteurs d'écran quand il apparaît ou change (« Validation du jeton Google… »), sans
 * interrompre ce qui est en cours de lecture.
 */
export function Loading({ label = "Chargement…" }: { label?: string }) {
  return (
    <div className="loading-block" role="status" aria-live="polite">
      {label}
    </div>
  );
}
