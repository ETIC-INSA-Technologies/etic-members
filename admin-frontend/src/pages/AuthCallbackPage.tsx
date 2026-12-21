import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { clearLoginReturn, completeGoogleLogin, peekLoginNext, peekLoginResume } from "../auth/googleAuth";
import { useAuth } from "../auth/AuthContext";
import { continueAfterLogin } from "../auth/ssoResumeNavigation";
import {
  accountChoiceSearch,
  loginSearch,
  normalizeLoginNext,
  normalizeSsoResume,
  withSsoAccount,
} from "../utils/ssoResume";
import {
  Button,
  Card,
  CardContent,
  CardHeader,
  CenteredScreen,
  ErrorBanner,
  Loading,
  useDocumentTitle,
} from "@etic-insa/ui";

export function AuthCallbackPage() {
  const { loginWithToken, isAuthenticated } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [error, setError] = useState<unknown>(null);
  const ran = useRef(false);

  // Page d'attente : l'onglet le dit aussi.
  useDocumentTitle("Connexion en cours… | ETIC Members");

  useEffect(() => {
    if (ran.current) return;
    ran.current = true;

    const params = new URLSearchParams(location.search);
    const code = params.get("code");
    const state = params.get("state");
    const oauthError = params.get("error");

    if (oauthError) {
      setError(new Error(`Connexion Google refusée ou annulée (${oauthError}).`));
      return;
    }
    if (!code || !state) {
      setError(new Error("Réponse Google incomplète (code ou state manquant)."));
      return;
    }

    completeGoogleLogin(code, state)
      .then(async ({ token, rememberMe, resume, next }) => {
        // Connexion demandée par une application : le compte n'est que pour elle, celui qui était
        // déjà actif dans ETIC Members le reste.
        const account = await loginWithToken(token, rememberMe, { background: !!resume });
        clearLoginReturn();
        // A login triggered by a satellite's SSO redirect goes back to the API's authorization
        // endpoint (re-validated: only that exact URL is ever navigated to). The login exchange
        // just set the SSO cookie, so there is nothing to establish first. Otherwise back to the
        // page the login started from (re-validated too), or "/", which picks the landing page
        // from the member's permissions (App.tsx). The resume names the account just connected:
        // with others connected too, the API would otherwise ask which one.
        await continueAfterLogin(withSsoAccount(normalizeSsoResume(resume), account.member_id), navigate, {
          establish: false,
          next: normalizeLoginNext(next),
        });
      })
      .catch((err) => setError(err));
  }, [loginWithToken, navigate, location.search]);

  // Échec : repartir au login *avec* ce que ce login visait — sans la reprise SSO, l'utilisateur se
  // reconnecterait sur ETIC Members et le satellite attendrait toujours son code ; sans la page
  // d'origine, il repartirait de l'accueil. Un autre compte est resté connecté : la reprise revient
  // au choix du compte, pas à ce compte-là d'office.
  const pendingResume = error ? normalizeSsoResume(peekLoginResume()) : null;
  const loginPath = !error
    ? "/login"
    : pendingResume && isAuthenticated
      ? `/login${accountChoiceSearch(pendingResume)}`
      : `/login${loginSearch(pendingResume, peekLoginNext())}`;

  return (
    <CenteredScreen>
      <Card className="w-full max-w-sm">
        <CardHeader>
          <h1 className="text-xl font-semibold">Connexion en cours…</h1>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <ErrorBanner erreur={error} />
          {!error ? (
            <Loading libelle="Validation du jeton Google…" />
          ) : (
            <Button variant="outline" className="w-full" onClick={() => navigate(loginPath)}>
              Retour à la connexion
            </Button>
          )}
        </CardContent>
      </Card>
    </CenteredScreen>
  );
}
