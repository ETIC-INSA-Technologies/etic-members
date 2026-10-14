# 📊 Statistiques de code — ETIC Members

> Décompte précis réalisé avec [`cloc`](https://github.com/AlDanial/cloc) v2.06, qui sépare le
> **code** réel des **commentaires** et des **lignes vides**. Périmètre : les fichiers suivis par
> git et les nouveaux fichiers pas encore commités, **sauf tout ce qu'un `.gitignore` écarte** (même
> un fichier déjà suivi). Généré le **2026-10-14**.

---

## En bref

Le projet représente **~75 200 lignes de code**, réparties sur **424 fichiers**. Une fois les
tests mis à part :

| | Code effectif | Code de tests | Total |
|---|---:|---:|---:|
| 🐍 **Backend** (Python / FastAPI) | 14 357 | 10 302 | 24 659 |
| 🟦 **Frontend** (TypeScript + CSS / React) | 32 432 | 3 997 | 36 429 |
| 🗂️ **Config & doc** (JSON, Markdown, YAML…) | — | — | 14 104 |
| **Total** | **46 789** | **14 299** | **75 192** |

- Côté **backend**, les tests pèsent **~72 %** du code applicatif : la couverture est dense.
- Côté **frontend**, les tests pèsent **~12 %** du code effectif — **~19 %** si l'on écarte les
  types OpenAPI générés (voir plus bas).

À cela s'ajoutent **~15 900 lignes de commentaires**, signe d'un code plutôt bien documenté
(surtout côté Python, où plus de 26 % des lignes non vides sont des commentaires).

---

## Backend (`backend/`)

Est compté comme **test** tout ce qui se trouve sous `backend/tests/` (y compris `conftest.py`).

| Catégorie | Fichiers | Code | Commentaires | Vides |
|---|---:|---:|---:|---:|
| Python effectif (`app/`, `alembic/`, `seeds/`…) | 140 | 14 357 | 5 680 | 3 817 |
| Python de tests (`tests/`) | 34 | 10 302 | 3 285 | 3 284 |
| **Total Python** | **174** | **24 659** | **8 965** | **7 101** |

---

## Frontend (`admin-frontend/`)

Est compté comme **test** tout fichier `*.test.ts` / `*.test.tsx`, ainsi que les utilitaires de
test de `src/test/` (`setup.ts`, `matchMedia.ts`).

| Catégorie | Fichiers | Code | Commentaires | Vides |
|---|---:|---:|---:|---:|
| TypeScript effectif | 168 | 28 961 | 5 817 | 1 487 |
| &nbsp;&nbsp;↳ dont types générés (`src/types/openapi.gen.ts`) | 1 | 11 915 | 2 996 | 1 |
| &nbsp;&nbsp;↳ dont TypeScript écrit à la main | 167 | 17 046 | 2 821 | 1 486 |
| CSS (`src/index.css`) | 1 | 3 471 | 461 | 638 |
| **Total effectif** | **169** | **32 432** | **6 278** | **2 125** |
| TypeScript de tests | 44 | 3 997 | 253 | 736 |
| **Total frontend** | **213** | **36 429** | **6 531** | **2 861** |

> `cloc` regroupe `.ts` et `.tsx` sous « TypeScript ». `openapi.gen.ts` est produit à partir du
> schéma OpenAPI du backend (`scripts/gen-api.mjs`) : il gonfle le volume sans être du code
> maintenu à la main.

---

## Config & documentation

| Langage | Fichiers | Code | Commentaires | Vides |
|---|---:|---:|---:|---:|
| JSON | 7 | 8 141 | 0 | 4 |
| Markdown | 11 | 5 227 | 0 | 1 484 |
| YAML | 3 | 213 | 210 | 29 |
| Bourne Shell | 5 | 250 | 97 | 37 |
| JavaScript | 2 | 58 | 27 | 6 |
| Dockerfile | 2 | 51 | 39 | 20 |
| TOML | 1 | 42 | 16 | 6 |
| SQL | 1 | 41 | 57 | 19 |
| INI | 1 | 33 | 0 | 9 |
| Mako | 1 | 18 | 0 | 8 |
| HTML | 1 | 15 | 7 | 0 |
| SVG | 2 | 15 | 0 | 0 |
| **Total** | **37** | **14 104** | **453** | **1 622** |

> Le JSON est dominé par deux fichiers générés : `DATABASE.erd.json` (5 189 lignes) et
> `admin-frontend/package-lock.json` (2 849 lignes).

---

## Détail global par langage

| Langage | Fichiers | Code | Commentaires | Vides |
|---|---:|---:|---:|---:|
| TypeScript | 212 | 32 958 | 6 070 | 2 223 |
| Python | 174 | 24 659 | 8 965 | 7 101 |
| JSON | 7 | 8 141 | 0 | 4 |
| Markdown | 11 | 5 227 | 0 | 1 484 |
| CSS | 1 | 3 471 | 461 | 638 |
| YAML | 3 | 213 | 210 | 29 |
| Bourne Shell | 5 | 250 | 97 | 37 |
| JavaScript | 2 | 58 | 27 | 6 |
| Dockerfile | 2 | 51 | 39 | 20 |
| TOML | 1 | 42 | 16 | 6 |
| SQL | 1 | 41 | 57 | 19 |
| INI | 1 | 33 | 0 | 9 |
| Mako | 1 | 18 | 0 | 8 |
| HTML | 1 | 15 | 7 | 0 |
| SVG | 2 | 15 | 0 | 0 |
| **Total** | **424** | **75 192** | **15 949** | **11 584** |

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
