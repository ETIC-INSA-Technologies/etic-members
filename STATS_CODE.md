# 📊 Statistiques de code — ETIC Members

> Décompte précis réalisé avec [`cloc`](https://github.com/AlDanial/cloc) v2.06, qui sépare le
> **code** réel des **commentaires** et des **lignes vides**. Périmètre : tous les fichiers suivis
> par git. Généré le **2026-09-17**.

---

## En bref

Le projet représente **~73 500 lignes de code**, réparties sur **417 fichiers**. Une fois les
tests mis à part :

| | Code effectif | Code de tests | Total |
|---|---:|---:|---:|
| 🐍 **Backend** (Python / FastAPI) | 14 098 | 10 005 | 24 103 |
| 🟦 **Frontend** (TypeScript + CSS / React) | 31 670 | 3 658 | 35 328 |
| 🗂️ **Config & doc** (JSON, Markdown, YAML…) | — | — | 14 028 |
| **Total** | **45 768** | **13 663** | **73 459** |

- Côté **backend**, les tests pèsent **~71 %** du code applicatif : la couverture est dense.
- Côté **frontend**, les tests pèsent **~12 %** du code effectif — **~19 %** si l'on écarte les
  types OpenAPI générés (voir plus bas).

À cela s'ajoutent **~15 200 lignes de commentaires**, signe d'un code plutôt bien documenté
(surtout côté Python, où plus de 26 % des lignes non vides sont des commentaires).

---

## Backend (`backend/`)

Est compté comme **test** tout ce qui se trouve sous `backend/tests/` (y compris `conftest.py`).

| Catégorie | Fichiers | Code | Commentaires | Vides |
|---|---:|---:|---:|---:|
| Python effectif (`app/`, `alembic/`, `seeds/`…) | 139 | 14 098 | 5 511 | 3 774 |
| Python de tests (`tests/`) | 33 | 10 005 | 3 075 | 3 178 |
| **Total Python** | **172** | **24 103** | **8 586** | **6 952** |

---

## Frontend (`admin-frontend/`)

Est compté comme **test** tout fichier `*.test.ts` / `*.test.tsx`, ainsi que les utilitaires de
test de `src/test/` (`setup.ts`, `matchMedia.ts`).

| Catégorie | Fichiers | Code | Commentaires | Vides |
|---|---:|---:|---:|---:|
| TypeScript effectif | 167 | 28 328 | 5 559 | 1 454 |
| &nbsp;&nbsp;↳ dont types générés (`src/types/openapi.gen.ts`) | 1 | 11 901 | 2 980 | 1 |
| &nbsp;&nbsp;↳ dont TypeScript écrit à la main | 166 | 16 427 | 2 579 | 1 453 |
| CSS (`src/index.css`) | 1 | 3 342 | 420 | 610 |
| **Total effectif** | **168** | **31 670** | **5 979** | **2 064** |
| TypeScript de tests | 41 | 3 658 | 223 | 672 |
| **Total frontend** | **209** | **35 328** | **6 202** | **2 736** |

> `cloc` regroupe `.ts` et `.tsx` sous « TypeScript ». `openapi.gen.ts` est produit à partir du
> schéma OpenAPI du backend (`scripts/gen-api.mjs`) : il gonfle le volume sans être du code
> maintenu à la main.

---

## Config & documentation

| Langage | Fichiers | Code | Commentaires | Vides |
|---|---:|---:|---:|---:|
| JSON | 7 | 8 281 | 0 | 4 |
| Markdown | 11 | 5 135 | 0 | 1 467 |
| YAML | 3 | 229 | 218 | 35 |
| Bourne Shell | 4 | 112 | 73 | 25 |
| JavaScript | 2 | 58 | 27 | 6 |
| Dockerfile | 2 | 51 | 39 | 20 |
| SQL | 1 | 41 | 57 | 19 |
| TOML | 1 | 40 | 7 | 6 |
| INI | 1 | 33 | 0 | 9 |
| Mako | 1 | 18 | 0 | 8 |
| HTML | 1 | 15 | 7 | 0 |
| SVG | 2 | 15 | 0 | 0 |
| **Total** | **36** | **14 028** | **428** | **1 599** |

> Le JSON est dominé par deux fichiers générés : `DATABASE.erd.json` (5 190 lignes) et
> `admin-frontend/package-lock.json` (2 989 lignes).

---

## Détail global par langage

| Langage | Fichiers | Code | Commentaires | Vides |
|---|---:|---:|---:|---:|
| TypeScript | 208 | 31 986 | 5 782 | 2 126 |
| Python | 172 | 24 103 | 8 586 | 6 952 |
| JSON | 7 | 8 281 | 0 | 4 |
| Markdown | 11 | 5 135 | 0 | 1 467 |
| CSS | 1 | 3 342 | 420 | 610 |
| YAML | 3 | 229 | 218 | 35 |
| Bourne Shell | 4 | 112 | 73 | 25 |
| JavaScript | 2 | 58 | 27 | 6 |
| Dockerfile | 2 | 51 | 39 | 20 |
| SQL | 1 | 41 | 57 | 19 |
| TOML | 1 | 40 | 7 | 6 |
| INI | 1 | 33 | 0 | 9 |
| Mako | 1 | 18 | 0 | 8 |
| HTML | 1 | 15 | 7 | 0 |
| SVG | 2 | 15 | 0 | 0 |
| **Total** | **417** | **73 459** | **15 216** | **11 287** |

---

## Régénérer ces chiffres

```bash
# Global
cloc $(git ls-files)

# Backend : effectif / tests
cloc $(git ls-files backend | grep -v '^backend/tests/') --include-lang=Python
cloc $(git ls-files backend/tests)

# Frontend : effectif / tests
cloc $(git ls-files admin-frontend | grep -vE '\.test\.tsx?$|^admin-frontend/src/test/') --include-lang=TypeScript,CSS
cloc $(git ls-files admin-frontend/src | grep -E '\.test\.tsx?$|^admin-frontend/src/test/')
```

`cloc` est installé globalement via npm (`npm install -g cloc`) ; à défaut, `npx cloc` fait
l'affaire. Les commandes ne comptent que les fichiers versionnés — les dépendances
(`node_modules`, environnements virtuels, builds) sont donc automatiquement exclues.
