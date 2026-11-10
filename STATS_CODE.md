# 📊 Statistiques de code — ETIC Members

> Décompte précis réalisé avec [`cloc`](https://github.com/AlDanial/cloc) v2.10, qui sépare le
> **code** réel des **commentaires** et des **lignes vides**. Périmètre : les fichiers suivis par
> git et les nouveaux fichiers pas encore commités, **sauf tout ce qu'un `.gitignore` écarte** (même
> un fichier déjà suivi). Généré le **2026-11-10**.

---

## En bref

Le projet représente **~81 800 lignes de code**, réparties sur **432 fichiers**. Une fois les
tests mis à part :

| | Code effectif | Code de tests | Total |
|---|---:|---:|---:|
| 🐍 **Backend** (Python / FastAPI) | 15 372 | 11 196 | 26 568 |
| 🟦 **Frontend** (TypeScript + CSS / React) | 29 915 | 8 272 | 38 187 |
| 🗂️ **Config & doc** (JSON, Markdown, YAML…) | — | — | 17 094 |
| **Total** | **45 287** | **19 468** | **81 849** |

- Côté **backend**, les tests pèsent **~73 %** du code applicatif : la couverture est dense.
- Côté **frontend**, les tests pèsent **~28 %** du code effectif — **~48 %** si l'on écarte les
  types OpenAPI générés (voir plus bas).

À cela s'ajoutent **~17 400 lignes de commentaires**, signe d'un code plutôt bien documenté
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
| TypeScript effectif | 149 | 29 895 | 6 228 | 1 446 |
| &nbsp;&nbsp;↳ dont types générés (`src/types/openapi.gen.ts`) | 1 | 12 743 | 3 234 | 1 |
| &nbsp;&nbsp;↳ dont TypeScript écrit à la main | 148 | 17 152 | 2 994 | 1 445 |
| CSS (`src/tailwind.css`) | 1 | 20 | 16 | 2 |
| **Total effectif** | **150** | **29 915** | **6 244** | **1 448** |
| TypeScript de tests | 56 | 8 272 | 330 | 1 066 |
| **Total frontend** | **206** | **38 187** | **6 574** | **2 514** |

> `cloc` regroupe `.ts` et `.tsx` sous « TypeScript ». `openapi.gen.ts` est produit à partir du
> schéma OpenAPI du backend (`scripts/gen-api.mjs`) : il gonfle le volume sans être du code
> maintenu à la main.

---

## Config & documentation

| Langage | Fichiers | Code | Commentaires | Vides |
|---|---:|---:|---:|---:|
| JSON | 8 | 9 312 | 0 | 4 |
| Markdown | 11 | 5 582 | 0 | 1 516 |
| Bourne Shell | 13 | 1 563 | 550 | 167 |
| YAML | 4 | 349 | 306 | 46 |
| Dockerfile | 3 | 67 | 76 | 25 |
| JavaScript | 1 | 49 | 22 | 6 |
| TOML | 1 | 43 | 16 | 6 |
| SQL | 1 | 41 | 57 | 19 |
| INI | 1 | 33 | 0 | 9 |
| SVG | 2 | 22 | 0 | 0 |
| Mako | 1 | 18 | 0 | 8 |
| HTML | 1 | 15 | 8 | 0 |
| **Total** | **47** | **17 094** | **1 035** | **1 806** |

> Le JSON est dominé par deux fichiers générés : `DATABASE.erd.json` (5 211 lignes) et
> `admin-frontend/package-lock.json` (3 965 lignes).

---

## Détail global par langage

| Langage | Fichiers | Code | Commentaires | Vides |
|---|---:|---:|---:|---:|
| TypeScript | 205 | 38 167 | 6 558 | 2 512 |
| Python | 179 | 26 568 | 9 838 | 7 628 |
| JSON | 8 | 9 312 | 0 | 4 |
| Markdown | 11 | 5 582 | 0 | 1 516 |
| Bourne Shell | 13 | 1 563 | 550 | 167 |
| YAML | 4 | 349 | 306 | 46 |
| Dockerfile | 3 | 67 | 76 | 25 |
| JavaScript | 1 | 49 | 22 | 6 |
| TOML | 1 | 43 | 16 | 6 |
| SQL | 1 | 41 | 57 | 19 |
| INI | 1 | 33 | 0 | 9 |
| SVG | 2 | 22 | 0 | 0 |
| CSS | 1 | 20 | 16 | 2 |
| Mako | 1 | 18 | 0 | 8 |
| HTML | 1 | 15 | 8 | 0 |
| **Total** | **432** | **81 849** | **17 447** | **11 948** |

---

## Régénérer ces chiffres

```bash
# Fichiers suivis + nouveaux fichiers non ignorés, MOINS les fichiers suivis qu'un .gitignore
# écarte (git ls-files -c les garde sinon : un motif ajouté après coup ne les sort pas du dépôt)
F() { comm -23 <(git ls-files -co --exclude-standard "$@" | sort) \
               <(git ls-files -ci --exclude-standard "$@" | sort); }
CLOC() { npx --yes cloc --quiet --hide-rate "$@"; }

# Global
CLOC --list-file=<(F)

# Backend : effectif / tests
CLOC --list-file=<(F backend | grep -v '^backend/tests/') --include-lang=Python
CLOC --list-file=<(F backend/tests)

# Frontend : effectif / tests
CLOC --list-file=<(F admin-frontend | grep -vE '\.test\.tsx?$|^admin-frontend/src/test/') --include-lang=TypeScript,CSS
CLOC --list-file=<(F admin-frontend/src | grep -E '\.test\.tsx?$|^admin-frontend/src/test/')
```

`npx cloc` suffit (ou `npm install -g cloc` puis `cloc` directement). Tout ce que les `.gitignore`
(racine et `admin-frontend/`) écartent est exclu : dépendances (`node_modules`, environnements
virtuels), caches, builds, export OpenAPI de `docs/`, sorties Playwright, logs — y compris un
fichier qui aurait été commité avant d'être ignoré. Pour vérifier qu'aucun fichier suivi n'est
ignoré par erreur (motif trop large) : `git ls-files -ci --exclude-standard` doit être vide.
