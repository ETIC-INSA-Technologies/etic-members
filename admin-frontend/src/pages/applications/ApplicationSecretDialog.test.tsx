import type { ReactElement } from "react";
import { act, cleanup, fireEvent, render as rtlRender, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApplicationSecretDialog } from "./ApplicationSecretDialog";
import { authorizeUrl, buildEnvSnippet } from "./envSnippet";
import { applicationsApi } from "../../api/applications";
import { ErreurApi } from "@etic-insa/auth";
import type { ApplicationCreatedResponse } from "../../types/api";

vi.mock("../../api/applications", () => ({
  applicationsApi: { revokePreviousSecret: vi.fn() },
}));

/** Le dialogue peut invalider l'ancien secret (mutation react-query) : il lui faut un client. */
function render(ui: ReactElement) {
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  return rtlRender(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

/**
 * Ce que ce test protège : **le secret ne s'affiche qu'une fois**.
 *
 * Le serveur n'en garde que le hash, donc un dialogue qui n'afficherait pas la valeur, ne la
 * mettrait pas dans le presse-papier, ou l'oublierait du bloc `.env`, laisse l'admin sans
 * autre recours qu'une régénération — et le satellite hors service en attendant.
 */

const APP: ApplicationCreatedResponse = {
  id: "11111111-1111-1111-1111-111111111111",
  code: "mon-app",
  name: "Mon app",
  description: null,
  base_url: null,
  is_active: true,
  sso_enabled: true,
  redirect_uris: ["https://mon-app.etic-insa.com/auth/callback"],
  previous_secret_expires_at: null,
  created_at: "2026-09-03T10:00:00Z",
  updated_at: "2026-09-03T10:00:00Z",
  secret: "s3cr3t-en-clair",
};

/** Un presse-papier factice, pour lire ce qui y est écrit. */
function stubClipboard() {
  const writeText = vi.fn((_text: string) => Promise.resolve());
  // `userEvent.setup()` installe son propre presse-papier en lecture seule : on le remplace.
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  return writeText;
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("authorizeUrl", () => {
  it("sert le point d'entrée SSO depuis l'origine de l'API, relative ou non", () => {
    expect(authorizeUrl("https://auth.etic-insa.com/api/v1", "https://admin.etic-insa.com")).toBe(
      "https://auth.etic-insa.com/api/v1/auth/sso/authorize",
    );
    expect(authorizeUrl("/api/v1", "https://admin.etic-insa.com")).toBe(
      "https://admin.etic-insa.com/api/v1/auth/sso/authorize",
    );
  });
});

describe("buildEnvSnippet", () => {
  it("ne garde que l'origine de l'API, préfixe de version exclu", () => {
    const snippet = buildEnvSnippet(APP, "https://auth.etic-insa.com/api/v1", "https://admin.etic-insa.com");
    expect(snippet).toContain("ETIC_MEMBERS_API=https://auth.etic-insa.com\n");
    expect(snippet).not.toMatch(/ETIC_MEMBERS_API=.*\/api\/v1/);
  });

  it("résout une base d'API relative contre l'origine de l'admin", () => {
    const snippet = buildEnvSnippet(APP, "/api/v1", "https://admin.etic-insa.com");
    expect(snippet).toContain("ETIC_MEMBERS_API=https://admin.etic-insa.com");
  });

  it("porte le code et le secret, et l'URL d'autorisation quand le SSO est activé", () => {
    expect(buildEnvSnippet(APP, "/api/v1", "https://admin.etic-insa.com")).toBe(
      [
        "ETIC_MEMBERS_API=https://admin.etic-insa.com",
        "ETIC_MEMBERS_AUTHORIZE_URL=https://admin.etic-insa.com/api/v1/auth/sso/authorize",
        "ETIC_APP_CODE=mon-app",
        "ETIC_APP_SECRET=s3cr3t-en-clair",
      ].join("\n"),
    );
  });

  it("pointe l'URL d'autorisation sur l'API, pas sur l'admin, quand les origines diffèrent", () => {
    const snippet = buildEnvSnippet(APP, "https://auth.etic-insa.com/api/v1", "https://admin.etic-insa.com");
    expect(snippet).toContain(
      "ETIC_MEMBERS_AUTHORIZE_URL=https://auth.etic-insa.com/api/v1/auth/sso/authorize",
    );
    expect(snippet).not.toContain("admin.etic-insa.com");
  });

  it("omet l'URL d'autorisation pour une application sans SSO", () => {
    const snippet = buildEnvSnippet({ ...APP, sso_enabled: false }, "/api/v1", "https://admin.etic-insa.com");
    expect(snippet).not.toContain("AUTHORIZE_URL");
    expect(snippet).toContain("ETIC_APP_SECRET=s3cr3t-en-clair");
  });
});

describe("ApplicationSecretDialog", () => {
  it("affiche le secret en clair et le copie", async () => {
    const writeText = stubClipboard();
    render(<ApplicationSecretDialog application={APP} mode="created" onClose={() => {}} />);

    expect(screen.getByLabelText(/Secret de/)).toHaveValue("s3cr3t-en-clair");

    fireEvent.click(screen.getByRole("button", { name: "Copier le secret" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("s3cr3t-en-clair"));
  });

  it("copie le bloc .env complet", async () => {
    const writeText = stubClipboard();
    render(<ApplicationSecretDialog application={APP} mode="created" onClose={() => {}} />);

    fireEvent.click(screen.getByRole("button", { name: /Copier le bloc/ }));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    const copied = writeText.mock.calls[0][0];
    expect(copied).toContain("ETIC_APP_CODE=mon-app");
    expect(copied).toContain("ETIC_APP_SECRET=s3cr3t-en-clair");
  });

  it("annonce la conséquence d'une fermeture tant que rien n'est copié", async () => {
    stubClipboard();
    render(<ApplicationSecretDialog application={APP} mode="created" onClose={() => {}} />);

    expect(screen.getByRole("button", { name: "Fermer sans copier" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Copier le secret" }));

    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Terminé" })).toBeInTheDocument(),
    );
    expect(screen.queryByRole("button", { name: "Fermer sans copier" })).not.toBeInTheDocument();
  });

  it("avertit qu'une rotation a déjà invalidé l'ancien secret", () => {
    render(<ApplicationSecretDialog application={APP} mode="rotated" onClose={() => {}} />);
    expect(screen.getByRole("alert")).toHaveTextContent(/L'ancien est déjà invalide/);
    expect(screen.queryByRole("button", { name: /Invalider l'ancien secret/ })).not.toBeInTheDocument();
  });
});

/**
 * Après une rotation, l'ancien secret reste accepté pendant le chevauchement. S'il a fuité,
 * l'admin doit pouvoir le couper tout de suite — mais jamais d'un clic distrait : un satellite
 * pas encore redéployé recevrait des 401.
 */
describe("ApplicationSecretDialog — invalidation de l'ancien secret", () => {
  const FUTURE = new Date(Date.now() + 3600_000).toISOString();
  const ROTATED = { ...APP, previous_secret_expires_at: FUTURE };
  const revoke = () => vi.mocked(applicationsApi.revokePreviousSecret);

  it("propose l'invalidation pendant le chevauchement, avec son échéance", () => {
    render(<ApplicationSecretDialog application={ROTATED} mode="rotated" onClose={() => {}} />);
    const alert = screen.getAllByRole("alert")[0];
    expect(alert).toHaveTextContent(/L'ancien secret reste accepté jusqu'au/);
    expect(alert).toHaveTextContent(/Si l'ancien secret a fuité, invalidez-le immédiatement :/);
    expect(screen.getByRole("button", { name: "Invalider l'ancien secret maintenant" })).toBeInTheDocument();
  });

  it("ne propose rien pour une échéance déjà passée, ni à la création", () => {
    const past = { ...APP, previous_secret_expires_at: "2020-01-01T00:00:00Z" };
    render(<ApplicationSecretDialog application={past} mode="rotated" onClose={() => {}} />);
    expect(screen.queryByRole("button", { name: /Invalider l'ancien secret/ })).not.toBeInTheDocument();
    cleanup();
    render(<ApplicationSecretDialog application={ROTATED} mode="created" onClose={() => {}} />);
    expect(screen.queryByRole("button", { name: /Invalider l'ancien secret/ })).not.toBeInTheDocument();
  });

  it("demande confirmation, appelle l'API, puis annonce l'invalidation", async () => {
    revoke().mockReset().mockResolvedValue({ ...APP, previous_secret_expires_at: null });
    render(<ApplicationSecretDialog application={ROTATED} mode="rotated" onClose={() => {}} />);

    fireEvent.click(screen.getByRole("button", { name: "Invalider l'ancien secret maintenant" }));
    expect(revoke()).not.toHaveBeenCalled();
    const confirm = screen.getByRole("alertdialog", { name: "Invalider l'ancien secret" });
    expect(confirm).toHaveTextContent(/recevra des 401/);

    fireEvent.click(screen.getByRole("button", { name: "Invalider l'ancien secret" }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("L'ancien secret est invalidé."));
    expect(revoke()).toHaveBeenCalledWith(APP.id);
    expect(screen.getByRole("alert")).not.toHaveTextContent(/reste accepté jusqu'au/);
    expect(screen.queryByRole("button", { name: /Invalider l'ancien secret/ })).not.toBeInTheDocument();
    // Le secret est toujours là, rien n'a été perdu en route.
    expect(screen.getByLabelText(/Secret de/)).toHaveValue("s3cr3t-en-clair");
  });

  it("n'appelle rien quand on annule la confirmation", () => {
    revoke().mockReset();
    render(<ApplicationSecretDialog application={ROTATED} mode="rotated" onClose={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "Invalider l'ancien secret maintenant" }));
    fireEvent.click(screen.getByRole("button", { name: "Annuler" }));
    expect(revoke()).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Invalider l'ancien secret maintenant" })).toBeInTheDocument();
  });

  it("affiche l'échec de l'API dans la confirmation", async () => {
    revoke().mockReset().mockRejectedValue(new ErreurApi(403, "forbidden", "Permission refusée", null));
    render(<ApplicationSecretDialog application={ROTATED} mode="rotated" onClose={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "Invalider l'ancien secret maintenant" }));
    fireEvent.click(screen.getByRole("button", { name: "Invalider l'ancien secret" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Permission refusée");
    expect(screen.getByRole("alertdialog", { name: "Invalider l'ancien secret" })).toBeInTheDocument();
  });
});

/**
 * Les fermetures sans libellé (Échap, clic à côté, croix) n'ont rien pour dire « le secret sera
 * perdu » : elles passent par une confirmation tant que rien n'a été copié.
 */
describe("ApplicationSecretDialog — fermeture implicite", () => {
  it("demande confirmation sur Échap tant que rien n'est copié, et ferme sur confirmation", () => {
    const onClose = vi.fn();
    render(<ApplicationSecretDialog application={APP} mode="created" onClose={onClose} />);

    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
    const confirm = screen.getByRole("alertdialog", { name: "Fermer sans copier le secret ?" });
    expect(confirm).toHaveTextContent(/il faudra en régénérer un nouveau/);

    fireEvent.click(screen.getByRole("button", { name: "Fermer sans copier" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("revient au secret quand on annule la confirmation", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(<ApplicationSecretDialog application={APP} mode="created" onClose={onClose} />);

    // Clic à côté du dialogue, sur le voile.
    await user.click(document.querySelector('[data-slot="dialog-overlay"]') as HTMLElement);
    expect(screen.getByRole("alertdialog", { name: "Fermer sans copier le secret ?" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Annuler" }));
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByLabelText(/Secret de/)).toHaveValue("s3cr3t-en-clair");
  });

  it("demande aussi confirmation sur la croix", () => {
    const onClose = vi.fn();
    render(<ApplicationSecretDialog application={APP} mode="created" onClose={onClose} />);
    fireEvent.click(screen.getByRole("button", { name: "Fermer" }));
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole("alertdialog", { name: "Fermer sans copier le secret ?" })).toBeInTheDocument();
  });

  it("ferme directement une fois le secret copié", async () => {
    stubClipboard();
    const onClose = vi.fn();
    render(<ApplicationSecretDialog application={APP} mode="created" onClose={onClose} />);

    fireEvent.click(screen.getByRole("button", { name: "Copier le secret" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Terminé" })).toBeInTheDocument());
    // La copie arrive hors de tout événement React : on laisse les effets en attente se jouer
    // (le navigateur le fait avant tout événement discret ; happy-dom, lui, n'attend rien).
    await act(async () => {});

    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("alertdialog", { name: "Fermer sans copier le secret ?" })).not.toBeInTheDocument();
  });

  it("le bouton « Fermer sans copier » du pied, lui, porte déjà la conséquence : pas de confirmation", () => {
    const onClose = vi.fn();
    render(<ApplicationSecretDialog application={APP} mode="created" onClose={onClose} />);
    fireEvent.click(screen.getByRole("button", { name: "Fermer sans copier" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
