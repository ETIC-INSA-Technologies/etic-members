# 📊 Statistiques de code — ETIC Members

> Décompte précis réalisé avec [`cloc`](https://github.com/AlDanial/cloc) v2.06, qui sépare le
> **code** réel des **commentaires** et des **lignes vides**. Périmètre : tous les fichiers suivis
> par git, plus les nouveaux fichiers non ignorés pas encore commités. Généré le **2026-10-12**.

---

## En bref

Le projet représente **~74 500 lignes de code**, réparties sur **423 fichiers**. Une fois les
tests mis à part :

| | Code effectif | Code de tests | Total |
|---|---:|---:|---:|
| 🐍 **Backend** (Python / FastAPI) | 14 299 | 10 138 | 24 437 |
| 🟦 **Frontend** (TypeScript + CSS / React) | 32 132 | 3 895 | 36 027 |
| 🗂️ **Config & doc** (JSON, Markdown, YAML…) | — | — | 14 079 |
| **Total** | **46 431** | **14 033** | **74 543** |

- Côté **backend**, les tests pèsent **~71 %** du code applicatif : la couverture est dense.
- Côté **frontend**, les tests pèsent **~12 %** du code effectif — **~19 %** si l'on écarte les
  types OpenAPI générés (voir plus bas).

À cela s'ajoutent **~15 600 lignes de commentaires**, signe d'un code plutôt bien documenté
(surtout côté Python, où plus de 26 % des lignes non vides sont des commentaires).

---

## Backend (`backend/`)

Est compté comme **test** tout ce qui se trouve sous `backend/tests/` (y compris `conftest.py`).

| Catégorie | Fichiers | Code | Commentaires | Vides |
|---|---:|---:|---:|---:|
| Python effectif (`app/`, `alembic/`, `seeds/`…) | 140 | 14 299 | 5 634 | 3 809 |
| Python de tests (`tests/`) | 34 | 10 138 | 3 192 | 3 244 |
| **Total Python** | **174** | **24 437** | **8 826** | **7 053** |

---

## Frontend (`admin-frontend/`)

Est compté comme **test** tout fichier `*.test.ts` / `*.test.tsx`, ainsi que les utilitaires de
test de `src/test/` (`setup.ts`, `matchMedia.ts`).

| Catégorie | Fichiers | Code | Commentaires | Vides |
|---|---:|---:|---:|---:|
| TypeScript effectif | 168 | 28 683 | 5 693 | 1 475 |
| &nbsp;&nbsp;↳ dont types générés (`src/types/openapi.gen.ts`) | 1 | 11 914 | 2 995 | 1 |
| &nbsp;&nbsp;↳ dont TypeScript écrit à la main | 167 | 16 769 | 2 698 | 1 474 |
| CSS (`src/index.css`) | 1 | 3 449 | 452 | 633 |
| **Total effectif** | **169** | **32 132** | **6 145** | **2 108** |
| TypeScript de tests | 44 | 3 895 | 239 | 716 |
| **Total frontend** | **213** | **36 027** | **6 384** | **2 824** |

> `cloc` regroupe `.ts` et `.tsx` sous « TypeScript ». `openapi.gen.ts` est produit à partir du
> schéma OpenAPI du backend (`scripts/gen-api.mjs`) : il gonfle le volume sans être du code
> maintenu à la main.

---

## Config & documentation

| Langage | Fichiers | Code | Commentaires | Vides |
|---|---:|---:|---:|---:|
| JSON | 7 | 8 265 | 0 | 4 |
| Markdown | 11 | 5 201 | 0 | 1 480 |
| YAML | 3 | 213 | 210 | 29 |
| Bourne Shell | 4 | 127 | 76 | 26 |
| JavaScript | 2 | 58 | 27 | 6 |
| Dockerfile | 2 | 51 | 39 | 20 |
| TOML | 1 | 42 | 16 | 6 |
| SQL | 1 | 41 | 57 | 19 |
| INI | 1 | 33 | 0 | 9 |
| Mako | 1 | 18 | 0 | 8 |
| HTML | 1 | 15 | 7 | 0 |
| SVG | 2 | 15 | 0 | 0 |
| **Total** | **36** | **14 079** | **432** | **1 607** |

> Le JSON est dominé par deux fichiers générés : `DATABASE.erd.json` (5 189 lignes) et
> `admin-frontend/package-lock.json` (2 973 lignes).

---

## Détail global par langage

| Langage | Fichiers | Code | Commentaires | Vides |
|---|---:|---:|---:|---:|
| TypeScript | 212 | 32 578 | 5 932 | 2 191 |
| Python | 174 | 24 437 | 8 826 | 7 053 |
| JSON | 7 | 8 265 | 0 | 4 |
| Markdown | 11 | 5 201 | 0 | 1 480 |
| CSS | 1 | 3 449 | 452 | 633 |
| YAML | 3 | 213 | 210 | 29 |
| Bourne Shell | 4 | 127 | 76 | 26 |
| JavaScript | 2 | 58 | 27 | 6 |
| Dockerfile | 2 | 51 | 39 | 20 |
| TOML | 1 | 42 | 16 | 6 |
| SQL | 1 | 41 | 57 | 19 |
| INI | 1 | 33 | 0 | 9 |
| Mako | 1 | 18 | 0 | 8 |
| HTML | 1 | 15 | 7 | 0 |
| SVG | 2 | 15 | 0 | 0 |
| **Total** | **423** | **74 543** | **15 642** | **11 484** |

---

## Régénérer ces chiffres

```bash
# Fichiers suivis + nouveaux fichiers non ignorés (identique à `git ls-files` une fois tout commité)
F() { git ls-files -co --exclude-standard "$@"; }

# Global
cloc $(F)

# Backend : effectif / tests
cloc $(F backend | grep -v '^backend/tests/') --include-lang=Python
cloc $(F backend/tests)

# Frontend : effectif / tests
cloc $(F admin-frontend | grep -vE '\.test\.tsx?$|^admin-frontend/src/test/') --include-lang=TypeScript,CSS
cloc $(F admin-frontend/src | grep -E '\.test\.tsx?$|^admin-frontend/src/test/')
```

`cloc` est installé globalement via npm (`npm install -g cloc`) ; à défaut, `npx cloc` fait
l'affaire. Les commandes ne comptent que les fichiers versionnés ou à versionner : tout ce que
`.gitignore` écarte — dépendances (`node_modules`, environnements virtuels), builds, export
OpenAPI de `docs/` — est donc automatiquement exclu.
