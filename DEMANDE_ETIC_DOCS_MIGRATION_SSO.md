# Demande à ETIC Docs — finir l'alignement sur le SSO durci d'ETIC Members (contrat `AUTHENTICATION.md` 2.0.0)

> **Mode d'emploi.** Ce fichier est un *prompt* : son contenu, à partir de « Contexte », est à coller
> tel quel dans une session de travail ouverte sur le dépôt **ETIC Docs** (`/home/linov/etic_docs`).
> Il est auto-portant. Les références `fichier:ligne` côté ETIC Docs ont été vérifiées sur la révision
> **`0a1340f`** (« Session SSO côté serveur, jetons de rafraîchissement et sobriété réseau vers ETIC
> Members »), celles côté ETIC Members sur son arbre de travail du 2026-09-14. Elles dériveront :
> **vérifie chaque constat avant d'agir**, et dis-le s'il ne se reproduit pas.

---

## Contexte

Tu travailles sur **ETIC Docs**, application satellite d'ETIC Members. ETIC Members a durci son SSO et
publié la version **2.0.0** de son contrat d'authentification
(`/home/linov/etic_members/docs/etic-members-external/AUTHENTICATION.md`, changelog en tête).

**Ce qu'ETIC Docs a déjà livré (commit `0a1340f`) — ne pas refaire :**

- URL d'autorisation `https://auth.etic-insa.com/api/v1/auth/sso/authorize` (`backend/app/core/config.py:123`),
  HTTPS exigé hors dev. La page `https://admin.etic-insa.com/authorize` d'ETIC Members n'existe plus : ce
  point était la seule rupture bloquante, il est traité.
- Session opaque côté serveur : table `sessions_admin` (migration `0004`), jetons chiffrés AES-256-GCM au
  repos, cookie réduit à une clé.
- Rafraîchissement proactif sous verrou (`auth/etic_members.py:483`, `rafraichir`) et révocation au logout
  (`:505`, `revoquer`).
- Appel amont unique pour des requêtes concurrentes (`_introspections_en_vol`, `:356`), caches bornés
  (`_CacheCourt`), lecture de l'enveloppe d'erreur amont (`integrations/base.py:279`).
- Rejeu des `429` avec `Retry-After` (`integrations/base.py:67`).
- La demande « déconnexion d'ETIC Members effective sur les jetons satellites » est close (livrée par
  ETIC Members, commit `94b4aa9`).

**Ce que le contrat 2.0.0 change et qui reste sans effet sur ETIC Docs**, pour mémoire : `state`
obligatoire de 16 à 512 caractères (ETIC Docs en envoie 43) ; claims `email`, `given_name`, `family_name`
retirées du jeton d'accès (ETIC Docs ne le décode pas) ; grâce de rejeu du refresh ramenée à 10 s (le
refresh d'ETIC Docs est sous verrou) ; cookies bloqués redirigés vers `…/login?error=sso_cookie_unavailable`
(géré par l'admin ETIC Members) ; `Cache-Control: no-store` partout ; jeton passé en query string refusé
en `400 invalid_request` sur `/sso/token`, `/sso/revoke` et `/sso/introspect` (ETIC Docs envoie tout dans
le corps) ; rotation du secret d'application avec 24 h de recouvrement, l'administrateur pouvant couper
l'ancien secret immédiatement.

**Ce qui change et concerne ETIC Docs** : les codes d'erreur de l'enveloppe distinguent désormais
`application_revoked` (403, application révoquée) de `member_disabled` (403, membre désactivé) au lieu d'un
`forbidden` commun (chantier A) ; PKCE S256 est disponible (chantier B) ; `GET`/`PATCH /api/ext/v1/me`
refusent maintenant un jeton d'accès après une déconnexion d'ETIC Members ou la désactivation du SSO de
l'application, comme l'introspection (`401`, chantier D).

Règles de travail :

1. **Vérifie chaque constat avant d'agir.** Les `fichier:ligne` dérivent.
2. **Le contrat est `docs/etic-members/AUTHENTICATION.md`** côté ETIC Docs : commence par le recopier depuis
   la version 2.0.0 (chantier E), puis code contre lui — jamais contre ce prompt.
3. **N'élargis pas.** Aucune lecture de la base d'ETIC Members, aucune table miroir, aucun CORS sur
   `/api/ext/v1`, le secret d'application ne quitte jamais le backend.
4. **Aucun chantier n'est bloquant** : ETIC Docs fonctionne avec ETIC Members 2.0.0 tel quel. L'ordre
   proposé va du plus utile au plus confortable.

---

## Chantier A — traduction des erreurs amont

### Constat à vérifier

- `backend/app/auth/etic_members.py:271` : `vise_application = "app" in code_amont or contexte != "token"`.
  L'heuristique fonctionne par accident avec les nouveaux codes (`application_revoked` contient `app`,
  `member_disabled` non), mais elle repose sur une sous-chaîne.
