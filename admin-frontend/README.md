# ETIC Members — interface d'administration

Application monopage React + TypeScript + Vite : l'interface d'administration décrite dans
`CAHIER_DES_CHARGES.md` §17.1, construite sur le contrat d'API de `../ARCHITECTURE.md`. Ce
répertoire est autonome : il n'importe rien de `../backend`. Le contrat d'API typé
(`src/types/openapi.gen.ts`) est généré depuis le backend et versionné.

Pour lancer l'ensemble (API + admin) en local, voir le [README racine](../README.md#lancer-en-local)
(`scripts/dev-ui.sh`).

## Stack

- React 19 + TypeScript, build Vite.
- React Router (routage client, y compris le retour OAuth).
- TanStack Query (lecture, cache, mutations).
- Interface : Tailwind CSS 4 et `@etic-insa/ui` (composants shadcn/Base UI communs aux outils
  ETIC : coquille, tableaux, formulaires, dialogues ; thème et police Geist).
  - Les pages s'écrivent avec ces composants et des utilitaires Tailwind, sans CSS propre.
  - `src/tailwind.css`, feuille unique, ne porte que ce qui est propre à Members (accent, violet
    du super administrateur) ; un défaut de la bibliothèque se corrige dans etic-packages.
  - Thème sombre : classe `dark` sur `<html>`, posée par `useThemeApplique` d'`@etic-insa/ui`
    (dans `AuthContext`) et, avant le premier rendu, par son `theme-boot.js`, copié dans
    `public/` par `npm run theme-boot` (`predev`, `prebuild`).
  - Mobile : variantes Tailwind ; `useIsMobile` d'`@etic-insa/ui` seulement quand la structure
    diffère.
- Aucun secret dans le code : les seules valeurs de build sont la configuration publique `VITE_*`
  (URL de l'API, client OAuth Google), jamais un secret client.

## Démarrer (dev)

```bash
cd admin-frontend
npm install
npm run dev        # http://localhost:5173
```

Node **24** (celui de la CI, `nvm install 24`). Le minimum imposé par Vite est 20.19+ ou 22.12+ ;
l'image Docker construit en Node 22.

L'application appelle `http://localhost:8000/api/v1` par défaut. Pour changer, copier
`.env.example` en `.env` :

| Variable | Rôle | Défaut |
|---|---|---|
| `VITE_API_BASE_URL` | URL de base de l'API centrale, `/api/v1` compris | `http://localhost:8000/api/v1` |
| `VITE_GOOGLE_CLIENT_ID` | client OAuth 2.0 Google de type **Web**, pour le bouton de connexion | vide : le bouton Google échoue au clic |

Vite lit ces valeurs au build (`import.meta.env.*`). Une image Docker déjà construite peut aussi
être reconfigurée **au démarrage du conteneur**, sans rebuild (voir « Docker »).

## Vérifications

```bash
npm test                 # vitest (~3 s)
npm run lint             # oxlint
npx tsc -b               # typecheck
npm run gen:api          # si l'API backend a changé : committer src/types/openapi.gen.ts
npm audit --omit=dev --audit-level=high   # si une dépendance a changé (bloquant en CI)
```

`../scripts/verifier.sh contrat frontend` rejoue tout le job frontend de la CI, build et contrôle
du contrat d'API compris.

## Connexion

### Connexion développeur (mock) — dev uniquement

En build de dev (`npm run dev`, `import.meta.env.DEV`), `/login` affiche un bouton
**« Connexion développeur (mock) »**.
- **Ce qu'il fait** : il forge un jeton mock (`src/auth/mockAuth.ts`), un `base64url(JSON)` dont
  le `sub` vaut `dev-admin`. Ce `sub` est celui du superadmin créé par
  `backend/seeds/seed_dev_admin.py` ; garder les deux constantes synchronisées.
- **Prérequis** : l'API doit tourner en `APP_ENV=development AUTH_MODE=mock`, ce que
  `scripts/dev-ui.sh` fait.
- **Garde double** : le bouton est absent du build de production, et le backend refuse les
  jetons mock dès que `APP_ENV=production`.

### Google (production)

Flux **Authorization Code + PKCE**, avec l'échange côté serveur (`src/auth/googleAuth.ts`,
`src/pages/AuthCallbackPage.tsx`) :

