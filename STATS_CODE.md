# 📊 Statistiques de code — ETIC Members

> Décompte précis réalisé avec [`cloc`](https://github.com/AlDanial/cloc) v2.06, qui sépare le
> **code** réel des **commentaires** et des **lignes vides**. Périmètre : tous les fichiers suivis
> par git. Généré le **2026-09-12**.

---

## En bref

Le projet représente **~64 500 lignes de code**, réparties sur **368 fichiers**. Deux briques
dominent, à l'image de l'architecture (API FastAPI + admin React) :

- 🟦 **Frontend TypeScript** (React/Vite) — le plus gros morceau, ~27 600 lignes.
- 🐍 **Backend Python** (FastAPI) — ~21 400 lignes, avec beaucoup de code documenté.
- 🗂️ **Config & documentation** — ~13 100 lignes (JSON, Markdown, YAML…).

À cela s'ajoutent **~13 600 lignes de commentaires**, signe d'un code plutôt bien documenté
(surtout côté Python, où plus de 25 % des lignes non vides sont des commentaires).

---

## Détail par langage

| Langage | Fichiers | Code | Commentaires | Vides |
|---|---:|---:|---:|---:|
| TypeScript | 170 | 27 597 | 5 175 | 1 645 |
| Python | 163 | 21 381 | 7 764 | 6 221 |
| JSON | 7 | 7 797 | 0 | 4 |
| Markdown | 11 | 4 699 | 0 | 1 438 |
| CSS | 1 | 2 398 | 298 | 424 |
| YAML | 3 | 228 | 209 | 35 |
| Bourne Shell | 4 | 101 | 59 | 22 |
| Dockerfile | 2 | 51 | 39 | 20 |
| JavaScript | 1 | 49 | 22 | 6 |
| SQL | 1 | 41 | 57 | 19 |
| TOML | 1 | 40 | 7 | 6 |
| INI | 1 | 33 | 0 | 9 |
| Mako | 1 | 18 | 0 | 8 |
| HTML | 1 | 14 | 6 | 0 |
| SVG | 1 | 7 | 0 | 0 |
| **Total** | **368** | **64 454** | **13 636** | **9 857** |

> `cloc` regroupe `.ts` et `.tsx` sous « TypeScript ». Le CSS unique (2 398 lignes) correspond
> à la feuille de styles globale de l'admin.

---

## Répartition par écosystème

| Écosystème | Ce qu'il contient | Lignes de code |
|---|---|---:|
| 🟦 Frontend | TypeScript (TS/TSX) + CSS | ~29 995 |
| 🐍 Backend | Python (FastAPI) | ~21 381 |
| 🗂️ Config & doc | JSON, Markdown, YAML, TOML, INI, SQL, shell… | ~13 078 |
| **Total** | | **~64 454** |

Le frontend pèse un peu plus que le backend en volume de code, ce qui est courant pour une
interface d'administration riche (formulaires, tableaux, filtres, gestion des droits).

---

## Régénérer ces chiffres

```bash
cloc $(git ls-files)
```

`cloc` est installé globalement via npm (`npm install -g cloc`) ; à défaut, `npx cloc` fait
l'affaire. La commande ne compte que les fichiers versionnés — les dépendances
(`node_modules`, environnements virtuels, builds) sont donc automatiquement exclues.