- `backend/app/auth/etic_members.py:255` : `if statut == 400` traduit tout `400` en `invalid_grant` →
  `relancer_authorize`, **quel que soit le contexte**. Or `400 invalid_request` existe maintenant sur les
  trois routes `/sso/*` (jeton en query string, PKCE mal formé) : c'est une erreur de programmation côté
  ETIC Docs, pas une session à relancer.
- `500 server_misconfigured` (clé de signature absente côté ETIC Members) sort comme un 5xx quelconque.

### Changement attendu

`traduire_erreur_sso` décide sur le **code** amont, le statut ne servant que de repli :

| Code amont | Contexte | Réponse ETIC Docs |
|---|---|---|
| `invalid_grant` | `token` | `unauthenticated` 401, `action=relancer_authorize` |
| `invalid_request` | tous | 502 « réponse hors contrat » + log `error` (bug côté ETIC Docs) |
| `member_disabled` | `token` | `forbidden` 403, `raison=member_disabled` |
| `application_revoked` | tous | 502 + alerte `critical` (configuration) |
| `unauthenticated` (401 d'application) | tous | 502 + alerte `critical` (configuration) |
| `server_misconfigured` | tous | 502 + alerte `critical`, distincte d'un simple 5xx |
| `rate_limited`, autre 5xx, timeout | tous | 502 `external_service_unavailable`, session conservée |

Supprimer l'heuristique `"app" in code_amont` et restreindre le mapping `400 → relancer_authorize` au code
`invalid_grant`.

---

## Chantier B — adopter PKCE (recommandé)

### Constat à vérifier

`demarrer_flux_sso` (`backend/app/auth/session.py:118-127`) génère `state` et mémorise `redirect_uri` ;
`url_authorize` n'envoie que `app`, `redirect_uri`, `state` ; l'échange du code n'envoie que `code` et
`redirect_uri`. Aucune occurrence de `code_challenge` ni `code_verifier` dans `backend/app`.

### Changement attendu

- À `demarrer_flux_sso` : générer un `code_verifier` (43 à 128 caractères de `[A-Za-z0-9._~-]`, par exemple
  `secrets.token_urlsafe(32)`), le mémoriser à côté du `state`, dériver
  `code_challenge = BASE64URL(SHA-256(verifier))` **sans padding**.
- `url_authorize` : ajouter `code_challenge` et `code_challenge_method=S256`, **les deux ensemble** (sinon
  `400 invalid_request` ; `plain` est refusé).
- `verifier_state` : rendre aussi le `code_verifier`, consommé avec le `state` ; l'échange l'envoie dans le
  corps (`code_verifier`). Un code émis avec un challenge **exige** le verifier : `invalid_grant` sinon.
- Contrat : `AUTHENTICATION.md` 2.0.0 §3.2, §3.3.

---

## Chantier C — durée de vie du `state`

### Constat à vérifier

`demarrer_flux_sso` (`backend/app/auth/session.py:123-127`) mémorise le `state` sans horodatage ;
`verifier_state` (`:135-157`) le compare sans limite d'âge. Un `state` posé et jamais consommé reste
valable toute la vie de la session. Vérifier aussi s'il existe un cache négatif court pour une
introspection `active: false` (sinon un jeton mort est ré-introspecté à chaque requête jusqu'à la purge).

### Changement attendu

- Horodater le `state` (et le `code_verifier` du chantier B) en session ; refuser au-delà de quelques
  minutes avec `relancer_authorize`.
- Si absent : cache négatif de quelques secondes sur `active: false`.

---

## Chantier D — inscrire `hubspot_id` au liage (`PATCH /api/ext/v1/me`)

### Constat à vérifier

Au retour du liage carte (`backend/app/api/v1/auth.py`, callback), ETIC Docs persiste la liaison chez lui
mais n'appelle pas `PATCH /api/ext/v1/me {"hubspot_id": …}` (`AUTHENTICATION.md` §3.10) : aucune occurrence
d'un appel à `/me` dans `auth/etic_members.py`. L'annuaire d'ETIC Members n'apprend jamais le lien, et le
rapprochement par `hubspot_id` (`auth/liaison.py:140-146`) ne matche que les fiches saisies à la main —
d'où le repli par e-mail et le scope `eticmembers.directory.contact`.

### Changement attendu

- Juste après l'échange du code, **avec le `access_token` du membre**, appeler `PATCH /api/ext/v1/me` avec
  `hubspot_id` = l'identifiant d'utilisateur HubSpot du liage (numérique). Réponses (§3.10) : `200` → rien ;
  `409 hubspot_id_already_set` / `hubspot_id_taken` → continuer sans lier côté ETIC Members, journaliser ;
  `403` (scope absent, compte fonctionnel, `member_disabled`) → journaliser, ne pas bloquer le liage local ;
  `401` → le jeton vient d'être révoqué (déconnexion d'ETIC Members entre-temps) : journaliser ;
  `422` → bug de format.
- **Prérequis d'exploitation, hors code** : un administrateur ETIC Members rattache le scope
  **`eticmembers.directory.link`** à l'application `eticdocs`. Sans lui : `403`. À ajouter à la table
  « Actions de configuration à réaliser hors dépôt » du `README.md`, et à terme y retirer
  `eticmembers.directory.contact` une fois le repli par e-mail supprimé.

---

## Chantier E — documentation

### Constat à vérifier

`docs/etic-members/AUTHENTICATION.md:3` est encore en `v1.4.0`.

### Changement attendu

- Recopier depuis `/home/linov/etic_members/docs/etic-members-external/` : `AUTHENTICATION.md` (**2.0.0**),
  `DIRECTORY_API.md` (**1.0.1**), `ARCHITECTURE_REFERENCE.md` (**1.1.0**).
- Mettre à jour `INTEGRATIONS.md` §2.2 : PKCE, codes d'erreur distincts, plafonds de débit (`/sso/introspect`
  600/min par IP et 3000 global ; `/sso/token` et `/sso/revoke` 30/200 ; `/authz/permissions` 120/600 ;
  forme du `429` : `error.code = "rate_limited"`, `details.retry_after_seconds`, en-tête `Retry-After`).
