import type { ReactNode } from "react";
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";

import { useCriticalToggle } from "./useCriticalToggle";

interface Row {
  id: string;
  is_system?: boolean;
}

const LIST_KEY = ["permissions", { limit: 25 }];

/** Two rows, one already tagged critical, in a paginated cache keyed like the real page. */
function seed(client: QueryClient) {
  client.setQueryData(LIST_KEY, {
    items: [
      { id: "a", is_system: false },
      { id: "b", is_system: true },
    ] satisfies Row[],
  });
}

function itemsOf(client: QueryClient) {
  return client.getQueryData<{ items: Row[] }>(LIST_KEY)?.items;
}

function render(mutationFn: (item: Row, isCritical: boolean) => Promise<unknown>) {
  const client = new QueryClient({
    defaultOptions: { mutations: { retry: false }, queries: { retry: false } },
  });
  seed(client);

  function wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  }

  const hook = renderHook(
    () => useCriticalToggle<Row>({ queryKey: ["permissions"], mutationFn }),
    { wrapper },
  );
  return { ...hook, client };
}

describe("useCriticalToggle", () => {
  it("flips the tag in the cache before the server answers, and leaves the other rows alone", async () => {
    // Never resolves: whatever we observe is purely the optimistic patch.
    const mutationFn = vi.fn().mockReturnValue(new Promise(() => {}));
    const { result, client } = render(mutationFn);

    result.current.mutate({ id: "a", is_system: false });

    await waitFor(() => expect(itemsOf(client)?.[0].is_system).toBe(true));
    expect(itemsOf(client)?.[1].is_system).toBe(true); // untouched
    expect(mutationFn).toHaveBeenCalledWith({ id: "a", is_system: false }, true);
  });

  it("removes the tag as readily as it adds it", async () => {
    const mutationFn = vi.fn().mockReturnValue(new Promise(() => {}));
    const { result, client } = render(mutationFn);

    result.current.mutate({ id: "b", is_system: true });

    await waitFor(() => expect(itemsOf(client)?.[1].is_system).toBe(false));
    expect(mutationFn).toHaveBeenCalledWith({ id: "b", is_system: true }, false);
  });

  it("rolls the cache back when the request fails, so the UI never lies", async () => {
    const mutationFn = vi.fn().mockRejectedValue(new Error("403"));
    const { result, client } = render(mutationFn);

    result.current.mutate({ id: "a", is_system: false });

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(itemsOf(client)?.[0].is_system).toBe(false);
  });
});
