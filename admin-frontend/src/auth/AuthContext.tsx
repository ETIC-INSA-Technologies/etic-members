import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { createPath, useLocation, useNavigate } from "react-router-dom";
import { meApi } from "../api/me";
import { EVENEMENT_NON_AUTHENTIFIE } from "@etic-insa/auth";
import {
  Button,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  PorteeStockageLocal,
  useThemeApplique,
} from "@etic-insa/ui";
import {
  broadcastLogout,
  clearToken,
  getToken,
  requestSessionFromPeers,
  setToken,
  subscribeSession,
} from "./tokenStorage";
import { clearProfilePromptDismissal } from "../utils/profileCompletion";
import { loginSearchForNext } from "../utils/ssoResume";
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
  /** Compteur de version de la photo du compte connecté. L'URL `/members/{id}/photo` ne change
   *  pas quand on remplace ou supprime la photo : les `Avatar` qui l'affichent le prennent comme
   *  `refreshKey` pour refaire la requête. */
  photoVersion: number;
  /** À appeler après un envoi ou une suppression de la photo **du compte connecté**. */
  bumpPhotoVersion: () => void;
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
  const [photoVersion, setPhotoVersion] = useState(0);
  const bumpPhotoVersion = useCallback(() => setPhotoVersion((v) => v + 1), []);
  // Trois états, pas deux drapeaux : fermer la fenêtre ne rend pas la session valide (« dismissed »
  // compte encore comme expirée pour la page de login et le rattrapage au focus), et le prochain
  // 401 la rouvre.
  const [expiry, setExpiry] = useState<"none" | "open" | "dismissed">("none");
  const sessionExpired = expiry !== "none";

  // Le thème suit le compte (`useThemeApplique` d'@etic-insa/ui) : peint et mémorisé dans ce
  // navigateur dès que /me est chargé, puis à chaque changement. Rien ne se passe à la
  // déconnexion (`me` nul : thème `undefined`) — l'écran de login garde le dernier thème de ce
  // navigateur. `?.` sur `preferences` : un backend pas encore migré (déploiement décalé) ne doit
  // pas faire tomber toute l'application pour une question de couleurs.
  // Un changement de thème dans un autre onglet (même compte : la session est partagée) est
  // peint par le hook, puis le rappel aligne `me` sans rappeler le serveur.
  useThemeApplique(me?.preferences?.theme, (next) => {
    setMe((prev) => (prev ? withTheme(prev, next) : prev));
  });

  /** Charge /me. Rejette si la session n'est pas (ou plus) valide, en purgeant le jeton : les
   * appelants (démarrage, callback de login) affichent l'erreur ou repartent au login. */
  const loadMe = useCallback(async () => {
    try {
      setMe(await meApi.get());
      // Un /me qui répond prouve la session : plus d'expiration en cours (c'est ce qui laisse la
      // page de login repartir vers `next` après une reconnexion).
      setExpiry("none");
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
      setExpiry("none");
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
        setExpiry("none");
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
    const handleUnauthorized = () => setExpiry(me ? "open" : "none");
    window.addEventListener(EVENEMENT_NON_AUTHENTIFIE, handleUnauthorized);
    return () => window.removeEventListener(EVENEMENT_NON_AUTHENTIFIE, handleUnauthorized);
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
    setExpiry("none");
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
      photoVersion,
      bumpPhotoVersion,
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
      photoVersion,
      bumpPhotoVersion,
      setTheme,
    ],
  );

  return (
    <AuthContext.Provider value={value}>
      {/* Réglages gardés dans le navigateur (colonnes, filtres) : un jeu par membre, pas un par
          navigateur — deux personnes qui se succèdent sur un poste partagé ne se les passent pas. */}
      <PorteeStockageLocal portee={me?.member_id}>{children}</PorteeStockageLocal>
      {expiry === "open" && me ? (
        <SessionExpiredDialog onDismiss={() => setExpiry("dismissed")} />
      ) : null}
    </AuthContext.Provider>
  );
}

/**
 * Session expirée, par-dessus la page — qui reste montée, avec ce qu'elle contient.
 *
 * Action principale : se reconnecter **dans cet onglet**, via `/login?next=<cette page>` — même
 * aller-retour que la reprise SSO (`next` traverse la redirection Google en sessionStorage, cf.
 * googleAuth), puis retour sur la page. C'est une navigation du routeur, donc un formulaire modifié
 * la retient (`useBlocker`) : la fenêtre se ferme d'abord, l'utilisateur a répondu ici et c'est à la
 * confirmation du formulaire de parler (refuser de quitter laisse la page intacte, et le prochain
 * enregistrement rouvre cette fenêtre). `replace` : l'entrée de la page cède la place au login, que
 * `continueAfterLogin` remplace à son tour par la page — pas de doublon dans l'historique.
 *
 * Secours : se reconnecter dans un autre onglet, pour garder une saisie non enregistrée. La
 * session étant partagée entre les onglets (cf. tokenStorage), celui-ci reprend alors tout seul.
 *
 * Sur /login, la fenêtre se masque : une requête tombée en 401 après le départ de la page la
 * rouvrirait par-dessus le formulaire de connexion.
 */
function SessionExpiredDialog({ onDismiss }: { onDismiss: () => void }) {
  const location = useLocation();
  const navigate = useNavigate();
  if (location.pathname === "/login") return null;

  const search = loginSearchForNext(createPath(location));
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onDismiss();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Session expirée</DialogTitle>
        </DialogHeader>
        <div className="flex flex-col gap-3 text-sm">
          <p>
            Plus rien ne peut être enregistré. Reconnectez-vous : vous reviendrez ensuite sur
            cette page.
          </p>
          <p>
            Une saisie en cours non enregistrée serait perdue — pour la garder, reconnectez-vous
            plutôt dans un nouvel onglet : cette page reprendra d'elle-même.
          </p>
        </div>
        <DialogFooter>
          {/* Pas de `next` ici : le nouvel onglet n'a pas à rouvrir la page, celle-ci reprend seule. */}
          <Button variant="outline" onClick={() => window.open("/login", "_blank", "noopener")}>
            Nouvel onglet
          </Button>
          <Button
            onClick={() => {
              onDismiss();
              navigate({ pathname: "/login", search }, { replace: true });
            }}
          >
            Se reconnecter
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used within an AuthProvider");
  return ctx;
}
