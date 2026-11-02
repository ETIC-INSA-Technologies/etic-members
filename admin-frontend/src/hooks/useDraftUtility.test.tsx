import { useState } from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { UseQueryResult } from "@tanstack/react-query";
import { Link, RouterProvider, createMemoryRouter } from "react-router-dom";
import { ErreurApi } from "@etic-insa/auth";
import { DRAFT_CONFLICT } from "../types/api";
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

function renderUtility(
  save: (payload: TestPayload, version: number) => Promise<{ draft: TestDraft | null }>,
  stored: TestDraft | null = null,
  remove: () => Promise<unknown> = async () => undefined,
) {
  const draftQuery = {
    data: { draft: stored },
    refetch: async () => ({ data: { draft: stored } }),
  } as unknown as UseQueryResult<{ draft: TestDraft | null }>;

  function ImportPage() {
    const [text, setText] = useState("");
    const draft = useDraftUtility<TestDraft, TestPayload>({
      draftQuery,
      payload: text === "" ? null : { text },
      save,
      remove,
      applyDraft: () => undefined,
      resetState: () => setText(""),
      exitTo: "/members",
      restartLabel: "Commencer un nouvel import",
    });
    return (
      <div>
        {draft.banners}
        {draft.resumePrompt ? <p>Reçu affiché</p> : null}
        {draft.initialized ? <p>Page prête</p> : null}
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

/** Un brouillon mené à son terme il y a `days` jours. */
function committedDraft(days: number): TestDraft {
  return {
    version: 3,
    completed_at: new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString(),
    updated_by_label: "Camille Durand",
    payload: { text: "" },
  };
}

describe("useDraftUtility — reçu d'un processus terminé", () => {
  const save = vi.fn(async (_payload: TestPayload, version: number) => ({
    draft: { version: version + 1, completed_at: null, updated_by_label: null } as TestDraft,
  }));

  it("montre encore le reçu d'un processus terminé il y a peu", async () => {
    const remove = vi.fn(async () => undefined);
    renderUtility(save, committedDraft(2), remove);

    await waitFor(() => expect(screen.getByText("Reçu affiché")).toBeInTheDocument());
    // Le lendemain d'un import, « il a bien eu lieu » est l'information qu'on vient chercher.
    expect(remove).not.toHaveBeenCalled();
  });

  it("efface sans rien demander un reçu périmé, et ouvre la page", async () => {
    const remove = vi.fn(async () => undefined);
    renderUtility(save, committedDraft(30), remove);

    await waitFor(() => expect(screen.getByText("Page prête")).toBeInTheDocument());
    expect(remove).toHaveBeenCalled();
    // Rien à reprendre, rien à perdre : pas de confirmation à cliquer un mois après coup.
    expect(screen.queryByText("Reçu affiché")).not.toBeInTheDocument();
  });

  it("retombe sur le reçu quand l'effacement échoue", async () => {
    const remove = vi.fn(async () => {
      throw new Error("réseau injoignable");
    });
    renderUtility(save, committedDraft(30), remove);

    // Mieux vaut un reçu de trop qu'une page qui ne s'ouvre jamais.
    await waitFor(() => expect(screen.getByText("Reçu affiché")).toBeInTheDocument());
  });

  it("montre la reprise d'une préparation en cours, quel que soit son âge", async () => {
    const remove = vi.fn(async () => undefined);
    const inProgress: TestDraft = {
      version: 3,
      completed_at: null,
      updated_by_label: "Camille Durand",
      payload: { text: "camille@etic" },
    };
    renderUtility(save, inProgress, remove);

    await waitFor(() => expect(screen.getByText("Reçu affiché")).toBeInTheDocument());
    // Là, « repartir de zéro » détruirait du travail : rien ne s'efface tout seul.
    expect(remove).not.toHaveBeenCalled();
  });
});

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

  it("reste sur la page quand l'admin choisit de rester", async () => {
    const save = vi.fn(async () => {
      throw new Error("réseau injoignable");
    });
    renderUtility(save);

    fireEvent.change(screen.getByLabelText("ligne"), { target: { value: "camille@etic" } });
    fireEvent.click(screen.getByText("Comptes membres"));

    const dialog = await screen.findByRole("alertdialog", { name: "Brouillon non enregistré" });
    expect(within(dialog).getByText(/réseau injoignable/)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Annuler" }));

    await waitFor(() =>
      expect(screen.queryByText("Brouillon non enregistré")).not.toBeInTheDocument(),
    );
    expect(screen.queryByRole("heading", { name: "Comptes membres" })).not.toBeInTheDocument();
    expect(screen.getByLabelText("ligne")).toHaveValue("camille@etic");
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

type Save = (payload: TestPayload, version: number) => Promise<{ draft: TestDraft | null }>;

/** Écriture réussie : la version suivante. */
const saved: Save = async (_payload, version) => ({
  draft: { version: version + 1, completed_at: null, updated_by_label: null, payload: { text: "" } },
});

describe("useDraftUtility — échecs d'écriture de fond", () => {
  it("dit qu'une écriture a échoué et la rejoue sur « Réessayer »", async () => {
    const save = vi
      .fn<Save>()
      .mockRejectedValueOnce(new Error("réseau injoignable"))
      .mockImplementation(saved);
    renderUtility(save);

    fireEvent.change(screen.getByLabelText("ligne"), { target: { value: "camille@etic" } });

    // Après le debounce (1,2 s).
    const banner = await screen.findByRole("alert", {}, { timeout: 3000 });
    expect(banner).toHaveTextContent(
      "Le brouillon n'a pas pu être enregistré : réseau injoignable",
    );
    expect(banner).toHaveTextContent("Vos modifications sont toujours à l'écran.");

    fireEvent.click(within(banner).getByRole("button", { name: "Réessayer" }));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
  });

  it("propose recharger ou écraser sur un conflit, et écrase à la version du serveur", async () => {
    const save = vi
      .fn<Save>()
      .mockRejectedValueOnce(
        new ErreurApi(409, DRAFT_CONFLICT, "Brouillon modifié.", {
          current_version: 7,
          updated_by_label: "Camille Durand",
        }),
      )
      .mockImplementation(saved);
    renderUtility(save);

    fireEvent.change(screen.getByLabelText("ligne"), { target: { value: "camille@etic" } });

    const dialog = await screen.findByRole(
      "dialog",
      { name: "Brouillon modifié ailleurs" },
      { timeout: 3000 },
    );
    expect(dialog).toHaveTextContent(
      "Camille Durand a modifié ce brouillon depuis que vous l'avez ouvert.",
    );
    expect(
      within(dialog).getByRole("button", { name: "Recharger le brouillon" }),
    ).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole("button", { name: "Écraser avec ma version" }));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
    expect(save.mock.calls[1]).toEqual([{ text: "camille@etic" }, 7]);
    await waitFor(() =>
      expect(screen.queryByText("Brouillon modifié ailleurs")).not.toBeInTheDocument(),
    );
  });
});
