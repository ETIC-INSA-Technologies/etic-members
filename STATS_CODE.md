# 📊 Statistiques de code — ETIC Members

> Décompte précis réalisé avec [`cloc`](https://github.com/AlDanial/cloc) v2.06, qui sépare le
> **code** réel des **commentaires** et des **lignes vides**. Périmètre : tous les fichiers suivis
> par git. Généré le **2026-07-23**.

---

## En bref

Le projet représente **~57 700 lignes de code**, réparties sur **334 fichiers**. Deux briques
dominent, à l'image de l'architecture (API FastAPI + admin React) :

- 🟦 **Frontend TypeScript** (React/Vite) — le plus gros morceau, ~28 000 lignes.
- 🐍 **Backend Python** (FastAPI) — ~17 200 lignes, avec beaucoup de code documenté.
- 🗂️ **Config & documentation** — ~11 800 lignes (JSON, Markdown, YAML…).

À cela s'ajoutent **~12 500 lignes de commentaires**, signe d'un code plutôt bien documenté
(surtout côté Python, où près de 30 % des lignes non vides sont des commentaires).

---

## Détail par langage

| Langage | Fichiers | Code | Commentaires | Vides |
|---|---:|---:|---:|---:|
| TypeScript | 158 | 25 927 | 4 720 | 1 488 |
| Python | 144 | 17 216 | 7 058 | 5 231 |
| JSON | 7 | 7 753 | 0 | 4 |
| Markdown | 8 | 3 628 | 0 | 1 230 |
| CSS | 1 | 2 127 | 244 | 372 |
| Bourne Shell | 5 | 527 | 234 | 92 |
| YAML | 3 | 262 | 174 | 36 |
| Dockerfile | 2 | 51 | 41 | 20 |
| JavaScript | 1 | 49 | 22 | 6 |
| TOML | 1 | 39 | 5 | 6 |
| INI | 1 | 33 | 0 | 9 |
| Mako | 1 | 18 | 0 | 8 |
| HTML | 1 | 14 | 6 | 0 |
| SVG | 1 | 7 | 0 | 0 |
| **Total** | **334** | **57 651** | **12 504** | **8 502** |

> `cloc` regroupe `.ts` et `.tsx` sous « TypeScript ». Le CSS unique (2 127 lignes) correspond
> à la feuille de styles globale de l'admin.

---

## Répartition par écosystème

| Écosystème | Ce qu'il contient | Lignes de code |
|---|---|---:|
| 🟦 Frontend | TypeScript (TS/TSX) + CSS | ~28 054 |
| 🐍 Backend | Python (FastAPI) | ~17 216 |
| 🗂️ Config & doc | JSON, Markdown, YAML, TOML, INI, shell… | ~11 800 |
| **Total** | | **~57 651** |

Le frontend pèse un peu plus que le backend en volume de code, ce qui est courant pour une
interface d'administration riche (formulaires, tableaux, filtres, gestion des droits).

---

## Régénérer ces chiffres

```bash
cloc $(git ls-files)
```

`cloc` est installé globalement via npm (`npm install -g cloc`). La commande ne compte que les
fichiers versionnés — les dépendances (`node_modules`, environnements virtuels, builds) sont
donc automatiquement exclues.
