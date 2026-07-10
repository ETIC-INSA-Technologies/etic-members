/**
 * Runtime configuration.
 *
 * Vite bakes `import.meta.env.VITE_*` values in at build time. To allow the
 * same built Docker image to be reused across environments (dev/staging/prod)
 * without rebuilding, the nginx image also writes a small `/env-config.js`
 * file at container startup (see docker-entrypoint.sh) that sets
 * `window.__ENV__`. When present, it takes priority over the build-time value.
 */
declare global {
  interface Window {
    __ENV__?: Record<string, string | undefined>;
  }
}

function readEnv(key: string, fallback: string): string {
  const runtimeValue = typeof window !== "undefined" ? window.__ENV__?.[key] : undefined;
  if (runtimeValue && !runtimeValue.startsWith("__")) return runtimeValue;
  const buildValue = (import.meta.env as Record<string, string | undefined>)[key];
  if (buildValue) return buildValue;
  return fallback;
}

export const API_BASE_URL = readEnv("VITE_API_BASE_URL", "http://localhost:8000/api/v1").replace(
  /\/+$/,
  "",
);

export const GOOGLE_CLIENT_ID = readEnv("VITE_GOOGLE_CLIENT_ID", "");

export const APP_NAME = "ETIC Members | Administration";

/**
 * The host application itself. Its permissions are prefixed `eticmembers.` but it is not a
 * registered row in the `applications` table (that table lists the *client* apps), so anything
 * resolving a permission prefix to a display name has to special-case it.
 */
export const HOST_APP_CODE = "eticmembers";
export const HOST_APP_NAME = "ETIC Members";
