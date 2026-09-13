import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { completeGoogleLogin } from "../auth/googleAuth";
import { useAuth } from "../auth/AuthContext";
import { resumeSso } from "../auth/ssoResumeNavigation";
import { normalizeSsoResume } from "../utils/ssoResume";
import { ErrorBanner } from "../components/ErrorBanner";
import { Loading } from "../components/Loading";
import { Button } from "../components/Button";

export function AuthCallbackPage() {
  const { loginWithToken } = useAuth();
  const navigate = useNavigate();
  const [error, setError] = useState<unknown>(null);
  const ran = useRef(false);

  useEffect(() => {
    if (ran.current) return;
    ran.current = true;

    const params = new URLSearchParams(window.location.search);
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
        // A login triggered by a satellite's SSO redirect goes back to the API's
        // authorization endpoint (re-validated: only that exact URL is ever navigated to);
        // otherwise "/" picks the landing page from the member's permissions (App.tsx).
        const ssoResume = normalizeSsoResume(resume);
        if (ssoResume) {
          await resumeSso(ssoResume);
        } else {
          navigate("/", { replace: true });
        }
      })
      .catch((err) => setError(err));
  }, [loginWithToken, navigate]);

  return (
    <div className="login-screen">
      <div className="login-card">
        <h1>Connexion en cours…</h1>
        <ErrorBanner error={error} />
        {!error ? <Loading label="Validation du jeton Google…" /> : (
          <Button style={{ width: "100%" }} onClick={() => navigate("/login")}>
            Retour à la connexion
          </Button>
        )}
      </div>
    </div>
  );
}
