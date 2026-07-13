import { useState } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { UseQueryResult } from "@tanstack/react-query";
import { Link, RouterProvider, createMemoryRouter } from "react-router-dom";
import { useDraftUtility } from "./useDraftUtility";
import type { DraftLike } from "./useDraftUtility";

/**
 * Ce que ce test protège : **quitter la page autrement que par le bouton « Quitter »**.
 *
 * Un lien de la barre latérale démonte la page, et le démontage annule le timer de debounce sans
 * rien écrire : jusqu'à 1,2 s de frappes disparaissaient en silence. La navigation est donc
 * retenue le temps d'écrire — sans rien demander à l'admin, puisque l'écriture est possible.
 */

interface TestDraft extends DraftLike {
  payload: { text: string };
}

interface TestPayload {
  text: string;
}

function renderUtility(save: (payload: TestPayload, version: number) => Promise<{ draft: TestDraft | null }>) {
  const draftQuery = {
    data: { draft: null },
    refetch: async () => ({ data: { draft: null } }),
  } as unknown as UseQueryResult<{ draft: TestDraft | null }>;

  function ImportPage() {
    const [text, setText] = useState("");
    const draft = useDraftUtility<TestDraft, TestPayload>({
      draftQuery,
      payload: text === "" ? null : { text },
      save,
      remove: async () => undefined,
      applyDraft: () => undefined,
      resetState: () => setText(""),
      exitTo: "/members",
      restartLabel: "Commencer un nouvel import",
    });
    return (
      <div>
        {draft.banners}
        <input
          aria-label="ligne"
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
        <Link to="/members">Comptes membres</Link>
      </div>
    );
  }

  const router = createMemoryRouter(
    [
      { path: "/members/import", element: <ImportPage /> },
      { path: "/members", element: <h1>Comptes membres</h1> },
    ],
    { initialEntries: ["/members/import"] },
  );

  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });

  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

afterEach(cleanup);

describe("useDraftUtility — garde de navigation", () => {
  it("écrit le brouillon avant de laisser partir une navigation interne", async () => {
    const save = vi.fn(async (_payload: TestPayload, version: number) => ({
      draft: { version: version + 1, completed_at: null, updated_by_label: null } as TestDraft,
    }));
    renderUtility(save);

    // Une frappe, puis un clic sur la navigation AVANT que le debounce (1,2 s) ait expiré :
    // c'est le scénario qui perdait la saisie.
    fireEvent.change(screen.getByLabelText("ligne"), { target: { value: "camille@etic" } });
    fireEvent.click(screen.getByText("Comptes membres"));

    // Rien n'est demandé à l'admin : on écrit, puis on laisse passer.
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect(save.mock.calls[0][0]).toEqual({ text: "camille@etic" });
    await waitFor(() =>
      expect(screen.getByRole("heading", { name: "Comptes membres" })).toBeInTheDocument(),
    );
  });

  it("prévient — et ne perd rien sans le dire — quand cette écriture échoue", async () => {
    const save = vi.fn(async () => {
      throw new Error("réseau injoignable");
    });
    renderUtility(save);

    fireEvent.change(screen.getByLabelText("ligne"), { target: { value: "camille@etic" } });
    fireEvent.click(screen.getByText("Comptes membres"));

    // Toujours sur la page, et prévenu.
    await waitFor(() =>
      expect(screen.getByText("Brouillon non enregistré")).toBeInTheDocument(),
    );
    expect(screen.queryByRole("heading", { name: "Comptes membres" })).not.toBeInTheDocument();

    // Quitter reste possible, mais en connaissance de cause.
    fireEvent.click(screen.getByText("Quitter sans enregistrer"));
    await waitFor(() =>
      expect(screen.getByRole("heading", { name: "Comptes membres" })).toBeInTheDocument(),
    );
  });

  it("ne retient pas une navigation quand tout est déjà écrit", async () => {
    const save = vi.fn(async (_payload: TestPayload, version: number) => ({
      draft: { version: version + 1, completed_at: null, updated_by_label: null } as TestDraft,
    }));
    renderUtility(save);

    // Aucune frappe : rien à écrire, la navigation passe sans un appel.
    fireEvent.click(screen.getByText("Comptes membres"));
    await waitFor(() =>
      expect(screen.getByRole("heading", { name: "Comptes membres" })).toBeInTheDocument(),
    );
    expect(save).not.toHaveBeenCalled();
  });
});
