import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { meApi } from "../api/me";
import { AUTH_EVENT, ApiError } from "../api/client";
import { Button } from "../components/Button";
import { ErrorBanner } from "../components/ErrorBanner";
import { Modal } from "../components/Modal";
import {
  broadcastLogout,
  clearToken,
  getToken,
  requestSessionFromPeers,
  setToken,
  subscribeSession,
} from "./tokenStorage";
import { clearProfilePromptDismissal } from "../utils/profileCompletion";
import type { MeResponse } from "../types/api";

interface AuthContextValue {
  me: MeResponse | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  error: string | null;
  /** La session a expiré alors qu'une page était ouverte : elle reste montée, un dialogue de
   *  reconnexion s'affiche par-dessus (voir {@link SessionExpiredDialog}). */
  sessionExpired: boolean;
  /** Store the ETIC session token and load /me. `rememberMe` keeps the session across
   * browser restarts (localStorage) rather than only across page refreshes. */
  loginWithToken: (token: string, rememberMe?: boolean) => Promise<void>;
  logout: () => Promise<void>;
  /** True when `me.permissions` includes the given code (or the wildcard `*`). Server
   * remains authoritative. */
  hasPermission: (permission: string) => boolean;
  /** True when the connected member is a super administrateur (holds `*`). */
  isSuperadmin: boolean;
  refresh: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

/** Au démarrage, délai laissé aux autres onglets pour répondre au handshake de session avant de
 * conclure « non connecté ». Court : la réponse d'un pair est quasi instantanée, on veut seulement
 * éviter un flash de l'écran de login. */
const PEER_HANDSHAKE_TIMEOUT_MS = 300;

export function AuthProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const [me, setMe] = useState<MeResponse | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [sessionExpired, setSessionExpired] = useState(false);

  // Après une reconnexion, les requêtes react-query qui avaient échoué en 401 restent figées sur
  // leur erreur (« unauthenticated ») : rien ne les rejoue (`refetchOnWindowFocus` est off). On les
  // invalide pour que la page reparte seule avec des données fraîches, sans F5.
  const refetchAfterReconnect = useCallback(() => {
    queryClient.invalidateQueries();
  }, [queryClient]);

  const loadMe = useCallback(async () => {
    setError(null);
    try {
      const response = await meApi.get();
      setMe(response);
    } catch (err) {
      setMe(null);
      clearToken();
      if (err instanceof ApiError) {
        if (err.status === 403) {
          setError("Votre compte est désactivé.");
        } else if (err.status === 404) {
          setError("Ce compte Google n'est associé à aucun membre connu.");
        } else if (err.status !== 401) {
          setError(err.message);
        }
      }
      // Re-throw so callers (e.g. the login callback) can react instead of
      // silently believing the login succeeded and redirecting to a guarded page.
      throw err;
    } finally {
      setIsLoading(false);
    }
  }, []);

  // Session partagée entre onglets : un login (ou une réponse au handshake de démarrage) dans un
  // autre onglet nous parvient ici — on adopte alors la session et on (re)charge /me, ce qui referme
  // au passage la fenêtre « Session expirée » si elle était ouverte (reprise automatique). Une
  // déconnexion explicite dans un autre onglet nous déconnecte de même. Déclaré **avant** l'effet de
  // démarrage pour que le handler soit branché avant que le handshake ne réclame la session.
  useEffect(() => {
    return subscribeSession({
      onToken: () => {
        setSessionExpired(false);
        loadMe()
          .then(refetchAfterReconnect)
          .catch(() => {});
      },
      onLogout: () => {
        clearToken();
        clearProfilePromptDismissal();
        setMe(null);
        setError(null);
        setSessionExpired(false);
      },
    });
  }, [loadMe, refetchAfterReconnect]);