1. `startGoogleLogin()` génère `code_verifier`/`code_challenge` et `state`, les garde dans
   `sessionStorage`, puis redirige vers Google (`/o/oauth2/v2/auth`) avec
   `redirect_uri = <origine>/auth/callback` et `scope=openid email profile`.
2. Google revient sur `/auth/callback?code=…&state=…`.
3. `completeGoogleLogin()` vérifie `state`, puis envoie `code`, `code_verifier`, `redirect_uri` et
   `remember_me` à **`POST /api/v1/auth/google/token`**. Le backend fait l'échange chez Google
   avec `GOOGLE_CLIENT_SECRET` (Google l'exige même avec PKCE), vérifie l'ID token et renvoie **sa
   propre** session. Le jeton Google ne sort jamais du backend. La réponse pose aussi le cookie
   SSO (`credentials: "include"`).

Configuration Google Cloud : un client OAuth de type **Web**, dont l'**URI de redirection
autorisée** est `<origine-de-l'admin>/auth/callback` (`http://localhost:5173/auth/callback` en
dev, `https://admin.etic-insa.com/auth/callback` en prod). Le secret du client va dans
l'environnement du **backend**, jamais ici.

### Conservation de la session

- Le jeton de session est gardé en mémoire et recopié dans **un seul** stockage
  (`src/auth/tokenStorage.ts`) :
  - `sessionStorage` par défaut : survit à un rechargement, meurt avec l'onglet ;
  - `localStorage` si l'utilisateur coche « Rester connecté » : session de 30 jours au lieu de
    2 h. Ce choix expose le jeton à une XSS, c'est pourquoi il revient à l'utilisateur.
- **Session partagée entre onglets** (`BroadcastChannel`) : un seul compte connecté à la fois
  dans le navigateur, tous les onglets synchronisés. Une session expirée se reconnecte dans le
  même onglet, via `/login?next=…`.
- **SSO des satellites** : il n'a pas de page ici. Son seul point d'entrée est
  `GET /api/v1/auth/sso/authorize`, côté API, avec le cookie SSO. Sans session, l'API envoie le
  navigateur sur `/login?resume=<cette URL>`, et l'admin y revient une fois connecté
  (`src/auth/ssoResumeNavigation.ts`).

## Build

```bash
npm run build     # tsc -b && vite build -> dist/
npm run preview   # sert le build de production en local
```

## Docker

Build en plusieurs étapes : `node:22-alpine` compile, `nginx:1.27-alpine` sert `dist/` avec le
routage SPA (`try_files … /index.html`).

```bash
docker build -t etic-admin-frontend .
docker run -p 8080:80 -e VITE_API_BASE_URL=http://localhost:8000/api/v1 etic-admin-frontend
```

`docker-entrypoint.sh` s'exécute comme hook nginx (`/docker-entrypoint.d/*.sh`) **au démarrage du
conteneur** et génère deux fichiers :
- `/usr/share/nginx/html/env-config.js` (`window.__ENV__`), chargé par `index.html` avant le
  bundle. Il est ignoré s'il est absent, et `src/config.ts` le préfère aux valeurs de build. La
  même image sert ainsi en dev, en préprod et en prod ;
- la configuration nginx, à partir du gabarit `nginx.conf`. Le `connect-src` de la CSP y est
  réduit à l'**origine exacte** de `VITE_API_BASE_URL`. Si la variable manque ou est illisible,
  il retombe sur `'self' https:`, plus permissif, et le signale dans les journaux.

nginx pose aussi HSTS et les en-têtes de sécurité. Le service est déclaré dans le
`docker-compose.yml` racine, routé par le Traefik de Dokploy, sans port publié.

**`VITE_API_BASE_URL` est utilisée par le navigateur**, pas d'un conteneur à l'autre : ce doit
être une adresse que le navigateur de l'administrateur peut joindre (en prod
`https://auth.etic-insa.com/api/v1`), jamais le nom de service Docker interne.

