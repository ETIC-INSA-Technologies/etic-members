# 📊 Statistiques de code — ETIC Members

> Décompte précis réalisé avec [`cloc`](https://github.com/AlDanial/cloc) v2.10, qui sépare le
> **code** réel des **commentaires** et des **lignes vides**. Périmètre : les fichiers suivis par
> git et les nouveaux fichiers pas encore commités, **sauf tout ce qu'un `.gitignore` écarte** (même
> un fichier déjà suivi), **et sauf les fichiers que personne n'écrit** : verrous de dépendances
> (`package-lock.json`, `uv.lock`) et fichiers générés (`admin-frontend/src/types/openapi.gen.ts`,
> `DATABASE.erd.json`). Généré le **2026-11-10**.

---

## En bref

Le projet représente **~59 900 lignes de code**, réparties sur **429 fichiers**. Une fois les
tests mis à part :

| | Code effectif | Code de tests | Total |
|---|---:|---:|---:|
| 🐍 **Backend** (Python / FastAPI) | 15 372 | 11 196 | 26 568 |
| 🟦 **Frontend** (TypeScript + CSS / React) | 17 172 | 8 272 | 25 444 |
| 🗂️ **Config & doc** (Markdown, Shell, YAML…) | — | — | 7 921 |
| **Total** | **32 544** | **19 468** | **59 933** |

- Côté **backend**, les tests pèsent **~73 %** du code applicatif : la couverture est dense.
- Côté **frontend**, les tests pèsent **~48 %** du code effectif.

À cela s'ajoutent **~14 200 lignes de commentaires**, signe d'un code plutôt bien documenté
(surtout côté Python, où 27 % des lignes non vides sont des commentaires).

---

## Backend (`backend/`)

Est compté comme **test** tout ce qui se trouve sous `backend/tests/` (y compris `conftest.py`).

| Catégorie | Fichiers | Code | Commentaires | Vides |
|---|---:|---:|---:|---:|
| Python effectif (`app/`, `alembic/`, `seeds/`…) | 142 | 15 372 | 6 076 | 4 068 |
| Python de tests (`tests/`) | 37 | 11 196 | 3 762 | 3 560 |
| **Total Python** | **179** | **26 568** | **9 838** | **7 628** |

---

## Frontend (`admin-frontend/`)

Est compté comme **test** tout fichier `*.test.ts` / `*.test.tsx`, ainsi que les utilitaires de
test de `src/test/` (`setup.ts` ; la doublure `matchMedia` vient désormais de `@etic-insa/ui/test`).

| Catégorie | Fichiers | Code | Commentaires | Vides |
|---|---:|---:|---:|---:|
| TypeScript effectif | 148 | 17 152 | 2 994 | 1 445 |
| CSS (`src/tailwind.css`) | 1 | 20 | 16 | 2 |
| **Total effectif** | **149** | **17 172** | **3 010** | **1 447** |
| TypeScript de tests | 56 | 8 272 | 330 | 1 066 |
| **Total frontend** | **205** | **25 444** | **3 340** | **2 513** |

> `cloc` regroupe `.ts` et `.tsx` sous « TypeScript ». Les types `src/types/openapi.gen.ts`
> (12 743 lignes de code), produits à partir du schéma OpenAPI du backend (`scripts/gen-api.mjs`),
> ne sont pas comptés : ils gonfleraient le volume sans être du code maintenu à la main.

---

## Config & documentation

| Langage | Fichiers | Code | Commentaires | Vides |
|---|---:|---:|---:|---:|
| Markdown | 11 | 5 586 | 0 | 1 517 |
| Bourne Shell | 13 | 1 563 | 550 | 167 |
| YAML | 4 | 349 | 306 | 46 |
| JSON | 6 | 135 | 0 | 4 |
| Dockerfile | 3 | 67 | 76 | 25 |
| JavaScript | 1 | 49 | 22 | 6 |
| TOML | 1 | 43 | 16 | 6 |
| SQL | 1 | 41 | 57 | 19 |
| INI | 1 | 33 | 0 | 9 |
| SVG | 2 | 22 | 0 | 0 |
| Mako | 1 | 18 | 0 | 8 |
| HTML | 1 | 15 | 8 | 0 |
| **Total** | **45** | **7 921** | **1 035** | **1 807** |

> Ne sont pas comptés les deux fichiers JSON générés : `DATABASE.erd.json` (5 211 lignes) et
> `admin-frontend/package-lock.json` (3 965 lignes). Le JSON restant, ce sont les manifestes
> (`package.json`, `tsconfig`).

---

## Détail global par langage

| Langage | Fichiers | Code | Commentaires | Vides |
|---|---:|---:|---:|---:|
| Python | 179 | 26 568 | 9 838 | 7 628 |
| TypeScript | 204 | 25 424 | 3 324 | 2 511 |
| Markdown | 11 | 5 586 | 0 | 1 517 |
| Bourne Shell | 13 | 1 563 | 550 | 167 |
| YAML | 4 | 349 | 306 | 46 |
| JSON | 6 | 135 | 0 | 4 |
| Dockerfile | 3 | 67 | 76 | 25 |
| JavaScript | 1 | 49 | 22 | 6 |
| TOML | 1 | 43 | 16 | 6 |
| SQL | 1 | 41 | 57 | 19 |
| INI | 1 | 33 | 0 | 9 |
| SVG | 2 | 22 | 0 | 0 |
| CSS | 1 | 20 | 16 | 2 |
| Mako | 1 | 18 | 0 | 8 |
| HTML | 1 | 15 | 8 | 0 |
| **Total** | **429** | **59 933** | **14 213** | **11 948** |

---

## Régénérer ces chiffres

```bash
# Fichiers suivis + nouveaux fichiers non ignorés, MOINS les fichiers suivis qu'un .gitignore
# écarte (git ls-files -c les garde sinon : un motif ajouté après coup ne les sort pas du dépôt),
# MOINS les verrous de dépendances et les fichiers générés
EXCLUS='(^|/)package-lock\.json$|\.lock$|openapi\.gen\.ts$|(^|/)DATABASE\.erd\.json$'
F() { comm -23 <(git ls-files -co --exclude-standard "$@" | sort) \
               <(git ls-files -ci --exclude-standard "$@" | sort) | grep -vE "$EXCLUS"; }
CLOC() { npx --yes cloc --quiet --hide-rate "$@"; }

# Global
CLOC --list-file=<(F)

# Backend : effectif / tests
CLOC --list-file=<(F backend | grep -v '^backend/tests/') --include-lang=Python
CLOC --list-file=<(F backend/tests) --include-lang=Python

# Frontend : effectif / tests
CLOC --list-file=<(F admin-frontend | grep -vE '\.test\.tsx?$|^admin-frontend/src/test/') --include-lang=TypeScript,CSS
CLOC --list-file=<(F admin-frontend/src | grep -E '\.test\.tsx?$|^admin-frontend/src/test/')

# Config & doc : tout le reste
CLOC --list-file=<(F | grep -vE '^backend/.*\.py$|^admin-frontend/.*\.(tsx?|css)$')
```

`npx cloc` suffit (ou `npm install -g cloc` puis `cloc` directement). Tout ce que les `.gitignore`
(racine et `admin-frontend/`) écartent est exclu : dépendances (`node_modules`, environnements
virtuels), caches, builds, export OpenAPI de `docs/`, sorties Playwright, logs — y compris un
fichier qui aurait été commité avant d'être ignoré. Pour vérifier qu'aucun fichier suivi n'est
ignoré par erreur (motif trop large) : `git ls-files -ci --exclude-standard` doit être vide.
