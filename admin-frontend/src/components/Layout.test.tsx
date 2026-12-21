import { StrictMode, act } from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { LienProvider } from "@etic-insa/ui";

import { Layout } from "./Layout";
import { RouterLink } from "./RouterLink";
import { resumeSso } from "../auth/ssoResumeNavigation";
import { setMobileViewport } from "@etic-insa/ui/test";

// Droits du compte connecté : tous par défaut, un test en retire en remplissant `denied`.
const auth = vi.hoisted(() => ({
  denied: new Set<string>(),
  photoVersion: 0,
  hasPhoto: false,
  otherAccounts: [] as { memberId: string; name: string; token: string | null }[],
  logoutAll: vi.fn(),
}));
vi.mock("../auth/AuthContext", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../auth/AuthContext")>()),
  useAuth: () => ({
    otherAccounts: auth.otherAccounts,
    logoutAll: auth.logoutAll,
    me: {
      member_id: "00000000-0000-4000-8000-000000000001",
      account_type: "person",
      email: "ada@example.org",
      permissions: [],
      preferences: { theme: "system" },
      profile: {
        first_name: "Ada",
        last_name: "Lovelace",
        profile_picture_url: auth.hasPhoto ? "/media/photo.bin" : null,
      },
    },
    setTheme: vi.fn(),
    hasPermission: (code: string) => !auth.denied.has(code),
    logout: vi.fn(),
    photoVersion: auth.photoVersion,
  }),
}));

// La photo du menu du compte passe par `apiLong.lireBlob` : on compte les requêtes.
const lireBlob = vi.hoisted(() => vi.fn());
vi.mock("../api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api/client")>()),
  apiLong: { lireBlob },
}));

// Le Layout lit la fiche du membre affiché pour surligner le bon lien : hors sujet ici, et
// cela éviterait de monter un QueryClient.
vi.mock("../hooks/useMembers", () => ({
  useMember: () => ({ data: undefined }),
}));

// L'invite de complétion de profil : fermée par défaut, un test l'ouvre en basculant `needed`.
const ME_ID = "00000000-0000-4000-8000-000000000001";
const profilePrompt = vi.hoisted(() => ({ needed: false, incomplete: new Set<string>() }));
vi.mock("../utils/profileCompletion", () => ({
  isProfilePromptDismissed: () => false,
  shouldPromptProfileCompletion: (me: { member_id: string } | null) =>
    profilePrompt.needed || profilePrompt.incomplete.has(me?.member_id ?? ""),
}));
const getAs = vi.hoisted(() => vi.fn());
vi.mock("../api/me", () => ({ meApi: { getAs } }));
// Réduite à ses deux issues : le Layout ne s'intéresse qu'au moment où elle se referme.
vi.mock("./ProfileCompletionDialog", () => ({
  ProfileCompletionDialog: ({
    account,
    onContinue,
  }: {
    account?: { me: { member_id: string } };
    onContinue: () => void;
  }) => (
    <div role="dialog" aria-label="Compléter mon profil">
      <p>profil de {account?.me.member_id ?? "l'actif"}</p>
      <button type="button" onClick={onContinue}>
        Enregistrer
      </button>
      <button type="button" onClick={onContinue}>
        Ignorer
      </button>
    </div>
  ),
}));

vi.mock("../auth/ssoResumeNavigation", () => ({ resumeSso: vi.fn() }));

function LoginProbe() {
  return <div>login{useLocation().search}</div>;
}

function SwitchProbe() {
  return <div>changement vers {useLocation().state.memberId}</div>;
}

function renderLayout(initialPath = "/members", { strict = false } = {}) {
  // Les liens passent par le routeur grâce au `LienProvider` de `Root` (App.tsx), repris ici.
  const tree = (
    <LienProvider lien={RouterLink}>
      <MemoryRouter initialEntries={[initialPath]}>
        <Routes>
          <Route element={<Layout />}>
            <Route path="/members" element={<div>Page membres</div>} />
            <Route path="/groups" element={<div>Page groupes</div>} />
            <Route path="/profile" element={<div>Page profil</div>} />
            <Route path="/settings" element={<div>Page paramètres</div>} />
            <Route path="/members/:id" element={<div>Page fiche</div>} />
            <Route path="/" element={<div>Page accueil</div>} />
          </Route>
          <Route path="/login" element={<LoginProbe />} />
          <Route path="/switch-account" element={<SwitchProbe />} />
        </Routes>
      </MemoryRouter>
    </LienProvider>
  );
  return render(strict ? <StrictMode>{tree}</StrictMode> : tree);
}

