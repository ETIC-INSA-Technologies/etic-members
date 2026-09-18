# ETIC Members

Gestion des membres et RBAC de l'association ETIC : API FastAPI (`backend/`) + admin React/Vite (`admin-frontend/`). Détails dans `ARCHITECTURE.md` et `DATABASE.md` — à lire au besoin seulement.

## Tests et vérifications

Backend (depuis `backend/`) :
- En itération, lancer uniquement le(s) fichier(s) concerné(s) : `python -m pytest -q tests/test_members.py` (~2 s).
- Suite complète en fin de tâche : `python -m pytest -q` (~8 s). `-n auto` (xdist) n'apporte plus rien, inutile.
- Lint : `ruff check app tests seeds` **et** `ruff format --check app tests seeds` (la CI bloque sur le format ;
  `ruff format app tests seeds` pour corriger). ruff est épinglé en version exacte dans `pyproject.toml`.

Frontend (depuis `admin-frontend/`) :
- Tests : `npm test` (~3 s). Lint : `npm run lint`. Typecheck : `npx tsc -b`.
- Si l'API backend a changé : `npm run gen:api` et committer `src/types/openapi.gen.ts`.
- Si une dépendance a changé : `npm audit --omit=dev --audit-level=high` (bloquant en CI).
- Après une modification importante visible de l'admin, vérifier le rendu avec le MCP Playwright. Les modifications mineures sont exemptées.

Avant de pousser : `scripts/test-all.sh` rejoue tous les jobs de `.github/workflows/ci.yml` (format, contrat
d'API, pip-audit, npm audit compris). Toute modification de la CI doit y être reportée.

### Se connecter dans Playwright (dev)

La page de connexion n'offre que Google, inutilisable en dev sans client OAuth. Pour ouvrir une
session dans le navigateur Playwright (ou à la main en dev) :

1. Backend lancé avec `APP_ENV=development` et `AUTH_MODE=mock` (le mode mock est refusé si
   `APP_ENV=production`).
2. Créer le superadmin de dev, une fois, sur la **même base** que le serveur (idempotent) :
   `python -m seeds.seed_dev_admin` depuis `backend/`. Il faut pointer la même `DATABASE_URL` que
   le serveur en cours — la retrouver au besoin dans son environnement
   (`tr '\0' '\n' < /proc/$(pgrep -f 'uvicorn app.main')/environ | grep '^DATABASE_URL='`).
3. Sur `/login`, cliquer **« Connexion développeur (mock) »** (bouton visible uniquement en build
   de dev, `import.meta.env.DEV`). Il connecte le membre `dev-admin@etic-insa.com` (superadmin).

Mécanique : le bouton forge un jeton mock (`admin-frontend/src/auth/mockAuth.ts`) dont le `sub`
correspond au membre créé par le seed (`backend/seeds/seed_dev_admin.py`) ; garder ces deux
constantes synchronisées. Rien de tout ceci n'existe en production (bouton absent du build, jeton
mock refusé par le backend).

## Dépôt frère : ETIC Docs

ETIC Docs (gestion documentaire des études, carte HubSpot + admin web) est un **client** de ce dépôt :
il consomme le SSO (`/api/ext/v1/sso/*`) et l'annuaire externe (`/api/ext/v1/directory`), documentés
dans `docs/etic-members-external/` ; la lecture des droits (`/api/ext/v1/authz`) lui est destinée.
Il est accessible en lecture — chemin local (poste de Lino) : `/home/linov/etic_docs`, déclaré dans
`.claude/settings.local.json` (non versionné).

**Y aller avant de modifier un contrat qu'il consomme** — endpoints `/api/ext/v1/*`, flux SSO,
scopes M2M, formats des jetons et des réponses, codes de permission. Son usage réel est dans
`backend/app/auth/etic_members.py`, `backend/app/auth/{session,liaison,deps}.py` et
`backend/app/integrations/` (même arborescence `backend/app/{api,auth,core,models,schemas,services}`
qu'ici) : un changement ici qui le casse est une régression, pas un détail d'intégration.

Ne rien y modifier : c'est une référence, pas une dépendance de build.