  useEffect(() => {
    if (getToken()) {
      // On mount we only probe an existing token; swallow the rejection here.
      loadMe().catch(() => {});
      return;
    }
    // Aucun jeton dans cet onglet : un autre onglet du navigateur en tient peut-être un (session
    // partagée, cf. tokenStorage). On le réclame ; si un pair répond, l'effet `subscribeSession`
    // ci-dessus adopte le jeton et charge /me. On laisse un court instant pour cette réponse avant de
    // conclure « non connecté », afin d'éviter un flash de l'écran de login quand la session existe
    // ailleurs.
    requestSessionFromPeers();
    const timer = setTimeout(() => {
      if (!getToken()) setIsLoading(false);
    }, PEER_HANDSHAKE_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [loadMe]);

  useEffect(() => {
    const handleUnauthorized = () => {
      if (me) {
        // Une session déjà ouverte qui expire : on **ne démonte pas** la page. Remettre `me` à
        // null enverrait ProtectedRoute rediriger vers /login, ce qui démonterait l'import ou la
        // passation en cours — avec ses lignes, qui ne sont nulle part ailleurs. Et le 401 est
        // précisément ce qui vient de faire échouer l'écriture du brouillon : l'éjection
        // emporterait justement le travail que cette écriture aurait sauvé.
        setSessionExpired(true);
      } else {
        setMe(null);
        setError("Session expirée. Merci de vous reconnecter.");
      }
    };
    window.addEventListener(AUTH_EVENT, handleUnauthorized);
    return () => window.removeEventListener(AUTH_EVENT, handleUnauthorized);
  }, [me]);

  const loginWithToken = useCallback(
    async (token: string, rememberMe = false) => {
      setToken(token, { persist: rememberMe });
      setIsLoading(true);
      await loadMe();
    },
    [loadMe],
  );

  const logout = useCallback(async ({ broadcast = true }: { broadcast?: boolean } = {}) => {
    // Le logout était purement client : oublier le jeton dans ce navigateur ne l'invalidait pas,
    // et un jeton volé restait acceptable jusqu'à trente jours. Le serveur, lui, incrémente un
    // `token_version` qui coupe immédiatement toutes les sessions du membre.
    try {
      await meApi.logout();
    } catch {
      // Jeton déjà expiré ou API injoignable : on purge quand même le stockage local, se
      // déconnecter ne doit jamais échouer.
    }
    clearToken();
    // Se déconnecter est une action navigateur-wide : on propage aux autres onglets (session
    // partagée). Seule exception, `broadcast: false` : la « reconnexion dans cet onglet » depuis la
    // fenêtre « Session expirée » n'est pas une déconnexion globale — les autres onglets, qui
    // peuvent avoir du travail non enregistré, ne doivent pas être éjectés vers /login.
    if (broadcast) broadcastLogout();
    // "Ignorer" on the profile-completion dialog only holds for the login session.
    clearProfilePromptDismissal();
    setMe(null);
    setError(null);
    setSessionExpired(false);
  }, []);

  /** Reprend la session sans quitter la page (le jeton a pu être renouvelé dans un autre onglet). */
  const resumeSession = useCallback(async () => {
    const response = await meApi.get();
    setMe(response);
    setSessionExpired(false);
    setError(null);
    refetchAfterReconnect();
  }, [refetchAfterReconnect]);

  // A super administrateur holds the wildcard "*", which grants every permission.
  const hasPermission = useCallback(
    (permission: string) =>
      me?.permissions.includes(permission) || me?.permissions.includes("*") || false,
    [me],
  );

  const isSuperadmin = me?.is_superadmin ?? me?.permissions.includes("*") ?? false;

  const value = useMemo<AuthContextValue>(
    () => ({
      me,
      isAuthenticated: !!me,
      isLoading,
      error,
      sessionExpired,
      loginWithToken,
      logout,
      hasPermission,
      isSuperadmin,
      refresh: loadMe,
    }),
    [me, isLoading, error, sessionExpired, loginWithToken, logout, hasPermission, isSuperadmin, loadMe],
  );

  return (
    <AuthContext.Provider value={value}>
      {children}
      {sessionExpired && me ? (
        <SessionExpiredDialog
          onResume={resumeSession}
          onReloginHere={() => logout({ broadcast: false })}
        />
      ) : null}
    </AuthContext.Provider>
  );
}

/**
 * Session expirée, par-dessus la page — qui reste montée, avec ce qu'elle contient.
 *
 * Se reconnecter passe par une redirection Google : elle emporte la page et tout ce qui n'a pas
 * été enregistré. On ne l'impose donc pas. On propose de se reconnecter dans un **autre onglet** ;
 * la session étant partagée entre les onglets (cf. tokenStorage), le jeton du nouvel onglet est
 * aussitôt diffusé à celui-ci, qui **reprend tout seul** — l'autosauvegarde du brouillon repart et
 * le travail est écrit. Le bouton « Reprendre ici » ne sert plus qu'à forcer la reprise si la
 * diffusion inter-onglets n'a pas eu lieu (canal indisponible, très vieux navigateur).
 *
 * D'où la hiérarchie : « nouvel onglet » est l'action requise, donc en `primary` ; « Reprendre
 * ici » est un secours, en `default`. Recharger *cet* onglet est possible mais perd le travail non
 * enregistré : échappatoire, pas un choix à poids égal — `link-button` discret dans le texte
 * plutôt qu'un bouton (et surtout pas en rouge, qui découragerait la seule action réellement utile).
 */
function SessionExpiredDialog({
  onResume,
  onReloginHere,
}: {
  onResume: () => Promise<void>;
  /** Reconnexion dans *cet* onglet : déconnecte localement (sans propager aux autres onglets) puis
   * redirige vers /login. */
  onReloginHere: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<unknown>(null);

  async function resume() {
    setBusy(true);
    setFailed(null);
    try {
      await onResume();
    } catch (err) {
      setFailed(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      title="Session expirée"
      onClose={() => undefined}
      footer={
        <>
          <Button disabled={busy} onClick={resume}>
            {busy ? "Vérification…" : "Reprendre ici"}
          </Button>
          <Button
            variant="primary"
            disabled={busy}
            onClick={() => window.open("/login", "_blank", "noopener")}
          >
            Se reconnecter dans un nouvel onglet
          </Button>
        </>
      }
    >
      <p>
        Votre session a expiré. Cette page est restée intacte : rien de ce que vous aviez à l'écran
        n'a été perdu, mais plus rien ne peut être enregistré tant que vous n'êtes pas reconnecté.
      </p>
      <p>
        <strong>Se reconnecter dans un nouvel onglet</strong> : dès que c'est fait, cette page
        reprend automatiquement d'où elle en était, sans rien perdre. (Si elle ne repart pas seule,
        le bouton <strong>Reprendre ici</strong> force la reprise.)
      </p>
      <p className="text-muted">
        Vous pouvez aussi{" "}
        <button
          type="button"
          className="link-button"
          disabled={busy}
          onClick={async () => {
            await onReloginHere();
            window.location.assign("/login");
          }}
        >
          vous reconnecter dans cet onglet
        </button>
        , mais l'application sera rechargée et ce qui n'a pas été enregistré sera perdu.
      </p>
      {failed ? <ErrorBanner error={failed} /> : null}
    </Modal>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used within an AuthProvider");
  return ctx;
}