beforeEach(() => {
  auth.denied.clear();
  auth.photoVersion = 0;
  auth.hasPhoto = false;
  auth.otherAccounts = [];
  lireBlob.mockReset().mockResolvedValue(new Blob(["x"]));
  URL.createObjectURL = vi.fn(() => "blob:photo");
  URL.revokeObjectURL = vi.fn();
  profilePrompt.needed = false;
  profilePrompt.incomplete = new Set();
  auth.logoutAll.mockReset().mockResolvedValue(undefined);
  getAs.mockReset().mockResolvedValue({ member_id: "role", permissions: [] });
  vi.mocked(resumeSso).mockReset().mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
});

const RESUME = "http://localhost:8000/api/v1/auth/sso/authorize?app=eticdocs";
const PROFILE_WITH_RESUME = `/profile?resume=${encodeURIComponent(RESUME)}`;

/**
 * Ce que ces tests protègent : le retour vers le satellite quand l'API a tenu le SSO sur
 * `/profile?resume=…` le temps que le profil soit complété. Repartir trop tôt court-circuite
 * l'invite ; ne pas repartir laisse le satellite sans code.
 */
describe("Layout — reprise SSO après l'invite de profil", () => {
  it("attend que l'invite soit répondue avant de repartir vers l'API", async () => {
    profilePrompt.needed = true;
    renderLayout(PROFILE_WITH_RESUME);

    expect(screen.getByRole("dialog", { name: "Compléter mon profil" })).toBeInTheDocument();
    expect(resumeSso).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Ignorer" }));
    await waitFor(() => expect(resumeSso).toHaveBeenCalledWith(RESUME));
  });

  it("repart aussi après « Enregistrer »", async () => {
    profilePrompt.needed = true;
    renderLayout(PROFILE_WITH_RESUME);
    fireEvent.click(screen.getByRole("button", { name: "Enregistrer" }));
    await waitFor(() => expect(resumeSso).toHaveBeenCalledWith(RESUME));
  });

  it("repart tout de suite quand il n'y a rien à compléter", async () => {
    renderLayout(PROFILE_WITH_RESUME);
    await waitFor(() => expect(resumeSso).toHaveBeenCalledWith(RESUME));
  });

  it("ne repart qu'une fois malgré la double exécution des effets (StrictMode)", async () => {
    renderLayout(PROFILE_WITH_RESUME, { strict: true });
    await waitFor(() => expect(resumeSso).toHaveBeenCalledTimes(1));
    await act(async () => {});
    expect(resumeSso).toHaveBeenCalledTimes(1);
  });

  it("repart de nouveau quand la page est restaurée depuis le bfcache", async () => {
    renderLayout(PROFILE_WITH_RESUME);
    await waitFor(() => expect(resumeSso).toHaveBeenCalledTimes(1));

    const pageshow = new Event("pageshow");
    Object.defineProperty(pageshow, "persisted", { value: true });
    act(() => {
      window.dispatchEvent(pageshow);
    });
    await waitFor(() => expect(resumeSso).toHaveBeenCalledTimes(2));
    expect(resumeSso).toHaveBeenLastCalledWith(RESUME);
  });

  it("ne repart pas sans resume", () => {
    renderLayout("/profile");
    expect(resumeSso).not.toHaveBeenCalled();
  });

  it("ne repart pas sur un resume qui n'est pas l'endpoint d'autorisation", () => {
    renderLayout("/profile?resume=https%3A%2F%2Fevil.example.com%2F");
    expect(resumeSso).not.toHaveBeenCalled();
  });

  it("affiche l'échec réseau de la reprise, la page restant en place", async () => {
    vi.mocked(resumeSso).mockRejectedValue(new Error("Impossible de contacter l'API."));
    renderLayout(PROFILE_WITH_RESUME);
    expect(await screen.findByRole("alert")).toHaveTextContent("Impossible de contacter l'API.");
    expect(screen.getByText("Page profil")).toBeInTheDocument();
  });
});

/**
 * La coquille elle-même (repli, tiroir, confirmation de déconnexion, thème) est testée dans
 * @etic-insa/ui. Ici : ce que Members lui fournit — rubriques filtrées par les droits, lien
 * actif, menu du compte, routeur.
 */
