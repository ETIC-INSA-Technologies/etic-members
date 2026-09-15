# ETIC Members

Gestion des membres et RBAC de l'association ETIC : API FastAPI (`backend/`) + admin React/Vite (`admin-frontend/`). Détails dans `ARCHITECTURE.md` et `DATABASE.md` — à lire au besoin seulement.

## Tests et vérifications

Backend (depuis `backend/`) :
- En itération, lancer uniquement le(s) fichier(s) concerné(s) : `python -m pytest -q tests/test_members.py` (~2 s).
- Suite complète en fin de tâche : `python -m pytest -q` (~8 s). `-n auto` (xdist) n'apporte plus rien, inutile.
- Lint : `ruff check app tests`.

Frontend (depuis `admin-frontend/`) :
- Tests : `npm test` (~3 s). Lint : `npm run lint`. Typecheck : `npx tsc -b`.
- Après toute modification visible de l'admin, vérifier le rendu avec le MCP Playwright (captures bureau et mobile) avant de conclure.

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
