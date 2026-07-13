import { useMutation, useQueryClient } from "@tanstack/react-query";

/** Anything carrying the "critical" (is_system) tag: a group, a permission. */
interface Taggable {
  id: string;
  is_system?: boolean;
}

/** The list responses these pages render: `{ items, total, … }`. */
interface Page<T> {
  items: T[];
}

interface UseCriticalToggleOptions<T extends Taggable> {
  /** Root of the query keys holding the lists to patch (e.g. `["permissions"]`, which also
   * matches the paginated `["permissions", params]` caches). */
  queryKey: readonly unknown[];
  /** Sends the tag change to the server. */
  mutationFn: (item: T, isCritical: boolean) => Promise<unknown>;
}

/**
 * Toggles the critical tag *optimistically*: the cached lists are patched the moment the button
 * is pressed, so the padlock flips instantly and the table never blanks out waiting for the
 * server. Without this, the `invalidateQueries` refetch made the whole column flicker — every
 * row re-rendered, and the tag only moved once the round trip came back.
 *
 * A failed request rolls the cache back to exactly what it was, and the settled refetch has the
 * last word, so the optimism can never leave the UI out of step with the server.
 */
export function useCriticalToggle<T extends Taggable>({
  queryKey,
  mutationFn,
}: UseCriticalToggleOptions<T>) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (item: T) => mutationFn(item, !item.is_system),

    onMutate: async (item: T) => {
      // A refetch already in flight would land *after* the patch and undo it.
      await queryClient.cancelQueries({ queryKey });

      const previous = queryClient.getQueriesData<Page<T>>({ queryKey });
      queryClient.setQueriesData<Page<T>>({ queryKey }, (page) =>
        page
          ? {
              ...page,
              items: page.items.map((row) =>
                row.id === item.id ? { ...row, is_system: !item.is_system } : row,
              ),
            }
          : page,
      );

      return { previous };
    },

    onError: (_error, _item, context) => {
      for (const [key, data] of context?.previous ?? []) {
        queryClient.setQueryData(key, data);
      }
    },

    onSettled: () => queryClient.invalidateQueries({ queryKey }),
  });
}
