interface PaginationProps {
  total: number;
  limit: number;
  offset: number;
  onOffsetChange: (offset: number) => void;
}

/**
 * Compact page window: always shows the first and last page, the current page and
 * its neighbours, and an ellipsis ("…") where pages are skipped. E.g. for page 6
 * of 20: 1 … 5 6 7 … 20.
 */
function pageWindow(current: number, pageCount: number): (number | "ellipsis")[] {
  const pages = new Set<number>([1, pageCount, current, current - 1, current + 1]);
  const sorted = [...pages].filter((p) => p >= 1 && p <= pageCount).sort((a, b) => a - b);

  const out: (number | "ellipsis")[] = [];
  let prev = 0;
  for (const p of sorted) {
    if (p - prev > 1) out.push("ellipsis");
    out.push(p);
    prev = p;
  }
  return out;
}

/** Centered page navigation shown below a paginated table. */
export function Pagination({ total, limit, offset, onOffsetChange }: PaginationProps) {
  const pageCount = Math.max(1, Math.ceil(total / limit));
  if (pageCount <= 1) return null;

  const page = Math.floor(offset / limit) + 1;
  const goTo = (target: number) => {
    const clamped = Math.min(Math.max(1, target), pageCount);
    onOffsetChange((clamped - 1) * limit);
  };

  return (
    <nav className="pagination" aria-label="Pagination">
      <button
        type="button"
        className="btn btn-sm"
        disabled={page === 1}
        onClick={() => goTo(page - 1)}
      >
        ‹ Précédent
      </button>
      <div className="pagination-pages">
        {pageWindow(page, pageCount).map((p, i) =>
          p === "ellipsis" ? (
            <span key={`e${i}`} className="pagination-ellipsis" aria-hidden="true">
              …
            </span>
          ) : (
            <button
              key={p}
              type="button"
              className={`btn btn-sm pagination-page${p === page ? " is-active" : ""}`}
              aria-current={p === page ? "page" : undefined}
              onClick={() => goTo(p)}
            >
              {p}
            </button>
          ),
        )}
      </div>
      <button
        type="button"
        className="btn btn-sm"
        disabled={page === pageCount}
        onClick={() => goTo(page + 1)}
      >
        Suivant ›
      </button>
    </nav>
  );
}