## Pages

| Route | Contenu |
|---|---|
| `/login` | bouton Google, « Rester connecté », bouton mock en dev |
| `/auth/callback` | fin du flux Google (échange par le backend) |
| `/members` | recherche, filtres, pagination, colonnes masquables, création, sélection multiple et actions groupées |
| `/members/import` | import CSV (brouillon côté serveur, création ou mise à jour d'après l'e-mail, poste d'affectation par ligne ou groupé) |
| `/members/:id` | profil, groupes, permissions effectives, historique des mandats, notes, photo, bulletin d'adhésion ; modifier, désactiver, **supprimer définitivement** (en cascade) |
| `/functional-accounts` | comptes fonctionnels (hors personnes) |
| `/profile` | son propre profil : photo, civilité, téléphone, notes, groupes et permissions effectives. Les autres champs personnels sont complétés à la connexion par le dialogue « Complétez votre profil » |
| `/groups`, `/groups/:id` | groupes : création, édition, membres, permissions attachées. Les groupes critiques sont réservés à `eticmembers.critical.manage` |
| `/permissions` | permissions : liste, création, édition, suppression (les permissions critiques et cœur sont protégées) |
| `/applications`, `/applications/:id` | applications satellites. La fiche porte le SSO, les URL de retour et les droits rattachés (scopes). Rotation du secret : le secret en clair n'existe que dans la réponse de création ou de rotation, affiché une fois avec le bloc `.env` à coller ; l'ancien reste valide 24 h et peut être coupé |
| `/mandate` | bureau en cours, historique, création de mandats |
| `/mandate/handover` | passation annuelle (changements de statut différés, brouillon serveur unique, double permission) |
| `/poles` | pôles et postes |
| `/logs` | journal d'audit en lecture seule, filtrable par action et type de ressource, diff ancien/nouveau |
| `/server` | gestion serveur : métriques, erreurs (incidents), sauvegardes (inventaire du bucket S3, « Sauvegarder maintenant », historique), stockage des médias |
| `/settings` | réglages (cadences et rétentions des sauvegardes, date de changement de mandat…) |

Partout :
- un sélecteur de thème (clair/système/sombre), enregistré sur le compte, à côté du menu du
  compte ;
- une vue mobile adaptée.

Les actions sont masquées ou désactivées selon les permissions de `GET /me`, via
`PermissionGate` et `RequirePermission`. **Ce n'est qu'un confort d'interface** : l'API reste le
seul point de contrôle. `src/api/client.ts` remonte telle quelle l'enveloppe d'erreur standard
(`ARCHITECTURE.md` §8), affichée par `ErrorBanner`.

## Notes d'exploitation

- **CORS** : l'API doit autoriser l'origine de l'admin (`ALLOWED_ORIGINS`, sans `*`, qui est
  refusé). L'API satellite `/api/ext/v1` fonctionne de serveur à serveur et ne doit jamais
  recevoir d'entrée CORS.
- **Client OAuth Google** : type Web, avec son secret côté backend (voir « Google »).

## Structure

```
src/
  api/         client fetch typé + un module par ressource
  auth/        stockage du jeton (partage entre onglets), PKCE, flux Google, jeton mock, AuthContext
  components/  briques propres à Members, au-dessus d'@etic-insa/ui (Layout, PermissionGate,
               MemberBadges, CriticalRowActions, RouterLink, Avatar, …)
  hooks/       hooks TanStack Query par ressource…
  pages/       un dossier par domaine, composants de route
  types/       types de l'API, dont openapi.gen.ts (généré, versionné)
  utils/       petits utilitaires (années scolaires, conflits de suppression…)
  test/        configuration vitest
```
