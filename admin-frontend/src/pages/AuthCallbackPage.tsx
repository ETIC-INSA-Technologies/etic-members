import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { clearLoginResume, completeGoogleLogin, peekLoginResume } from "../auth/googleAuth";
import { useAuth } from "../auth/AuthContext";
import { continueAfterLogin } from "../auth/ssoResumeNavigation";
import { normalizeSsoResume, RESUME_PARAM } from "../utils/ssoResume";
import { ErrorBanner } from "../components/ErrorBanner";
import { Loading } from "../components/Loading";
import { Button } from "../components/Button";

const WAITING_TITLE = "Connexion en cours… | ETIC Members";

export function AuthCallbackPage() {
  const { loginWithToken } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [error, setError] = useState<unknown>(null);
  const ran = useRef(false);

  // Page d'attente : l'onglet le dit aussi (lecteurs d'écran, barre d'onglets) — et rend le
  // titre de l'application en partant.
  useEffect(() => {
    const previous = document.title;
    document.title = WAITING_TITLE;
    return () => {
      document.title = previous;
    };
  }, []);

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
      .then(async ({ token, rememberMe, resume }) => {
        await loginWithToken(token, rememberMe);
        clearLoginResume();
        // A login triggered by a satellite's SSO redirect goes back to the API's authorization
        // endpoint (re-validated: only that exact URL is ever navigated to). The login exchange
        // just set the SSO cookie, so there is nothing to establish first. Otherwise "/" picks
        // the landing page from the member's permissions (App.tsx).
        await continueAfterLogin(normalizeSsoResume(resume), navigate, { establish: false });
      })
      .catch((err) => setError(err));
  }, [loginWithToken, navigate, location.search]);

  // Échec avec une reprise SSO en jeu : repartir au login *avec* elle, sinon l'utilisateur se
  // reconnecterait sur ETIC Members et le satellite attendrait toujours.
  const pendingResume = error ? normalizeSsoResume(peekLoginResume()) : null;
  const loginPath = pendingResume
    ? `/login?${RESUME_PARAM}=${encodeURIComponent(pendingResume)}`
    : "/login";

  return (
    <div className="login-screen">
      <div className="login-card">
        <h1>Connexion en cours…</h1>
        <ErrorBanner error={error} />
        {!error ? (
          <Loading label="Validation du jeton Google…" />
        ) : (
          <Button style={{ width: "100%" }} onClick={() => navigate(loginPath)}>
            Retour à la connexion
          </Button>
        )}
      </div>
    </div>
  );
}
