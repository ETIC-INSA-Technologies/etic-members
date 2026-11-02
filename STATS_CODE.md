# 📊 Statistiques de code — ETIC Members

> Décompte précis réalisé avec [`cloc`](https://github.com/AlDanial/cloc) v2.10, qui sépare le
> **code** réel des **commentaires** et des **lignes vides**. Périmètre : les fichiers suivis par
> git et les nouveaux fichiers pas encore commités, **sauf tout ce qu'un `.gitignore` écarte** (même
> un fichier déjà suivi). Généré le **2026-11-02**.

---

## En bref

Le projet représente **~79 500 lignes de code**, réparties sur **417 fichiers**. Une fois les
tests mis à part :

| | Code effectif | Code de tests | Total |
|---|---:|---:|---:|
| 🐍 **Backend** (Python / FastAPI) | 15 308 | 11 120 | 26 428 |
| 🟦 **Frontend** (TypeScript + CSS / React) | 28 506 | 7 862 | 36 368 |
| 🗂️ **Config & doc** (JSON, Markdown, YAML…) | — | — | 16 699 |
| **Total** | **43 814** | **18 982** | **79 495** |

- Côté **backend**, les tests pèsent **~73 %** du code applicatif : la couverture est dense.
- Côté **frontend**, les tests pèsent **~28 %** du code effectif — **~50 %** si l'on écarte les
  types OpenAPI générés (voir plus bas).

À cela s'ajoutent **~17 000 lignes de commentaires**, signe d'un code plutôt bien documenté
(surtout côté Python, où 27 % des lignes non vides sont des commentaires).

---

## Backend (`backend/`)

Est compté comme **test** tout ce qui se trouve sous `backend/tests/` (y compris `conftest.py`).

| Catégorie | Fichiers | Code | Commentaires | Vides |
|---|---:|---:|---:|---:|
| Python effectif (`app/`, `alembic/`, `seeds/`…) | 141 | 15 308 | 6 016 | 4 036 |
| Python de tests (`tests/`) | 36 | 11 120 | 3 753 | 3 531 |
| **Total Python** | **177** | **26 428** | **9 769** | **7 567** |

---

## Frontend (`admin-frontend/`)

Est compté comme **test** tout fichier `*.test.ts` / `*.test.tsx`, ainsi que les utilitaires de
test de `src/test/` (`setup.ts`, `matchMedia.ts`).

| Catégorie | Fichiers | Code | Commentaires | Vides |
|---|---:|---:|---:|---:|
| TypeScript effectif | 134 | 28 486 | 5 897 | 1 332 |
| &nbsp;&nbsp;↳ dont types générés (`src/types/openapi.gen.ts`) | 1 | 12 624 | 3 206 | 1 |
| &nbsp;&nbsp;↳ dont TypeScript écrit à la main | 133 | 15 862 | 2 691 | 1 331 |
| CSS (`src/tailwind.css`) | 1 | 20 | 16 | 2 |
| **Total effectif** | **135** | **28 506** | **5 913** | **1 334** |
| TypeScript de tests | 57 | 7 862 | 302 | 1 026 |
| **Total frontend** | **192** | **36 368** | **6 215** | **2 360** |

> `cloc` regroupe `.ts` et `.tsx` sous « TypeScript ». `openapi.gen.ts` est produit à partir du
> schéma OpenAPI du backend (`scripts/gen-api.mjs`) : il gonfle le volume sans être du code
> maintenu à la main.

---

## Config & documentation

| Langage | Fichiers | Code | Commentaires | Vides |
|---|---:|---:|---:|---:|
| JSON | 8 | 8 942 | 0 | 4 |
| Markdown | 11 | 5 582 | 0 | 1 516 |
| Bourne Shell | 13 | 1 534 | 535 | 166 |
| YAML | 4 | 349 | 306 | 46 |
| Dockerfile | 3 | 67 | 76 | 25 |
| JavaScript | 1 | 49 | 22 | 6 |
| TOML | 1 | 43 | 16 | 6 |
| SQL | 1 | 41 | 57 | 19 |
| INI | 1 | 33 | 0 | 9 |
| SVG | 3 | 26 | 0 | 0 |
| Mako | 1 | 18 | 0 | 8 |
| HTML | 1 | 15 | 8 | 0 |
| **Total** | **48** | **16 699** | **1 020** | **1 805** |

> Le JSON est dominé par deux fichiers générés : `DATABASE.erd.json` (5 211 lignes) et
> `admin-frontend/package-lock.json` (3 597 lignes).

---

## Détail global par langage

| Langage | Fichiers | Code | Commentaires | Vides |
|---|---:|---:|---:|---:|
| TypeScript | 191 | 36 348 | 6 199 | 2 358 |
| Python | 177 | 26 428 | 9 769 | 7 567 |
| JSON | 8 | 8 942 | 0 | 4 |
| Markdown | 11 | 5 582 | 0 | 1 516 |
| Bourne Shell | 13 | 1 534 | 535 | 166 |
| YAML | 4 | 349 | 306 | 46 |
| Dockerfile | 3 | 67 | 76 | 25 |
| JavaScript | 1 | 49 | 22 | 6 |
| TOML | 1 | 43 | 16 | 6 |
| SQL | 1 | 41 | 57 | 19 |
| INI | 1 | 33 | 0 | 9 |
| SVG | 3 | 26 | 0 | 0 |
| CSS | 1 | 20 | 16 | 2 |
| Mako | 1 | 18 | 0 | 8 |
| HTML | 1 | 15 | 8 | 0 |
| **Total** | **417** | **79 495** | **17 004** | **11 732** |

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
