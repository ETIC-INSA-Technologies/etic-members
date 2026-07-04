interface PaginationProps {
  total: number;
  limit: number;
  offset: number;
  onOffsetChange: (offset: number) => void;
}

export function Pagination({ total, limit, offset, onOffsetChange }: PaginationProps) {
  if (total <= limit) return null;
  const page = Math.floor(offset / limit) + 1;
  const pageCount = Math.max(1, Math.ceil(total / limit));

  return (
    <div className="pagination">
      <span>
        {total} résultat{total > 1 ? "s" : ""} · page {page}/{pageCount}
      </span>
      <button
        type="button"
        className="btn btn-sm"
        disabled={offset === 0}
        onClick={() => onOffsetChange(Math.max(0, offset - limit))}
      >
        Précédent
      </button>
      <button
        type="button"
        className="btn btn-sm"
        disabled={offset + limit >= total}
        onClick={() => onOffsetChange(offset + limit)}
      >
        Suivant
      </button>
    </div>
  );
}