- `README.md`, actions hors dépôt : redéployer ETIC Docs dans les 24 h qui suivent une rotation du secret
  d'application (ou immédiatement si l'administrateur a coupé l'ancien secret).

---

## Hors périmètre

- **Aucun changement côté ETIC Members** n'est attendu de ce prompt. Si un constat révèle un défaut du
  contrat 2.0.0, l'écrire dans un fichier `DEMANDE_ETIC_MEMBERS_*.md` à la racine d'ETIC Docs, pas le
  contourner côté client.
- Ne pas remplacer l'introspection par la vérification locale du JWT : la clé n'est pas publiée et
  l'introspection est le point de révocation.
- Ne pas allonger le cache d'introspection au-delà de 60 s ni au-delà de `exp`.
- Ne pas toucher au chemin **carte** (`/authz/permissions`).

---

## Tests

- **Chantier A** : chaque ligne de la table de traduction ; `invalid_request` en contexte `introspect` ne
  déconnecte pas ; `member_disabled` à l'échange → 403 ; `application_revoked` → 502 + log `critical`.
- **Chantier B** : `code_challenge` = BASE64URL(SHA-256(verifier)) sans `=` et `code_challenge_method=S256`
  présents dans l'URL ; `code_verifier` envoyé à l'échange ; verifier consommé avec le `state`.
- **Chantier C** : `state` périmé refusé avec `relancer_authorize`.
- **Chantier D** : `PATCH /me` appelé avec le Bearer du membre après le liage ; `409`, `403` et `401`
  n'empêchent pas le liage local et sont journalisés.

## Vérifications et rendu

```bash
# backend/
python -m pytest -q          # fin de tâche
ruff check app tests
```

Un commit par chantier, dans l'ordre E, A, B, C, D. Rapport final : constats non reproduits, écarts à ce
prompt et leur raison, actions d'exploitation à faire côté ETIC Members.
