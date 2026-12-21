import {
  createContext,
  Fragment,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { createPath, useLocation, useNavigate } from "react-router-dom";
import { meApi } from "../api/me";
import { ErreurApi, EVENEMENT_NON_AUTHENTIFIE } from "@etic-insa/auth";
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
  getParkedAccounts,
  getToken,
  isPersisted,
  requestAccountsFromPeers,
  requestSessionFromPeers,
  setParkedAccounts,
  setToken,
  subscribeSession,
} from "./tokenStorage";
import type { ParkedAccount } from "./tokenStorage";
import { ssoApi } from "../api/sso";
import { meIdentity } from "../utils/memberName";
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
   * browser restarts (localStorage) rather than only across page refreshes.
   *
   * Un autre compte déjà connecté le reste, en attente ({@link otherAccounts}) — et garde la main
   * si `background` est demandé : le nouveau compte ne sert alors qu'à l'application qui a demandé
   * la connexion. Rend le compte connecté. */
  loginWithToken: (
    token: string,
    rememberMe?: boolean,
    options?: { background?: boolean },
  ) => Promise<MeResponse>;
  /** Déconnecte le compte actif ; les autres comptes connectés le restent. Il reste dans la liste
   *  des comptes, déconnecté. */
  logout: () => Promise<void>;
  /** Déconnecte tous les comptes de ce navigateur, y compris ceux que seul un cookie SSO connaît. */
  logoutAll: () => Promise<void>;
  /** Les autres comptes connus de ce navigateur, sans jeton pour ceux qui sont déconnectés. Le
   *  compte affiché n'y figure que si sa session a expiré. */
  otherAccounts: ParkedAccount[];
  /** Fait d'un des {@link otherAccounts} le compte actif, dans tous les onglets. Rejette avec
   *  {@link AccountSessionExpiredError} s'il est déconnecté, ou s'il se révèle l'être. */
  switchAccount: (memberId: string) => Promise<void>;
  /** Pose le cookie SSO d'un compte connecté, actif ou non, avant d'envoyer une application chez
   *  lui. Sans effet pour un compte que seul le cookie connaît. Rejette comme `switchAccount`. */
  establishSsoFor: (memberId: string) => Promise<void>;
  /** Retire un compte déconnecté de la liste. */
  forgetAccount: (memberId: string) => void;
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

/** Le compte est déconnecté : session expirée, ou fermée ici ou ailleurs. `account` dit lequel
 *  reconnecter ; `null` s'il a été retiré de la liste entre-temps. */
export class AccountSessionExpiredError extends Error {
  readonly account: ParkedAccount | null;

  constructor(account: ParkedAccount | null) {
    super("La session de ce compte a expiré. Reconnectez-le pour l'utiliser.");
    this.name = "AccountSessionExpiredError";
    this.account = account;
  }
}

/** La liste des comptes, `updates` compris : chacun à la place qu'il avait, sinon à la fin. */
function parkedWith(...updates: ParkedAccount[]): ParkedAccount[] {
  const accounts = [...getParkedAccounts()];
  for (const update of updates) {
    const index = accounts.findIndex((account) => account.memberId === update.memberId);
    if (index < 0) accounts.push(update);
    else accounts[index] = update;
  }
  return accounts;
}

