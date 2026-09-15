import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { meApi } from "../api/me";
import { AUTH_EVENT } from "../api/client";
import { Button } from "../components/Button";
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
import { applyAndRememberTheme, applyTheme, isThemePreference, THEME_STORAGE_KEY } from "../utils/theme";
import type { MeResponse, ThemePreference } from "../types/api";

interface AuthContextValue {
  me: MeResponse | null;
  isAuthenticated: boolean;
  isLoading: boolean;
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
  /** Change le thème du compte : peint aussitôt, puis enregistré sur le compte. Si
   *  l'enregistrement échoue, le thème précédent est rétabli et la promesse rejette. */
  setTheme: (theme: ThemePreference) => Promise<void>;
}

function withTheme(me: MeResponse, theme: ThemePreference): MeResponse {
  return me.preferences?.theme === theme ? me : { ...me, preferences: { ...me.preferences, theme } };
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
  const [sessionExpired, setSessionExpired] = useState(false);

  // Le thème suit le compte : appliqué dès que /me est chargé, puis à chaque changement. Rien ne
  // se passe à la déconnexion — l'écran de login garde le dernier thème de ce navigateur.
  // `?.` sur `preferences` : un backend pas encore migré (déploiement décalé) ne doit pas faire
  // tomber toute l'application pour une question de couleurs.
  const theme = me?.preferences?.theme;
  useEffect(() => {
    if (theme) applyAndRememberTheme(theme);
  }, [theme]);

  // Un changement de thème dans un autre onglet (même compte : la session est partagée) arrive
  // par l'événement `storage` de la copie locale ; on s'y aligne sans rappeler le serveur.
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key !== THEME_STORAGE_KEY || !isThemePreference(event.newValue)) return;
      const next = event.newValue;
      applyTheme(next);
      setMe((prev) => (prev ? withTheme(prev, next) : prev));
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  /** Charge /me. Rejette si la session n'est pas (ou plus) valide, en purgeant le jeton : les
   * appelants (démarrage, callback de login) affichent l'erreur ou repartent au login. */
  const loadMe = useCallback(async () => {
    try {
      setMe(await meApi.get());
    } catch (err) {
      setMe(null);
      clearToken();
      throw err;
    } finally {
      setIsLoading(false);
    }
  }, []);

  /**
   * Reprend la session **sans démonter la page** : un autre onglet vient de se connecter, ou
   * l'utilisateur revient sur cet onglet après s'être reconnecté ailleurs. En cas d'échec on ne
   * touche pas à `me` — la page et son travail non enregistré restent en place, la fenêtre
   * « Session expirée » aussi.
   *
   * Les requêtes react-query tombées en 401 restent figées sur leur erreur (rien ne les rejoue,
   * `refetchOnWindowFocus` est off) : on les invalide pour que la page reparte seule, sans F5.
   */
  const resume = useCallback(async () => {
    try {
      setMe(await meApi.get());
      setSessionExpired(false);
      queryClient.invalidateQueries();
    } catch {
      /* toujours pas de session valide : on laisse la page en l'état */
    } finally {
      // La reprise sert aussi de *démarrage* quand le jeton vient du handshake d'un autre onglet :
      // l'effet de montage ci-dessous ne lève alors pas `isLoading` (il ne le fait qu'en l'absence
      // de jeton), et personne d'autre ne le ferait. Une page qui attend la fin du chargement
      // (ProtectedRoute, /login avec un `resume` SSO) resterait figée sur « Vérification… »
      // indéfiniment. On conclut donc ici, quel que soit le sort de /me.
      setIsLoading(false);
    }
  }, [queryClient]);

  // Session partagée entre onglets : un login (ou une réponse au handshake de démarrage) dans un
  // autre onglet nous parvient ici et la session reprend toute seule. Une déconnexion explicite
  // dans un autre onglet nous déconnecte de même. Déclaré **avant** l'effet de démarrage pour que
  // le handler soit branché avant que le handshake ne réclame la session.
  useEffect(() => {
    return subscribeSession({
      onToken: () => {
        void resume();
      },
      onLogout: () => {
        clearToken();
        clearProfilePromptDismissal();
        setMe(null);
        setSessionExpired(false);
      },
    });
  }, [resume]);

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
    // Une session déjà ouverte qui expire : on **ne démonte pas** la page. Remettre `me` à null
    // enverrait ProtectedRoute rediriger vers /login, ce qui emporterait l'import ou la passation
    // en cours — avec ses lignes, qui ne sont nulle part ailleurs. On lève juste le drapeau, la
    // fenêtre de reconnexion s'affiche par-dessus.
    const handleUnauthorized = () => setSessionExpired(!!me);
    window.addEventListener(AUTH_EVENT, handleUnauthorized);
    return () => window.removeEventListener(AUTH_EVENT, handleUnauthorized);
  }, [me]);

  // Filet de rattrapage quand la diffusion inter-onglets n'a pas lieu (canal indisponible) : au
  // retour sur cet onglet, si un jeton est de nouveau lisible, on reprend.
  useEffect(() => {
    if (!sessionExpired) return;
    const onFocus = () => {
      if (getToken()) void resume();
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [sessionExpired, resume]);

  const loginWithToken = useCallback(
    async (token: string, rememberMe = false) => {
      setToken(token, { persist: rememberMe });
      setIsLoading(true);
      await loadMe();
    },
    [loadMe],
  );

  const logout = useCallback(async () => {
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
    // Se déconnecter est une action navigateur-wide : on propage aux autres onglets.
    broadcastLogout();
    // "Ignorer" on the profile-completion dialog only holds for the login session.
    clearProfilePromptDismissal();
    setMe(null);
    setSessionExpired(false);
  }, []);

  // Seule la dernière demande a le droit de conclure : deux clics rapprochés dont les réponses
  // se croiseraient laisseraient sinon le thème du premier.
  const themeRequest = useRef(0);
  const setTheme = useCallback(
    async (next: ThemePreference) => {
      const request = ++themeRequest.current;
      const previous = me?.preferences?.theme;
      setMe((prev) => (prev ? withTheme(prev, next) : prev));
      try {
        const updated = await meApi.updatePreferences({ theme: next });
        if (request === themeRequest.current) setMe(updated);
      } catch (err) {
        if (request === themeRequest.current && previous) {
          setMe((prev) => (prev ? withTheme(prev, previous) : prev));
        }
        throw err;
      }
    },
    [me],
  );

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
      sessionExpired,
      loginWithToken,
      logout,
      hasPermission,
      isSuperadmin,
      refresh: loadMe,
      setTheme,
    }),
    [
      me,
      isLoading,
      sessionExpired,
      loginWithToken,
      logout,
      hasPermission,
      isSuperadmin,
      loadMe,
      setTheme,
    ],
  );

  return (
    <AuthContext.Provider value={value}>
      {children}
      {sessionExpired && me ? (
        <SessionExpiredDialog onDismiss={() => setSessionExpired(false)} />
      ) : null}
    </AuthContext.Provider>
  );
}

/**
 * Session expirée, par-dessus la page — qui reste montée, avec ce qu'elle contient.
 *
 * Une seule action : se reconnecter dans un **autre onglet**. Se reconnecter ici passerait par une
 * redirection Google, qui emporterait la page et tout ce qui n'a pas été enregistré. La session
 * étant partagée entre les onglets (cf. tokenStorage), le jeton du nouvel onglet est aussitôt
 * diffusé à celui-ci, qui reprend tout seul.
 *
 * Fermer la fenêtre laisse consulter la page ; le prochain enregistrement échoue en 401 et la
 * rouvre.
 */
function SessionExpiredDialog({ onDismiss }: { onDismiss: () => void }) {
  return (
    <Modal
      title="Session expirée"
      onClose={onDismiss}
      footer={
        <Button variant="primary" onClick={() => window.open("/login", "_blank", "noopener")}>
          Se reconnecter dans un nouvel onglet
        </Button>
      }
    >
      <p>
        Plus rien ne peut être enregistré. Reconnectez-vous dans un nouvel onglet : cette page reste
        intacte et reprend d'elle-même, sans rien perdre.
      </p>
    </Modal>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used within an AuthProvider");
  return ctx;
}
