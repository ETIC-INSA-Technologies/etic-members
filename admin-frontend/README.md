# ETIC Members — Admin frontend

React + TypeScript + Vite single-page app implementing the administration
interface described in `CAHIER_DES_CHARGES.md` §17.1, built against the API
contract in `../ARCHITECTURE.md`. This directory is self-contained and does
not import anything from `../backend`.

## Stack

- React 19 + TypeScript, Vite build.
- React Router (client-side routing, incl. the OAuth callback route).
- TanStack Query (data fetching/caching/mutations against the API).
- Styling: plain CSS in `src/index.css` (design tokens as CSS variables on
  `:root`, light/dark themes, `.is-mobile` overrides). This is the current
  state, not a constraint: adopting a well-established library or tool
  (Tailwind, a component library, etc.) is welcome when it is the better fit
  for the task — propose it with the trade-offs rather than ruling it out.
- No secrets in code: the only build-time values are `VITE_*` public config
  (API base URL, OAuth client ID), never a client secret.

## Getting started (dev)

```bash
cd admin-frontend
npm install
npm run dev
```

Opens on `http://localhost:5173` by default. By default the app talks to
`http://localhost:8000/api/v1` (override via `.env` — copy `.env.example`).

Requires **Node 20.19+ or 22.12+** (the current `vite`/`@vitejs/plugin-react`
releases enforce this in their `engines` field).

### Environment variables

Copy `.env.example` to `.env` and adjust:

| Variable | Purpose | Default |
|---|---|---|
| `VITE_API_BASE_URL` | Base URL of the central API, including `/api/v1` | `http://localhost:8000/api/v1` |
| `VITE_GOOGLE_CLIENT_ID` | Google OAuth 2.0 **Web** client ID for the login button | *(empty — the Google button then fails at click time)* |

These are read at build time by Vite (`import.meta.env.*`). The same built
Docker image can also be reconfigured at **container start** without
rebuilding — see "Docker" below.

## Mock auth (backend only)

The backend documents (`ARCHITECTURE.md` §6) a dev/test mode, `AUTH_MODE=mock`,
where it accepts a bearer token that is just a JSON/JWT-like payload carrying
`sub` and `email` — no real Google network calls happen. It is refused in
production regardless of the setting.

The admin frontend has **no mock login form**: the only way in is the Google
button. Mock tokens remain useful for exercising the API directly (curl,
`backend/tests/conftest.py`), not for driving this UI.

The token is never written to `localStorage`; it's kept in memory and
mirrored to `sessionStorage` only (cleared when the tab/window closes) — see
`src/auth/tokenStorage.ts`.

## Google login (real OAuth)

Flow implemented in `src/auth/googleAuth.ts` + `src/pages/AuthCallbackPage.tsx`:
**Authorization Code + PKCE**, entirely client-side (no backend token
exchange endpoint required):

1. `startGoogleLogin()` generates a PKCE `code_verifier`/`code_challenge`
   pair and a `state`, stores them in `sessionStorage`, and redirects to
   Google's `/o/oauth2/v2/auth` with `client_id`, `redirect_uri`
   (`<origin>/auth/callback`), `response_type=code`, `scope=openid email
   profile`, `code_challenge`, `code_challenge_method=S256`, `state`.
2. Google redirects back to `/auth/callback?code=...&state=...`.
3. `completeGoogleLogin()` validates `state` and exchanges `code` directly
   against Google's `https://oauth2.googleapis.com/token` using
   `client_id` + `code_verifier` (**no client secret**), then extracts
   `id_token`.
4. That Google **ID token** is sent as `Authorization: Bearer <id_token>` to
   the central API, which verifies it per `ARCHITECTURE.md` §6.

**Required Google Cloud configuration** for step 3 to succeed without a
secret: the OAuth client must be a public client that Google's token
endpoint will accept a PKCE-only exchange for. If your Google Cloud project
enforces a client secret for "Web application" clients, this call will fail
with `invalid_client` — in that case either:
- register the OAuth client differently (public/native-style client with an
  allowed loopback/`https` redirect), or
- ask the backend team to add a thin `POST /auth/google/exchange` proxy
  endpoint that holds the client secret server-side and returns the ID
  token/forwards it — **this is not currently in the API contract** and
  would need to be added if Google requires a secret for your client type.

Set `VITE_GOOGLE_CLIENT_ID` to enable the button. Configure the OAuth
client's **Authorized redirect URI** to `<your-frontend-origin>/auth/callback`
(e.g. `http://localhost:5173/auth/callback` in dev).

## Building

```bash
npm run build   # tsc -b && vite build -> dist/
npm run preview # serve the production build locally
```

## Docker

