import type { ReactNode } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import { Loading } from "./Loading";
import { ErrorBanner } from "./ErrorBanner";

interface QueryBoundaryProps<T> {
  query: UseQueryResult<T>;
  /** Message shown when the data is empty. Omit to skip the empty state. */
  empty?: ReactNode;
  /** Emptiness predicate; defaults to `data.items.length === 0` for paginated shapes. */
  isEmpty?: (data: T) => boolean;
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
export function QueryBoundary<T>({ query, empty, isEmpty, children }: QueryBoundaryProps<T>) {
  if (query.isLoading) return <Loading />;
  if (query.isError) {
    return (
      <div className="card-body">
        <ErrorBanner error={query.error} />
      </div>
    );
  }
  if (query.data === undefined) return null;
  if (empty !== undefined && (isEmpty ?? defaultIsEmpty)(query.data)) {
    return <div className="empty-state">{empty}</div>;
  }
  return <>{children(query.data)}</>;
}
