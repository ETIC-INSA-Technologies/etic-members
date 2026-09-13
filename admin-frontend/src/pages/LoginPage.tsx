import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { startGoogleLogin } from "../auth/googleAuth";
import { useAuth } from "../auth/AuthContext";
import { ErrorBanner } from "../components/ErrorBanner";
import { resumeSso } from "../auth/ssoResumeNavigation";
import { readSsoResume } from "../utils/ssoResume";

export function LoginPage() {
  const { isAuthenticated } = useAuth();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [rememberMe, setRememberMe] = useState(false);
  const [error, setError] = useState<unknown>(null);

  // A satellite SSO login lands here from the API (`/login?resume=<its authorize URL>`).
  // Only that exact endpoint is ever navigated back to (see utils/ssoResume.ts).
  const resume = readSsoResume();

  // Already connected (e.g. sent here by the API while another tab holds the session): go
  // straight back to the pending SSO round-trip, or to the landing page.
  useEffect(() => {
    if (!isAuthenticated) return;
    if (resume) {
      void resumeSso(resume);
    } else {
      navigate("/", { replace: true });
    }
  }, [isAuthenticated, resume, navigate]);

  async function handleGoogleLogin() {
    setError(null);
    setBusy(true);
    try {
      await startGoogleLogin(rememberMe, resume);
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  }

  return (
    <div className="login-screen">
      <div className="login-card">
        <h1>ETIC Members</h1>
        <p className="subtitle">Interface d'administration</p>

        <ErrorBanner error={error} />

        <button type="button" className="google-btn" onClick={handleGoogleLogin} disabled={busy}>
          <GoogleIcon />
          Se connecter avec Google
        </button>

        <label className="login-remember" htmlFor="remember-me">
          <input
            id="remember-me"
            type="checkbox"
            checked={rememberMe}
            onChange={(event) => setRememberMe(event.target.checked)}
            disabled={busy}
            aria-describedby="remember-me-hint"
          />
          Rester connecté
        </label>
        <p className="login-remember-hint" id="remember-me-hint">
          Garde la session ouverte 30 jours sur cet appareil, au lieu de deux heures. À éviter sur un
          ordinateur partagé.
        </p>
      </div>
    </div>
  );
}

function GoogleIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true">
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
