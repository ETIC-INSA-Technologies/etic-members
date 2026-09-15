import type { ReactNode } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import { ErrorBanner } from "./ErrorBanner";
import { EmptyState } from "./EmptyState";
import { SkeletonTable } from "./Skeleton";

interface QueryBoundaryProps<T> {
  query: UseQueryResult<T>;
  /** Shown when the data is empty: a string becomes an <EmptyState> title, a node (an
   * <EmptyState> with an action, say) is rendered as is. Omit to skip the empty state. */
  empty?: ReactNode;
  /** Emptiness predicate; defaults to `data.items.length === 0` for paginated shapes. */
  isEmpty?: (data: T) => boolean;
  /** Placeholder while loading, in the shape of the content; defaults to table rows. */
  skeleton?: ReactNode;
  /** Forces the loading branch — for a query still waiting on its input (a disabled query is
   * neither loading nor loaded, and would otherwise render nothing). */
  pending?: boolean;
  children: (data: T) => ReactNode;
}

function defaultIsEmpty(data: unknown): boolean {
  const items = (data as { items?: unknown })?.items;
  return Array.isArray(items) && items.length === 0;
}

/**
 * The uniform loading / error / empty / success switch for a react-query
 * result, meant to live inside a `.card`. Pages render only the success case;
 * the three other states look and behave the same everywhere.
 */
export function QueryBoundary<T>({
  query,
  empty,
  isEmpty,
  skeleton,
  pending = false,
  children,
}: QueryBoundaryProps<T>) {
  if (pending || query.isLoading) return <>{skeleton ?? <SkeletonTable />}</>;
  if (query.isError) {
    return (
      <div className="card-body">
        <ErrorBanner error={query.error} />
      </div>
    );
  }
  if (query.data === undefined) return null;
  if (empty !== undefined && (isEmpty ?? defaultIsEmpty)(query.data)) {
    return typeof empty === "string" ? <EmptyState title={empty} /> : <>{empty}</>;
  }
  return <>{children(query.data)}</>;
}