Multi-stage build: `node:22-alpine` compiles the app, `nginx:1.27-alpine`
serves the static `dist/` with SPA routing (`try_files ... /index.html`).

```bash
docker build -t etic-admin-frontend .
docker run -p 8080:80 \
  -e VITE_API_BASE_URL=https://api.etic-insa.example/api/v1 \
  etic-admin-frontend
```

Runtime reconfiguration without rebuilding: `docker-entrypoint.sh` runs as
an nginx `/docker-entrypoint.d/*.sh` hook and writes
`/usr/share/nginx/html/env-config.js` from the container's environment
variables at **startup**. `index.html` loads this file (best-effort, ignored
if absent) before the app bundle; `src/config.ts` prefers `window.__ENV__`
over the Vite build-time value. This means the same image can be deployed to
dev/staging/prod with different `-e VITE_API_BASE_URL=...` without
rebuilding.

In `docker-compose.yml`, this service just needs:

```yaml
admin-frontend:
  build: ./admin-frontend
  ports:
    - "8080:80"
  environment:
    VITE_API_BASE_URL: http://api:8000/api/v1   # or the public URL, see note below
    VITE_GOOGLE_CLIENT_ID: ${GOOGLE_CLIENT_ID}
```

**Note:** `VITE_API_BASE_URL` is used from the *browser*, not
container-to-container, so it must be an address reachable from the admin's
browser (e.g. the reverse proxy's public/host URL for the API), not the
internal Docker service name — adjust per your Traefik/Nginx routing setup.

## Pages / features implemented

- `/login` — Google login button.
- `/auth/callback` — completes the PKCE code exchange.
- Satellite SSO has **no page here**: its only entry point is the API's
  `GET /api/v1/auth/sso/authorize` (cookie-based). When the browser holds no
  session the API sends it to `/login?resume=<that URL>`, and the SPA navigates
  back once logged in (`src/auth/ssoResumeNavigation.ts`).
- `/members` — search, status/group filters, pagination, create, CSV import.
- `/members/import` — bulk CSV import utility (server-side draft, conflict opt-in).
- `/members/:id` — profile, groups (assign/remove), effective permissions,
  mandate history (grouped by school year, current vs. past), notes, photo +
  membership PDF upload, edit / disable / **irreversible cascade delete**.
- `/functional-accounts` — functional (non-person) accounts.
- `/profile` — the signed-in member's own profile (the only page needing no
  permission; self-editable fields are limited to photo and phone).
- `/groups` — list, create, delete (blocked for `is_system` groups).
- `/groups/:id` — edit (blocked for system groups), members of the group,
  permissions of the group (attach/detach).
- `/permissions` — list, create, edit, delete (blocked for `is_system`).
- `/applications` — list, create, edit, activate/revoke, delete, and rotate the
  application secret. The plaintext secret exists only in the response to a
  create or rotate call (the server keeps a hash), so both open a dialog that
  shows it once, with the ready-to-paste `.env` block for the satellite.
- `/mandate` — current board, mandate history, create mandate.
- `/mandate/handover` — annual handover utility (deferred status changes,
  single server-side draft, double permission).
- `/poles` — list, add, remove.
- `/logs` — read-only audit table (actor, action, resource, timestamps,
  expandable old/new value diff), filterable by action/resource type.
- `/server` — server management: backups (bucket S3 inventory, backup now,
  history), server events, media storage.
- `/settings` — application settings (backup cadence/retention, mandate
  changeover date, …).

Every write action is wrapped in a `PermissionGate`
(`src/components/PermissionGate.tsx`) that hides/disables it based on the
current user's `GET /me` permissions — **this is UI convenience only**; the
API is always the authoritative enforcement point (`src/api/client.ts`
surfaces the standard error envelope from `ARCHITECTURE.md` §8 verbatim on
every failed call via `ErrorBanner`).

## Operational notes

- **CORS**: the API must allow this origin (`ALLOWED_ORIGINS`) for browser
  calls to succeed — add the admin frontend's deployed origin(s) to that list.
  (Note: the satellite API `/api/ext/v1` is backend-to-backend only and must
  never get a CORS entry.)
- **Google OAuth client type**: see "Google login" above — the Google Cloud
  OAuth client must be able to complete a PKCE-only code exchange without a
  client secret.

## Project structure

```
src/
  api/        typed fetch wrapper + one module per resource (members, groups, ...)
  auth/       token storage, PKCE helpers, AuthContext
  components/ shared UI (Modal, ConfirmDialog, Pagination, PermissionGate, ...)
  hooks/      TanStack Query hooks per resource
  pages/      one folder per feature area, route-level components
  types/      TypeScript types mirroring the cahier's JSON shapes
  utils/      small helpers (school-year formatting/sorting)
```
