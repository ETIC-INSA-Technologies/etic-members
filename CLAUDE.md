# ETIC Members

Gestion des membres et RBAC de l'association ETIC : API FastAPI (`backend/`) + admin React/Vite (`admin-frontend/`). Détails dans `ARCHITECTURE.md` et `DATABASE.md` — à lire au besoin seulement.

## Tests et vérifications

Backend (depuis `backend/`) :
- En itération, lancer uniquement le(s) fichier(s) concerné(s) : `python -m pytest -q tests/test_members.py` (~2 s).
- Suite complète en fin de tâche : `python -m pytest -q` (~8 s). `-n auto` (xdist) n'apporte plus rien, inutile.
- Lint : `ruff check app tests`.

Frontend (depuis `admin-frontend/`) :
- Tests : `npm test` (~3 s). Lint : `npm run lint`. Typecheck : `npx tsc -b`.