/** La liste des comptes, ceux que `matches` désigne étant déconnectés. */
function parkedDisconnecting(matches: (account: ParkedAccount) => boolean): ParkedAccount[] {
  return getParkedAccounts().map((account) =>
    matches(account) ? { ...account, token: null } : account,
  );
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

  const [parked, setParked] = useState<ParkedAccount[]>(getParkedAccounts);
  // Remonte les pages quand un autre compte prend la main sous elles : ce qu'elles affichent, et
  // la saisie en cours, sont au compte précédent et ne doivent pas être enregistrés par le suivant.
  const [pagesKey, setPagesKey] = useState(0);
  // Le compte affiché et le jeton qui l'a chargé ; `null` hors session.
  const shown = useRef<{ me: MeResponse; token: string | null } | null>(null);
  // Seule la dernière lecture de /me conclut : la réponse d'un compte qu'on vient de quitter ne
  // doit pas écraser le suivant.
  const meRequest = useRef(0);

  const updateParked = useCallback((accounts: ParkedAccount[]) => {
    // Relire /me repasse ici à chaque fois : rien à écrire ni à diffuser si rien n'a changé.
    if (JSON.stringify(accounts) === JSON.stringify(getParkedAccounts())) return;
    setParkedAccounts(accounts);
    setParked(accounts);
  }, []);

  /** Appelle l'API au nom d'un compte en attente ; un 401 le marque déconnecté. */
  const asParkedAccount = useCallback(
    async <T,>(account: ParkedAccount, call: (token: string) => Promise<T>): Promise<T> => {
      if (!account.token) throw new AccountSessionExpiredError(account);
      try {
        return await call(account.token);
      } catch (err) {
        if (!(err instanceof ErreurApi) || !err.reconnexionRequise) throw err;
        // Par jeton : reconnecté entre-temps dans un autre onglet, il garde sa nouvelle session.
        updateParked(parkedDisconnecting((a) => a.token === account.token));
        throw new AccountSessionExpiredError(account);
      }
    },
    [updateParked],
  );

  /** `next` devient le compte affiché. S'il en remplace un autre, rien de ce qui a été chargé
   *  pour le précédent ne survit. Rend vrai dans ce cas. */
  const show = useCallback(
    (next: MeResponse): boolean => {
      const replaced = !!shown.current && shown.current.me.member_id !== next.member_id;
      shown.current = { me: next, token: getToken() };
      if (replaced) {
        queryClient.clear();
        clearProfilePromptDismissal();
      }
      setMe(next);
      // Le compte actif est dans la liste lui aussi : le jour où sa session meurt, il y est encore,
      // déconnecté. Un jeton qui s'y trouverait déjà est laissé : c'est peut-être celui qu'un autre
      // onglet vient d'y ranger en changeant de compte.
      const known = getParkedAccounts().find((a) => a.memberId === next.member_id);
      updateParked(
        parkedWith({ ...meIdentity(next), token: known?.token ?? null, persist: isPersisted() }),
      );
      // Un /me qui répond prouve la session : plus d'expiration en cours (c'est ce qui laisse la
      // page de login repartir vers `next` après une reconnexion).
      setExpiry("none");
      return replaced;
    },
    [queryClient, updateParked],
  );

  /** `next` devient le compte actif, dans tous les onglets ; `previous` (le compte actif jusque-là,
   *  s'il est valide) passe en attente. Rend vrai si le compte affiché a changé. */
  const activate = useCallback(
    (
      next: MeResponse,
      { token, persist }: { token: string; persist: boolean },
      previous: { me: MeResponse; token: string } | null,
    ): boolean => {
      const parkedPrevious =
        previous && previous.me.member_id !== next.member_id
          ? [{ ...meIdentity(previous.me), token: previous.token, persist: isPersisted() }]
          : [];
      updateParked(parkedWith(...parkedPrevious, { ...meIdentity(next), token: null, persist }));
      meRequest.current += 1;
      setToken(token, { persist });
      const replaced = show(next);
      setIsLoading(false);
      return replaced;
    },
    [show, updateParked],
  );

  /** Plus de compte actif dans cet onglet. */
  const forget = useCallback(() => {
    meRequest.current += 1;
    shown.current = null;
    clearToken();
    // "Ignorer" on the profile-completion dialog only holds for the login session.
    clearProfilePromptDismissal();
    queryClient.clear();
    setMe(null);
    setExpiry("none");
  }, [queryClient]);

  /** Charge /me. Rejette si la session n'est pas (ou plus) valide, en purgeant le jeton : les
   * appelants (démarrage, callback de login) affichent l'erreur ou repartent au login. */
  const loadMe = useCallback(async () => {
    const request = ++meRequest.current;
    try {
      const loaded = await meApi.get();
      if (request === meRequest.current) show(loaded);
      return loaded;
    } catch (err) {
      if (request === meRequest.current) {
        shown.current = null;
        setMe(null);
        clearToken();
      }
      throw err;
    } finally {
      if (request === meRequest.current) setIsLoading(false);
    }
  }, [show]);
  const refresh = useCallback(async () => {
    await loadMe();
  }, [loadMe]);

  /**
   * Reprend la session **sans démonter la page** : un autre onglet vient de se connecter, ou
   * l'utilisateur revient sur cet onglet après s'être reconnecté ailleurs. En cas d'échec on ne
   * touche pas à `me` — la page et son travail non enregistré restent en place, la fenêtre
   * « Session expirée » aussi.
   *
   * Les requêtes react-query tombées en 401 restent figées sur leur erreur (rien ne les rejoue,
   * `refetchOnWindowFocus` est off) : on les invalide pour que la page reparte seule, sans F5.
   *
   * Exception : le jeton est celui d'un **autre compte** (changement de compte dans un autre
   * onglet). La page est remontée au nom de ce compte, cf. `pagesKey`.
   */
  const resume = useCallback(async () => {
    const request = ++meRequest.current;
    try {
      const loaded = await meApi.get();
      if (request !== meRequest.current) return;
      if (show(loaded)) setPagesKey((key) => key + 1);
      else queryClient.invalidateQueries();
    } catch {
      /* toujours pas de session valide : on laisse la page en l'état */
      // Sauf si le jeton a changé sans qu'on sache à qui il est (réseau coupé) : la page d'un
      // compte enregistrerait au nom d'un autre. La fenêtre la recouvre ; le retour sur l'onglet
      // réessaie.
      if (request === meRequest.current && shown.current && getToken() !== shown.current.token) {
        setExpiry((prev) => (prev === "none" ? "open" : prev));
      }
    } finally {
      // La reprise sert aussi de *démarrage* quand le jeton vient du handshake d'un autre onglet :
      // l'effet de montage ci-dessous ne lève alors pas `isLoading` (il ne le fait qu'en l'absence
      // de jeton), et personne d'autre ne le ferait. Une page qui attend la fin du chargement
      // (ProtectedRoute, /login avec un `resume` SSO) resterait figée sur « Vérification… »
      // indéfiniment. On conclut donc ici, quel que soit le sort de /me.
      setIsLoading(false);
    }
  }, [queryClient, show]);

  // Session partagée entre onglets : un login (ou une réponse au handshake de démarrage) dans un
  // autre onglet nous parvient ici et la session reprend toute seule. Une déconnexion explicite
  // dans un autre onglet nous déconnecte de même. Déclaré **avant** l'effet de démarrage pour que
  // le handler soit branché avant que le handshake ne réclame la session.
  useEffect(() => {
    return subscribeSession({
      onToken: () => {
        void resume();
      },
      onLogout: forget,
      onAccounts: setParked,
    });
  }, [resume, forget]);

  useEffect(() => {
    if (getToken()) {
      // On mount we only probe an existing token; swallow the rejection here.
      loadMe().catch(() => {});
      requestAccountsFromPeers();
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
    async (token: string, rememberMe = false, { background = false } = {}) => {
      // Le compte déjà connecté, s'il y en a un de valide. Au retour de Google la page vient
      // d'être chargée : son /me n'a peut-être pas encore répondu, d'où la lecture explicite.
      const activeToken = getToken();
      const active =
        !activeToken || activeToken === token
          ? null
          : shown.current?.token === activeToken
            ? shown.current.me
            : await meApi.getAs(activeToken).catch((err) => {
                // Refusé (4xx) : plus de session à garder. Une panne, elle, ne dit rien de ce
                // compte : l'oublier le déconnecterait sans raison.
                if (err instanceof ErreurApi && err.status >= 400 && err.status < 500) return null;
                throw err;
              });

      if (!active || !activeToken) {
        setToken(token, { persist: rememberMe });
        setIsLoading(true);
        const loaded = await loadMe();
        updateParked(parkedWith({ ...meIdentity(loaded), token: null, persist: rememberMe }));
        return loaded;
      }

      // D'abord savoir à qui est le nouveau jeton : un échec ici laisse la session en cours intacte.
      const added = await meApi.getAs(token);
      if (background && added.member_id !== active.member_id) {
        updateParked(parkedWith({ ...meIdentity(added), token, persist: rememberMe }));
        return added;
      }
      // Pas de remontage : la page de connexion est seule à l'écran, et conduit la suite.
      activate(added, { token, persist: rememberMe }, { me: active, token: activeToken });
      return added;
    },
    [loadMe, activate, updateParked],
  );

  const switchAccount = useCallback(
    async (memberId: string) => {
      const target = getParkedAccounts().find((account) => account.memberId === memberId);
      // Déconnecté, ou retiré entre-temps par un autre onglet.
      if (!target?.token) throw new AccountSessionExpiredError(target ?? null);
      const { token, persist } = target;
      const next = await asParkedAccount(target, meApi.getAs);
      const activeToken = getToken();
      // Expiré, il n'a plus de jeton à garder : il reste dans la liste, déconnecté.
      const previous =
        !sessionExpired && activeToken && shown.current?.token === activeToken
          ? { me: shown.current.me, token: activeToken }
          : null;
      if (activate(next, { token, persist }, previous)) setPagesKey((key) => key + 1);
    },
    [activate, asParkedAccount, sessionExpired],
  );

  const establishSsoFor = useCallback(
    async (memberId: string) => {
      if (shown.current?.me.member_id === memberId && getToken() === shown.current.token) {
        await ssoApi.establishSession();
        return;
      }
      const account = getParkedAccounts().find((a) => a.memberId === memberId);
      if (account?.token) await asParkedAccount(account, ssoApi.establishSessionAs);
    },
    [asParkedAccount],
  );

  /** Ferme ici la session active et marque déconnectés les comptes désignés, dans tous les onglets :
   *  se déconnecter vaut pour le navigateur. */
  const disconnect = useCallback(
    (matches: (account: ParkedAccount) => boolean) => {
      updateParked(parkedDisconnecting(matches));
      forget();
      broadcastLogout();
    },
    [forget, updateParked],
  );

  const logout = useCallback(async () => {
    // Le logout était purement client : oublier le jeton dans ce navigateur ne l'invalidait pas,
    // et un jeton volé restait acceptable jusqu'à trente jours. Le serveur, lui, incrémente un
    // `token_version` qui coupe immédiatement toutes les sessions du membre.
    const memberId = shown.current?.me.member_id;
    try {
      await meApi.logout();
    } catch {
      // Jeton déjà expiré ou API injoignable : on purge quand même le stockage local, se
      // déconnecter ne doit jamais échouer.
    }
    // Les autres comptes connectés le restent : la page de login propose de continuer avec eux,
    // sans jamais changer d'identité d'elle-même.
    disconnect((account) => account.memberId === memberId);
  }, [disconnect]);

  const logoutAll = useCallback(async () => {
    // Un appel par jeton tenu ici : un compte peut avoir perdu son cookie. Chacun ferme aussi les
    // comptes que seul un cookie connaît — il suffit qu'un de ces jetons soit encore valable.
    const tokens = [getToken(), ...getParkedAccounts().map((account) => account.token)].filter(
      (token) => token !== null,
    );
    // L'un après l'autre : chacun écrit sur les mêmes membres, dans un ordre différent, et deux
    // transactions simultanées se bloqueraient. Comme pour `logout`, un échec n'empêche pas de
    // purger ce navigateur.
    for (const token of tokens) await meApi.logoutAllAs(token).catch(() => {});
    disconnect(() => true);
  }, [disconnect]);

  const forgetAccount = useCallback(
    (memberId: string) =>
      updateParked(getParkedAccounts().filter((account) => account.memberId !== memberId)),
    [updateParked],
  );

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
        // Pas si un autre compte a pris la main entre-temps.
        if (request === themeRequest.current) {
          setMe((prev) => (prev?.member_id === updated.member_id ? updated : prev));
        }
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

  // Le compte affiché est dans la liste, mais n'est « autre » qu'une fois sa session expirée.
  const activeMemberId = sessionExpired ? undefined : me?.member_id;
  const otherAccounts = useMemo(
    () => parked.filter((account) => account.memberId !== activeMemberId),
    [parked, activeMemberId],
  );

  const value = useMemo<AuthContextValue>(
    () => ({
      me,
      isAuthenticated: !!me,
      isLoading,
      sessionExpired,
      loginWithToken,
      logout,
      logoutAll,
      otherAccounts,
      switchAccount,
      establishSsoFor,
      forgetAccount,
      hasPermission,
      isSuperadmin,
      refresh,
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
      logoutAll,
      otherAccounts,
      switchAccount,
      establishSsoFor,
      forgetAccount,
      hasPermission,
      isSuperadmin,
      refresh,
      photoVersion,
      bumpPhotoVersion,
      setTheme,
    ],
  );

  return (
    <AuthContext.Provider value={value}>
      {/* Réglages gardés dans le navigateur (colonnes, filtres) : un jeu par membre, pas un par
          navigateur — deux personnes qui se succèdent sur un poste partagé ne se les passent pas. */}
      <PorteeStockageLocal portee={me?.member_id}>
        <Fragment key={pagesKey}>{children}</Fragment>
      </PorteeStockageLocal>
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
