import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApplicationSecretDialog } from "./ApplicationSecretDialog";
import { buildEnvSnippet } from "./envSnippet";
import type { ApplicationCreatedResponse } from "../../types/api";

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
  created_at: "2026-09-03T10:00:00Z",
  updated_at: "2026-09-03T10:00:00Z",
  secret: "s3cr3t-en-clair",
};

/** Le presse-papier n'existe pas sous jsdom : on l'installe et on lit ce qui y est écrit. */
function stubClipboard() {
  const writeText = vi.fn((_text: string) => Promise.resolve());
  Object.assign(navigator, { clipboard: { writeText } });
  return writeText;
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("buildEnvSnippet", () => {
  it("ne garde que l'origine de l'API, préfixe de version exclu", () => {
    const snippet = buildEnvSnippet(APP, "https://auth.etic-insa.com/api/v1", "https://admin.etic-insa.com");
    expect(snippet).toContain("ETIC_MEMBERS_API=https://auth.etic-insa.com\n");
    expect(snippet).not.toContain("/api/v1");
  });

  it("résout une base d'API relative contre l'origine de l'admin", () => {
    const snippet = buildEnvSnippet(APP, "/api/v1", "https://admin.etic-insa.com");
    expect(snippet).toContain("ETIC_MEMBERS_API=https://admin.etic-insa.com");
  });

  it("porte le code et le secret, et l'URL d'autorisation quand le SSO est activé", () => {
    expect(buildEnvSnippet(APP, "/api/v1", "https://admin.etic-insa.com")).toBe(
      [
        "ETIC_MEMBERS_API=https://admin.etic-insa.com",
        "ETIC_MEMBERS_AUTHORIZE_URL=https://admin.etic-insa.com/authorize",
        "ETIC_APP_CODE=mon-app",
        "ETIC_APP_SECRET=s3cr3t-en-clair",
      ].join("\n"),
    );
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

    fireEvent.click(screen.getByRole("button", { name: "Copier" }));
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

    fireEvent.click(screen.getByRole("button", { name: "Copier" }));

    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Terminé" })).toBeInTheDocument(),
    );
    expect(screen.queryByRole("button", { name: "Fermer sans copier" })).not.toBeInTheDocument();
  });

  it("avertit qu'une rotation a déjà invalidé l'ancien secret", () => {
    render(<ApplicationSecretDialog application={APP} mode="rotated" onClose={() => {}} />);
    expect(screen.getByRole("alert")).toHaveTextContent(/L'ancien est déjà invalide/);
  });
});
