# ETIC Members — Admin frontend

React + TypeScript + Vite single-page app implementing the administration
interface described in `etic_members.md` §17.1, built against the API
contract in `../ARCHITECTURE.md`. This directory is self-contained and does
not import anything from `../backend`.

## Stack

- React 19 + TypeScript, Vite build.
- React Router (client-side routing, incl. the OAuth callback route).
- TanStack Query (data fetching/caching/mutations against the API).
- Plain CSS (`src/index.css`), no UI framework dependency — kept small and
  maintainable for a student association.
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
| `VITE_GOOGLE_CLIENT_ID` | Google OAuth 2.0 **Web** client ID for the login button | *(empty — hides/disables the Google button, mock login still works)* |
| `VITE_AUTH_MODE` | `mock` or `google` — purely a UI convenience: which login method is expanded by default. Does **not** affect what the backend accepts (that's the backend's own `AUTH_MODE`). | `mock` |

These are read at build time by Vite (`import.meta.env.*`). The same built
Docker image can also be reconfigured at **container start** without
rebuilding — see "Docker" below.

## Mock login (dev without real Google credentials)

The backend documents (`ARCHITECTURE.md` §6) a dev mode, `AUTH_MODE=mock`,
where it accepts a bearer token that is just a JSON/JWT-like payload
carrying `sub` and `email` — no real Google network calls happen.

The login page (`src/pages/LoginPage.tsx`) exposes a small form (Google
`sub`, e-mail, first/last name). Submitting it builds a 3-part
`header.payload.signature`-shaped string (see `src/auth/mockToken.ts`) with
the payload `{ sub, email, given_name, family_name, name, email_verified: true, iat, exp }`
and sends it as `Authorization: Bearer <token>` to every API call.

This **only works if**:
1. the backend is started with `AUTH_MODE=mock`, and
2. a member with that exact `google_sub` already exists in the database
   (auto-enrollment is off by default per `ARCHITECTURE.md` §6 / cahier §9.5).

Use `ADMIN_BOOTSTRAP_EMAIL`/seed data on the backend side to pre-create an
admin member, then use its `google_sub` (or a seeded dev member's) in the
mock login form.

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
  -e VITE_AUTH_MODE=google \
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

For `docker-compose.yml` (owned by Agent A), this service just needs:

```yaml
admin-frontend:
  build: ./admin-frontend
  ports:
    - "8080:80"
  environment:
    VITE_API_BASE_URL: http://api:8000/api/v1   # or the public URL, see note below
    VITE_GOOGLE_CLIENT_ID: ${GOOGLE_CLIENT_ID}
    VITE_AUTH_MODE: google
```

**Note:** `VITE_API_BASE_URL` is used from the *browser*, not
container-to-container, so it must be an address reachable from the admin's
browser (e.g. the reverse proxy's public/host URL for the API), not the
internal Docker service name — adjust per your Traefik/Nginx routing setup.

## Pages / features implemented

- `/login` — Google login button + dev mock login form.
- `/auth/callback` — completes the PKCE code exchange.
- `/members` — search, status/group filters, pagination, create.
- `/members/:id` — profile, groups (assign/remove), effective permissions,
  mandate history (grouped by school year, current vs. past), photo +
  membership PDF upload, edit / disable / logical delete.
- `/groups` — list, create, delete (blocked for `is_system` groups).
- `/groups/:id` — edit (blocked for system groups), members of the group,
  permissions of the group (attach/detach).
- `/permissions` — list, create, edit, delete (blocked for `is_system`).
- `/applications` — list, create, edit, activate/revoke, delete.
- `/association` — current president, current board, create mandate.
- `/poles` — list, add, remove.
- `/audit-logs` — read-only table (actor, action, resource, timestamps,
  expandable old/new value diff), filterable by action/resource type.

Every write action is wrapped in a `PermissionGate`
(`src/components/PermissionGate.tsx`) that hides/disables it based on the
current user's `GET /me` permissions — **this is UI convenience only**; the
API is always the authoritative enforcement point (`src/api/client.ts`
surfaces the standard error envelope from `ARCHITECTURE.md` §8 verbatim on
every failed call via `ErrorBanner`).

## Things the backend should confirm/expose

The cahier does not give an exact shape for a few endpoints this UI needs;
implemented against a reasonable assumption, flagged in code comments where
used (search for "ASSUMED"/"assumed" in `src/api/*.ts` and `src/types/api.ts`):

1. **Member files** (`src/api/files.ts`): no route names are published for
   the membership PDF / profile photo upload+read (owned by Agent B,
   `api/v1/files.py`). Assumed:
   `POST /members/{id}/photo` and `POST /members/{id}/membership-form`
   (multipart, field `file`), returning `{ profile_picture_url }` /
   `{ membership_form_url }`. Please confirm or adjust.
2. **`GET /groups/{id}/permissions`**: the cahier only documents
   `POST`/`DELETE` on this sub-resource (§14.5/14.6); a `GET` counterpart is
   assumed so the UI can display a group's current permissions.
3. **Applications** (`src/types/api.ts` `Application*` types): the cahier
   doesn't show request/response bodies for `/applications`, only the table
   columns (§8.8). Modeled after `code, name, description, base_url,
   is_active`.
4. **Poles** (`src/types/api.ts` `Pole`): no exact shape published; modeled
   as `{ id, code, name }` with `POST { code, name }` and
   `DELETE /poles/{id}`, consistent with the groups/permissions list style.
5. **`POST /association/mandates`** request body: the cahier's example
   (§15.3) uses `{ member_id, type, title, pole, school_year }`, while the
   `GET` responses (current-board) use `role` for the human-readable label.
   The create form sends `type` + `title` as documented; consider aligning
   naming (`role`/`title`) between read and write shapes.
6. **CORS**: the API must allow this origin (`ALLOWED_ORIGINS` per cahier
   §21.1) for browser calls to succeed — add the admin frontend's deployed
   origin(s) to that list.
7. **Google OAuth client type**: see "Google login" above — confirm the
   Google Cloud OAuth client can complete a PKCE-only code exchange without
   a client secret, or add a small backend proxy endpoint for the exchange.

## Project structure

```
src/
  api/        typed fetch wrapper + one module per resource (members, groups, ...)
  auth/       token storage, PKCE helpers, mock token builder, AuthContext
  components/ shared UI (Modal, ConfirmDialog, Pagination, PermissionGate, ...)
  hooks/      TanStack Query hooks per resource
  pages/      one folder per feature area, route-level components
  types/      TypeScript types mirroring the cahier's JSON shapes
  utils/      small helpers (school-year formatting/sorting)
```