describe("Layout — coquille", () => {
  it("montre les rubriques, le lien actif et la page, sans barre du haut sur ordinateur", () => {
    renderLayout("/groups");

    const nav = screen.getByRole("navigation", { name: "Navigation principale" });
    expect(nav).toHaveTextContent("Accès & droits");
    expect(screen.getByRole("link", { name: "Groupes" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("link", { name: "Comptes membres" })).not.toHaveAttribute("aria-current");
    expect(screen.getByText("Page groupes")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Ouvrir le menu" })).not.toBeInTheDocument();
  });

  it("navigue par le routeur", async () => {
    const user = userEvent.setup();
    renderLayout();

    await user.click(screen.getByRole("link", { name: "Groupes" }));
    expect(screen.getByText("Page groupes")).toBeInTheDocument();
  });

  it("ouvre « Mon profil » et « Paramètres » depuis le menu du compte", async () => {
    const user = userEvent.setup();
    renderLayout();

    await user.click(screen.getByRole("button", { name: "Ada Lovelace, menu du compte" }));
    expect(await screen.findByRole("menuitem", { name: "Paramètres" })).toHaveAttribute(
      "href",
      "/settings",
    );
    await user.click(screen.getByRole("menuitem", { name: "Mon profil" }));
    expect(await screen.findByText("Page fiche")).toBeInTheDocument();
  });

  it("n'offre « Paramètres » que par le menu du compte, qui le marque comme actif", () => {
    renderLayout("/settings");
    expect(screen.getByText("Page paramètres")).toBeInTheDocument();
    const nav = screen.getByRole("navigation", { name: "Navigation principale" });
    expect(within(nav).queryByRole("link", { name: "Paramètres" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Ada Lovelace, menu du compte" })).toHaveAttribute(
      "data-active",
    );
  });

  it("sans droits d'administration, « Mon profil » mène à /profile et « Paramètres » disparaît", async () => {
    auth.denied = new Set([
      "eticmembers.members.read",
      "eticmembers.settings.manage",
      "eticmembers.org.read",
      "eticmembers.access.manage",
      "eticmembers.system.manage",
    ]);
    const user = userEvent.setup();
    renderLayout("/profile");

    // Aucune rubrique permise : la navigation est vide.
    expect(screen.queryByRole("link", { name: "Comptes membres" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Ada Lovelace, menu du compte" }));
    expect(await screen.findByRole("menuitem", { name: "Mon profil" })).toHaveAttribute(
      "href",
      "/profile",
    );
    expect(screen.queryByRole("menuitem", { name: "Paramètres" })).not.toBeInTheDocument();
  });

  it("sur mobile, ouvre la navigation en tiroir", async () => {
    setMobileViewport(true);
    const user = userEvent.setup();
    renderLayout();

    expect(screen.queryByRole("navigation")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Ouvrir le menu" }));
    await user.click(await screen.findByRole("link", { name: "Groupes" }));

    expect(screen.getByText("Page groupes")).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("navigation")).not.toBeInTheDocument());
  });
});

describe("Layout — plusieurs comptes", () => {
  const ROLE = {
    memberId: "role",
    name: "Responsable SI",
    email: "si@example.org",
    initials: "S",
    token: "tok-role" as string | null,
  };

  async function openAccountMenu() {
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Ada Lovelace, menu du compte" }));
    return user;
  }

  /** La liste des comptes est un sous-menu, ouvert au clavier. */
  async function openAccountList() {
    const user = await openAccountMenu();
    (await screen.findByRole("menuitem", { name: "Changer de compte" })).focus();
    await user.keyboard("{ArrowRight}");
    return user;
  }

  it("propose d'ajouter un compte, sans rien à changer quand il n'y en a qu'un", async () => {
    renderLayout();
    const user = await openAccountMenu();
    const add = await screen.findByRole("menuitem", { name: "Ajouter un compte" });
    expect(screen.queryByRole("menuitem", { name: "Changer de compte" })).not.toBeInTheDocument();
    await user.click(add);
    expect(screen.getByText("login?add_account=1")).toBeInTheDocument();
  });

  it("envoie vers le changement de compte, par une navigation", async () => {
    auth.otherAccounts = [ROLE];
    renderLayout("/groups");
    await openAccountList();
    fireEvent.click(await screen.findByRole("menuitem", { name: "Passer à Responsable SI, si@example.org" }));
    expect(await screen.findByText("changement vers role")).toBeInTheDocument();
  });

  it("range l'ajout d'un compte sous la liste quand il y en a plusieurs", async () => {
    auth.otherAccounts = [ROLE];
    renderLayout("/groups");
    await openAccountMenu();
    await screen.findByRole("menuitem", { name: "Changer de compte" });
    expect(screen.queryByRole("menuitem", { name: "Ajouter un compte" })).not.toBeInTheDocument();
    cleanup();
    renderLayout("/groups");
    await openAccountList();
    fireEvent.click(await screen.findByRole("menuitem", { name: "Ajouter un compte" }));
    expect(await screen.findByText("login?add_account=1")).toBeInTheDocument();
  });

  it("garde un compte déconnecté dans le menu : le choisir passe par la même page", async () => {
    auth.otherAccounts = [{ ...ROLE, token: null }];
    renderLayout("/groups");
    await openAccountList();
    const entry = await screen.findByRole("menuitem", {
      name: "Se reconnecter à Responsable SI, si@example.org",
    });
    // Rien d'autre à déconnecter que le compte actif.
    expect(screen.queryByText("Déconnecter tous les comptes")).not.toBeInTheDocument();
    fireEvent.click(entry);
    expect(await screen.findByText("changement vers role")).toBeInTheDocument();
  });

  it("déconnecte tous les comptes depuis la liste des comptes, après confirmation", async () => {
    auth.otherAccounts = [ROLE];
    renderLayout("/groups");
    const user = await openAccountList();
    const all = await screen.findByRole("menuitem", { name: "Déconnecter tous les comptes" });
    // Sous « Ajouter un compte », dans le sous-menu « Changer de compte ».
    const add = screen.getByRole("menuitem", { name: "Ajouter un compte" });
    expect(add.compareDocumentPosition(all) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    all.focus();
    await user.keyboard("{Enter}");
    expect(auth.logoutAll).not.toHaveBeenCalled();
    await user.click(await screen.findByRole("button", { name: "Déconnecter tous les comptes" }));
    await waitFor(() => expect(auth.logoutAll).toHaveBeenCalledTimes(1));
  });
});

/** L'application s'ouvre avec un autre compte que celui d'ETIC Members : c'est son profil à lui
 *  qui compte, dans un sens comme dans l'autre. */
describe("Layout — profil du compte choisi pour l'application", () => {
  const FOR_ROLE = `${RESUME}&account=role`;
  const PATH = `/profile?resume=${encodeURIComponent(FOR_ROLE)}`;
  const ROLE = { memberId: "role", name: "Responsable SI", token: "tok-role" as string | null };

  it("ne demande rien pour le compte actif quand c'est l'autre qui s'ouvre", async () => {
    profilePrompt.incomplete = new Set([ME_ID]);
    auth.otherAccounts = [ROLE];
    renderLayout(PATH);
    await waitFor(() => expect(resumeSso).toHaveBeenCalledWith(FOR_ROLE));
    expect(getAs).toHaveBeenCalledWith("tok-role");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("demande le profil de l'autre, puis repart", async () => {
    profilePrompt.incomplete = new Set(["role"]);
    auth.otherAccounts = [ROLE];
    renderLayout(PATH);
    expect(await screen.findByText("profil de role")).toBeInTheDocument();
    expect(resumeSso).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Enregistrer" }));
    await waitFor(() => expect(resumeSso).toHaveBeenCalledWith(FOR_ROLE));
  });

  it.each([
    ["déconnecté ici", () => void (auth.otherAccounts = [{ ...ROLE, token: null }])],
    ["inconnu ici", () => void (auth.otherAccounts = [])],
    [
      "illisible",
      () => {
        auth.otherAccounts = [ROLE];
        getAs.mockRejectedValue(new Error("Panne."));
      },
    ],
  ])("ne fait pas attendre l'application pour un compte %s", async (_cas, prepare) => {
    profilePrompt.incomplete = new Set([ME_ID, "role"]);
    prepare();
    renderLayout(PATH);
    await waitFor(() => expect(resumeSso).toHaveBeenCalledWith(FOR_ROLE));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("demande comme d'habitude quand le compte choisi est l'actif", async () => {
    profilePrompt.incomplete = new Set([ME_ID]);
    renderLayout(`/profile?resume=${encodeURIComponent(`${RESUME}&account=${ME_ID}`)}`);
    expect(screen.getByText("profil de l'actif")).toBeInTheDocument();
    expect(resumeSso).not.toHaveBeenCalled();
  });
});

describe("Layout — photo du menu du compte", () => {
  it("refait la requête de la photo quand sa version change (envoi, remplacement, suppression)", async () => {
    auth.hasPhoto = true;
    const view = renderLayout();
    await waitFor(() => expect(lireBlob).toHaveBeenCalledTimes(1));
    expect(lireBlob.mock.calls[0][0]).toBe("/members/00000000-0000-4000-8000-000000000001/photo");

    // L'URL de la photo reste identique : seule la version partagée a bougé.
    auth.photoVersion = 1;
    view.rerender(
      <LienProvider lien={RouterLink}>
        <MemoryRouter initialEntries={["/members"]}>
          <Routes>
            <Route element={<Layout />}>
              <Route path="/members" element={<div>Page membres</div>} />
            </Route>
          </Routes>
        </MemoryRouter>
      </LienProvider>,
    );
    await waitFor(() => expect(lireBlob).toHaveBeenCalledTimes(2));
  });
});
