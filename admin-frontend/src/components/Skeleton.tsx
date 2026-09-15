/**
 * Placeholders drawn in the shape of the content being loaded, so a page keeps its layout
 * while data arrives instead of flashing a « Chargement… » line and then jumping.
 *
 * The shapes are decorative (`aria-hidden`); a visually hidden status keeps the announcement
 * that <Loading> used to make to screen readers.
 */

function LoadingStatus() {
  return (
    <span className="sr-only" role="status" aria-live="polite">
      Chargement…
    </span>
  );
}

export function SkeletonLine({ width = "100%" }: { width?: string }) {
  return <span className="skeleton skeleton-line" style={{ width }} aria-hidden="true" />;
}

/** Rows of bars inside a card or a table area. */
export function SkeletonTable({ rows = 5, cols = 4 }: { rows?: number; cols?: number }) {
  const widths = ["70%", "55%", "80%", "40%", "60%"];
  return (
    <div className="skeleton-table">
      <LoadingStatus />
      {Array.from({ length: rows }, (_, row) => (
        <div className="skeleton-row" key={row} aria-hidden="true">
          {Array.from({ length: cols }, (_, col) => (
            <SkeletonLine key={col} width={widths[(row + col) % widths.length]} />
          ))}
        </div>
      ))}
    </div>
  );
}

/** A card's worth of text lines, for detail pages and summary cards. */
export function SkeletonCard({ lines = 3 }: { lines?: number }) {
  const widths = ["45%", "80%", "65%", "70%", "35%"];
  return (
    <div className="card">
      <div className="card-body skeleton-card">
        <LoadingStatus />
        {Array.from({ length: lines }, (_, index) => (
          <SkeletonLine key={index} width={widths[index % widths.length]} />
        ))}
      </div>
    </div>
  );
}

/** A detail page while its record loads: header line then two cards. */
export function SkeletonPage() {
  return (
    <>
      <div className="skeleton-header" aria-hidden="true">
        <SkeletonLine width="160px" />
        <SkeletonLine width="280px" />
      </div>
      <SkeletonCard lines={4} />
      <SkeletonCard lines={3} />
    </>
  );
}
