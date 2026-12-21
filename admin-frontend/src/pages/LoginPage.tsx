import { useEffect, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { startGoogleLogin } from "../auth/googleAuth";
import { devAdminToken, devRoleToken } from "../auth/mockAuth";
import { AccountSessionExpiredError, useAuth } from "../auth/AuthContext";
import { AccountChoices } from "../components/AccountChoices";
import type { AccountChoice } from "../components/AccountChoices";
import { SsoAccountChoices } from "../components/SsoAccountChoices";
import {
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CenteredScreen,
  Checkbox,
  ErrorBanner,
  Field,
  FieldContent,
  FieldDescription,
  FieldLabel,
  Loading,
} from "@etic-insa/ui";
import { continueAfterLogin } from "../auth/ssoResumeNavigation";
import { useOncePerPageShow } from "../hooks/useOncePerPageShow";
import {
  isAccountChoice,
  isAddingAccount,
  readLoginNext,
  readSsoResume,
  withSsoAccount,
} from "../utils/ssoResume";
import { describeLoginError } from "./loginError";
import logoUrl from "../assets/etic-logo.svg";

export function LoginPage() {
  const {
    isAuthenticated: hasMember,
    sessionExpired,
    isLoading,
    loginWithToken,
    otherAccounts,
    switchAccount,
    establishSsoFor,
    forgetAccount,
  } = useAuth();
  // Une session expirée garde `me` (cf. AuthContext) : ici elle compte pour « non connecté », sinon
  // le login repartirait aussitôt vers `next` sans rien demander.
  const isAuthenticated = hasMember && !sessionExpired;
  const navigate = useNavigate();
  const location = useLocation();
  const [busy, setBusy] = useState(false);
  const [rememberMe, setRememberMe] = useState(false);
  const [error, setError] = useState<unknown>(null);

  // A satellite SSO login lands here from the API (`/login?resume=<its authorize URL>`).
  // Only that exact endpoint is ever navigated back to (see utils/ssoResume.ts).
  const resume = readSsoResume(location.search);
  // …or the admin sends it back to a page of its own (`/login?next=/members/12`): a session that
  // expired there, a deep link opened without one. A resume, when present, wins.
  const next = resume ? null : readLoginNext(location.search);
  // …or the API gave up on the SSO round-trip and says why (`/login?error=<code>`).
  const urlError = describeLoginError(new URLSearchParams(location.search).get("error"));
  // …or the account menu wants one more account, next to the current one.
  const adding = isAddingAccount(location.search);
  // Which account goes to the waiting application? Asked by the API (several SSO cookies, or the
  // application's « Changer de compte »), or here when its cookies are gone but this browser still
  // holds several sessions. Never decided for the user.
  const choosing =
    !!resume &&
    (isAccountChoice(location.search) ||
      (isAuthenticated && otherAccounts.some((account) => account.token)));
  // Les comptes de la page, hors choix pour une application : ceux avec qui continuer ou se
  // reconnecter ; à côté d'un compte connecté (ajout), seulement ceux à reconnecter.
  const knownAccounts = otherAccounts
    .map((account) => ({ ...account, disconnected: !account.token }))
    .filter((account) => !isAuthenticated || account.disconnected);

  // Already connected (e.g. sent here by the API while another tab holds the session): go
  // straight back to the pending SSO round-trip, or to the landing page. A network failure
  // while establishing the SSO cookie stays here, displayed, rather than becoming a browser
  // error page on the API's origin.
  // Not when the API reported an error, though: a session held by the SPA while the browser
  // blocks the SSO cookie is exactly the `sso_cookie_unavailable` case, and leaving at once
  // would hide the message. The user reads it and continues by hand — no automatic SSO retry,
  // which would only loop back here.
  const claimNavigation = useOncePerPageShow();
  useEffect(() => {
    if (!isAuthenticated || urlError || choosing || adding) return;
    if (!claimNavigation()) return;
    continueAfterLogin(resume, navigate, { next }).catch((err) => setError(err));
  }, [isAuthenticated, urlError, choosing, adding, resume, next, navigate, claimNavigation]);

  // Un retour arrière depuis Google restaure la page du bfcache telle qu'on l'a quittée, `busy`
  // compris : sans ce réarmement, bouton Google et case « Rester connecté » resteraient figés.
  useEffect(() => {
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) setBusy(false);
    };
    window.addEventListener("pageshow", onPageShow);
    return () => window.removeEventListener("pageshow", onPageShow);
  }, []);

  async function run(action: () => Promise<void>) {
    setError(null);
    setBusy(true);
    try {
      await action();
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  }

  const handleGoogleLogin = () => run(() => startGoogleLogin(rememberMe, resume, next));

  // Le compte choisi part vers l'application ; le compte actif d'ETIC Members ne change pas.
  async function resumeAs(memberId: string) {
    await establishSsoFor(memberId);
    await continueAfterLogin(withSsoAccount(resume, memberId), navigate, { establish: false });
  }

  // Après une déconnexion : continuer avec un autre compte encore connecté.
  async function continueAs(memberId: string) {
    await switchAccount(memberId);
    // La reprise nomme peut-être déjà un compte : c'est celui-ci qu'on vient de choisir.
    if (claimNavigation()) {
      await continueAfterLogin(withSsoAccount(resume, memberId), navigate, { next });
    }
  }

  // Un compte déconnecté, ou qui se révèle l'être, part chez Google se reconnecter, sans détour : le
  // choisir était la demande. La suite (`resume`, `next`) est la même qu'avec une session valide.
  const choose = (account: AccountChoice, proceed: (memberId: string) => Promise<void>) =>
    run(async () => {
      if (!account.disconnected) {
        try {
          return await proceed(account.memberId);
        } catch (err) {
          if (!(err instanceof AccountSessionExpiredError)) throw err;
        }
      }
      await startGoogleLogin(rememberMe, resume, next, { email: account.email });
    });

  // Connexion développeur (mock) : forge un jeton local et ouvre la session sans Google. Le
  // `useEffect` ci-dessus prend le relais dès que `isAuthenticated` passe à vrai et navigue —
  // sauf pour un compte choisi ou ajouté, que cet effet laisse passer.
  const handleMockLogin = (token: string) =>
    run(async () => {
      const account = await loginWithToken(token, rememberMe, { background: choosing });
      if (choosing) await resumeAs(account.member_id);
      else if (adding) navigate("/", { replace: true });
    });

  const title = choosing ? "Choisir un compte" : adding ? "Ajouter un compte" : "ETIC Members";
  const subtitle = choosing
    ? "Le compte à utiliser dans l'application"
    : adding
      ? "Vos autres comptes restent connectés"
      : "Interface d'administration";

  return (
    <CenteredScreen>
      {/* Carte d'accueil, un peu plus large et aérée que les cartes des pages : marges de 20 px
          sur téléphone, 24 au-delà de `sm`. */}
      <Card className="w-full max-w-md gap-6 [--card-spacing:--spacing(5)] sm:[--card-spacing:--spacing(6)]">
        <CardHeader>
          {/* Le logo est large (202×109) : en haut à droite, il équilibre le bloc de titre. */}
          <div className="flex items-start justify-between gap-4">
            <div className="flex flex-col gap-1">
              <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
              <CardDescription>{subtitle}</CardDescription>
            </div>
            <img src={logoUrl} alt="" width={74} height={40} className="h-10 w-auto shrink-0" />
          </div>
        </CardHeader>
        <CardContent className="flex flex-col gap-5">
          <ErrorBanner erreur={error ?? urlError} />

          {isLoading ? (
            // Handshake cross-onglets en cours (AuthContext) : un autre onglet tient peut-être la
            // session. Pas de bouton tant qu'on ne sait pas — il ferait repartir vers Google un
            // utilisateur déjà connecté.
            <Loading libelle="Vérification de la session…" />
          ) : isAuthenticated && urlError && !choosing && !adding ? (
            <Button size="lg" className="h-11 w-full text-base" onClick={() => navigate("/", { replace: true })}>
              Continuer vers ETIC Members
            </Button>
          ) : (
            <>
              {choosing ? (
                <SsoAccountChoices disabled={busy} onChoose={(account) => choose(account, resumeAs)} />
              ) : knownAccounts.length > 0 ? (
                <AccountChoices
                  label="Comptes"
                  accounts={knownAccounts}
                  disabled={busy}
                  onChoose={(account) => choose(account, continueAs)}
                  onForget={forgetAccount}
                />
              ) : null}

              <Button
                variant="outline"
                size="lg"
                className="h-11 w-full gap-3 text-base"
                onClick={handleGoogleLogin}
                disabled={busy}
              >
                <GoogleIcon />
                {choosing || knownAccounts.length > 0
                  ? "Utiliser un autre compte"
                  : "Se connecter avec Google"}
              </Button>

              <Field orientation="horizontal">
                <Checkbox
                  id="remember-me"
                  checked={rememberMe}
                  onCheckedChange={(checked) => setRememberMe(checked === true)}
                  disabled={busy}
                  aria-describedby="remember-me-hint"
                />
                <FieldContent>
                  <FieldLabel htmlFor="remember-me">Rester connecté</FieldLabel>
                  {/* Court, et en 12 px sur téléphone : deux lignes jusqu'à 360 px de large. */}
                  <FieldDescription className="text-xs sm:text-sm" id="remember-me-hint">
                    30&nbsp;jours sur cet appareil au lieu de 2&nbsp;heures. À&nbsp;éviter sur un
                    ordinateur partagé.
                  </FieldDescription>
                </FieldContent>
              </Field>

              {import.meta.env.DEV && (
                // Dev uniquement (jamais dans un build de production) : connexion mock sans Google,
                // adossée à `AUTH_MODE=mock` côté backend. Voir auth/mockAuth.ts.
                <>
                  <Button
                    size="lg"
                    className="h-11 w-full text-base"
                    onClick={() => handleMockLogin(devAdminToken())}
                    disabled={busy}
                  >
                    Connexion développeur (mock)
                  </Button>
                  {/* Un second compte, pour essayer le changement de compte. */}
                  <Button variant="link" onClick={() => handleMockLogin(devRoleToken())} disabled={busy}>
                    Compte de poste (mock)
                  </Button>
                </>
              )}

              {adding && isAuthenticated ? (
                <Button variant="ghost" onClick={() => navigate("/", { replace: true })} disabled={busy}>
                  Annuler
                </Button>
              ) : null}
            </>
          )}
        </CardContent>
      </Card>
    </CenteredScreen>
  );
}

function GoogleIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 48 48" aria-hidden="true" className="size-5">
      <path
        fill="#FFC107"
        d="M43.6 20.5H42V20H24v8h11.3c-1.6 4.6-6 8-11.3 8-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.1 8 3l6-6C33.6 5.1 29 3 24 3 12.4 3 3 12.4 3 24s9.4 21 21 21 21-9.4 21-21c0-1.4-.1-2.5-.4-3.5z"
      />
      <path
        fill="#FF3D00"
        d="M6.3 14.7l6.6 4.8C14.6 15.9 18.9 13 24 13c3.1 0 5.8 1.1 8 3l6-6C33.6 5.1 29 3 24 3c-7.7 0-14.4 4.4-17.7 10.7z"
      />
      <path
        fill="#4CAF50"
        d="M24 45c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 36.3 26.7 37 24 37c-5.3 0-9.7-3.4-11.3-8.1l-6.5 5C9.5 40.4 16.2 45 24 45z"
      />
      <path
        fill="#1976D2"
        d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.1-4.1 5.5l6.2 5.2C40.9 36 44 30.6 44 24c0-1.4-.1-2.5-.4-3.5z"
      />
    </svg>
  );
}
