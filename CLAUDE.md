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
- MCP Playwright **seulement après un changement de mise en page** (CSS, grille/flex, largeurs de
  table, nouveau composant visuel, vue mobile) : c'est là qu'il trouve des défauts que jsdom ne voit
  pas (débordements, retours à la ligne, boutons coupés). Toujours contrôler aussi la vue mobile
  (`browser_resize` ~390 px), où se trouvaient la plupart des régressions. Pour la logique et les
  comportements (états, validation, flux), il ne fait que confirmer : vitest + relecture/`/code-review`
  suffisent, pas de navigateur. Modifications mineures exemptées.
- Préférer `browser_evaluate` (mesurer `scrollWidth > clientWidth`, `getBoundingClientRect`, styles
  calculés) aux captures pour chercher un débordement ; une capture seulement pour juger
  l'esthétique. Les captures doivent être écrites sous `.playwright-mcp/` (seule racine autorisée).

Avant de pousser : `scripts/test-all.sh` rejoue tous les jobs de `.github/workflows/ci.yml` (format, contrat
d'API, pip-audit, npm audit compris). Toute modification de la CI doit y être reportée.

### Se connecter dans Playwright (dev)

La page de connexion n'offre que Google, inutilisable en dev sans client OAuth. Pour ouvrir une
session dans le navigateur Playwright (ou à la main en dev) :

`scripts/dev-ui.sh` fait tout (~3 s) : API en `AUTH_MODE=mock` + admin Vite (8000/5173, réutilisés
s'ils tournent déjà), migrations, superadmin de dev **au profil complet** (le dialogue « Complétez
votre profil » ne s'ouvre donc plus), base = conteneur postgres de dev (ou `DATABASE_URL`).
`scripts/dev-ui.sh stop` pour arrêter. Puis, sur `/login`, cliquer **« Connexion développeur
(mock) »** (bouton visible uniquement en build de dev, `import.meta.env.DEV`) : il connecte
`dev-admin@etic-insa.com` (superadmin).

Le MCP Playwright tourne en `--isolated` (config utilisateur `~/.claude.json`) : chaque session a
son propre navigateur, plus de « Browser is already in use » entre sessions parallèles — mais aussi
plus de session persistée, se reconnecter (un clic) après chaque redémarrage du MCP.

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
