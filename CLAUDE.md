# ETIC Members

Gestion des membres et RBAC de l'association ETIC : API FastAPI (`backend/`) + admin React/Vite (`admin-frontend/`). Détails dans `ARCHITECTURE.md` et `DATABASE.md` — à lire au besoin seulement.

## Tests et vérifications

**Fin de tâche : `scripts/verifier.sh [backend|contrat|frontend|images]`** (sans cible : tout). Il rejoue les contrôles
de la CI, une ligne par étape, et **ne relance pas une étape dont les fichiers n'ont pas changé**
depuis son dernier succès. `--corriger` applique d'abord les formateurs (en worktree seulement) ;
`--force` ignore le cache. **Lire la dernière ligne** : `✔` tout a été joué ; `⚠` vert mais quelque
chose reste à faire (étape non jouée, fichier régénéré à commiter, constat d'un contrôle :
dépendances installées en retard — la commande est donnée —, vulnérabilité que la CI refusera).
Un échec affiche la fin de son journal et le chemin du journal complet : le lire, ne pas relancer
pour voir la sortie. Ne pas lancer de suite complète à la main.

En itération, seulement le(s) fichier(s) concerné(s) :
- backend, depuis `backend/`, venv `backend/.venv` : `.venv/bin/python -m pytest -q tests/test_members.py`
  (~2 s ; la suite complète prend ~25 s en série, ~14 s avec `-n 4`, comme dans `verifier.sh`) ;
- frontend, depuis `admin-frontend/`, Node de nvm : `npx vitest run src/chemin/Fichier.test.tsx`.
Jamais de `| tail` sur un test : il masque le code de retour et le nom du test fautif.

Backend : ruff est épinglé en version exacte dans `pyproject.toml` ; la CI bloque sur
`ruff format --check` (`scripts/verifier.sh --corriger backend` pour corriger).

Frontend (depuis `admin-frontend/`) :
- Si l'API backend a changé : `npm run gen:api` (l'étape `contrat` le fait) et committer `src/types/openapi.gen.ts`.
- Si une dépendance a changé : `npm audit --omit=dev --audit-level=high` (bloquant en CI ; contrôle
  `frontend-audit` de `verifier.sh`).
- Navigateur **seulement après un changement de mise en page** (CSS, grille/flex, largeurs de
  table, nouveau composant visuel, vue mobile) : c'est là qu'il trouve des défauts que jsdom ne voit
  pas (débordements, retours à la ligne, boutons coupés). Pour la logique et les comportements
  (états, validation, flux), il ne fait que confirmer : vitest + relecture/`/code-review` suffisent,
  pas de navigateur. Modifications mineures exemptées.
- Le navigateur passe **uniquement par le sous-agent `navigateur`** (outil Agent,
  `subagent_type: "navigateur"`, défini dans `~/.claude/agents/`) : la session n'a pas de MCP
  Playwright, l'agent démarre le sien, le ferme et nettoie ses restes. Lui demander : la vue mobile
  en plus du bureau (~390 px, où se trouvaient la plupart des régressions) ; des mesures
  (`scrollWidth > clientWidth`, `getBoundingClientRect`, styles calculés) plutôt que des captures
  pour chercher un débordement, une capture seulement pour juger l'esthétique. Il rend ses captures
  sous `.playwright-mcp/` : les relire avec `Read`, puis supprimer le dossier.

Avant de pousser : `scripts/verifier.sh --force` rejoue tous les jobs de `.github/workflows/ci.yml`
(format, contrat d'API, pip-audit, npm audit, images compris) sans cache. Toute modification de la
CI doit être reportée dans le bloc PROJET de `scripts/verifier.sh` (et dans
`scripts/tester-images.sh` pour le job images).

### Se connecter dans le navigateur (dev)

La page de connexion n'offre que Google, inutilisable en dev sans client OAuth. Pour ouvrir une
session dans le navigateur de l'agent `navigateur` (ou à la main en dev) :

`scripts/dev-ui.sh` fait tout (~3 s) : API en `AUTH_MODE=mock` + admin Vite (8000/5173, réutilisés
s'ils tournent déjà), migrations, superadmin de dev **au profil complet** (le dialogue « Complétez
votre profil » ne s'ouvre donc plus), base = conteneur postgres de dev (ou `DATABASE_URL`).
`scripts/dev-ui.sh stop` pour arrêter. Puis, sur `/login`, cliquer **« Connexion développeur
(mock) »** (bouton visible uniquement en build de dev, `import.meta.env.DEV`) : il connecte
`dev-admin@etic-insa.com` (superadmin).

Il crée aussi des données factices (`backend/seeds/seed_dev_data.py`, refusé en production) :
~35 membres `@example.org` (actifs, anciens, désactivés), groupes, pôles et postes, mandats sur
quatre années dont la courante, applications `*_fictif`. Création seule, par clé stable : la
relance ne duplique rien et garde les modifications faites à la main, mais recrée un élément
supprimé. Les secrets des applications factices sont jetés : les régénérer dans l'admin pour
appeler l'API avec. Un échec de ce seed n'empêche pas le démarrage.

La session lance `scripts/dev-ui.sh`, puis l'agent `navigateur`. Son navigateur est isolé et neuf à
chaque appel (plusieurs agents en parallèle ne se gênent pas, mais rien n'est persisté) : lui dire
de se connecter par ce bouton avant de naviguer.

Mécanique : le bouton forge un jeton mock (`admin-frontend/src/auth/mockAuth.ts`) dont le `sub`
correspond au membre créé par le seed (`backend/seeds/seed_dev_admin.py`) ; garder ces deux
constantes synchronisées. Rien de tout ceci n'existe en production (bouton absent du build, jeton
mock refusé par le backend).

## Dépôt frère : ETIC Docs

ETIC Docs (gestion documentaire des études, carte HubSpot + admin web) est un **client** de ce dépôt :
il consomme le SSO (`/api/ext/v1/sso/*`) et l'annuaire externe (`/api/ext/v1/directory`), documentés
dans `docs/etic-members-external/` ; la lecture des droits (`/api/ext/v1/authz`) lui est destinée.
Il est accessible en lecture — chemin local (poste de Lino) : `/home/linov/etic-docs`, déclaré dans
`.claude/settings.local.json` (non versionné, `permissions.additionalDirectories`).

**Y aller avant de modifier un contrat qu'il consomme** — endpoints `/api/ext/v1/*`, flux SSO,
scopes M2M, formats des jetons et des réponses, codes de permission. Son usage réel est dans
`backend/app/auth/etic_members.py`, `backend/app/auth/{session,liaison,deps}.py` et
`backend/app/integrations/` (même arborescence `backend/app/{api,auth,core,models,schemas,services}`
qu'ici) : un changement ici qui le casse est une régression, pas un détail d'intégration.

Ne rien y modifier : c'est une référence, pas une dépendance de build.

## Travail en parallèle

Méthode du plugin `methode` (dépôt claude-outils) : `docs/convention.md` du plugin la détaille.

- **Toute tâche qui modifie du code se fait dans un worktree créé depuis `main`** : `EnterWorktree`
  (outil différé : `ToolSearch`), puis `scripts/preparer-worktree.sh` (relie les dépendances
  installées au checkout principal — ne jamais y lancer d'installation, elle écrirait dans celles
  de `main` ; un `package-lock.json` modifié reçoit du script des `node_modules` propres au
  worktree, quand le dépôt en déclare l'installation). Ne pas créer un worktree depuis une branche non fusionnée (seuls les sous-agents
  partent de la branche de leur session). Lecture, diagnostic, audit sans correction : sur `main`,
  rien à commiter.
- **Un worktree part du dernier commit** : il ne voit pas les modifications non commitées de `main`.
  Si la tâche en dépend, demander à Lino de les commiter avant de commencer.
- **Fin de tâche, sans attendre qu'on le demande** : `scripts/verifier.sh` vert, puis une relecture
  (outil Skill) **à la mesure du risque** :
  - **risque faible** — diff petit (≤ 150 lignes hors tests et fichiers générés) **sans changement
    de contrat** : UI, textes, styles, documentation, tests seuls → un seul passage,
    `/code-review low` ;
  - **sinon** — route, schéma exposé ou contrat d'API, migration, action destructrice ou
    irréversible, intégration externe, auth et droits, ou diff plus gros → `/simplify` puis
    `/code-review medium` ;
  - **aspect sensible pour la sécurité** — authentification, sessions, droits et contrôle d'accès ;
    secrets, clés, chiffrement ; entrée non fiable qui atteint une requête SQL, une commande
    shell, un chemin de fichier, du HTML ou une désérialisation ; upload, redirection, requête
    sortante vers une URL fournie ; cookies, CORS, CSP et en-têtes de sécurité ; exposition
    réseau, permissions, secrets ou droits de la CI et du déploiement → `/simplify`,
    `/code-review medium`, puis `/security-review` en dernier, sur le diff final. Ici, entre
    autres :
    - authentification et sessions : `backend/app/auth/` (Google, jetons, session, cookie SSO,
      jetons d'application et M2M), `backend/app/services/sso.py` et `api/ext/sso.py` (codes,
      jetons de rafraîchissement, `redirect_uri`), `services/applications.py` (applications
      clientes, URI de redirection) ; côté admin `admin-frontend/src/auth/` (PKCE, stockage du
      jeton) ; le mode mock (`mockAuth.ts`, `seeds/seed_dev_admin.py`, `AUTH_MODE`) ;
    - droits : `services/rbac.py`, `services/permissions.py`, `seeds/seed_rbac.py`, les
      dépendances d'autorisation des routes (`backend/app/api/v1/`, `api/ext/`, `authz.py`) ;
    - secrets et chiffrement : `core/config.py`, `core/backup_crypto.py`,
      `services/backup_storage.py` (S3), `maintenance/` (sauvegarde et restauration) ;
    - entrées non fiables : upload et chemins (`api/v1/files.py`, `services/files.py`), import
      de membres (`services/member_import.py`), SQL brut (`text(…)`, `services/system.py`),
      commandes lancées par `maintenance/backup.py` et `restore.py`, requêtes sortantes de
      `auth/google.py` ;
    - en-têtes, CORS, CSP : `backend/app/main.py`, `admin-frontend/nginx.conf` ;
    - CI et déploiement : `.github/workflows/ci.yml`, `.github/scripts/`, les `Dockerfile` et
      `docker-entrypoint.sh`, `docker-compose.yml`, `scripts/init_db_roles.sql` (rôles de la
      base) ;
  - dans le doute, le circuit complet (avec `/security-review` si le doute porte sur la
    sécurité) ; le niveau retenu est dit dans la question de fusion.

  Corrections appliquées et revérifiées, commit sur sa branche (`git add <ses fichiers>`). Puis
  **demander à Lino : « Fusionner `<branche>` dans main ? »**, avec le résumé et la
  dernière ligne de `verifier.sh`.
- **Sur son accord, fusionner en squash** : `ExitWorktree` (garder le worktree), puis sur `main`
  `git merge --squash <branche>` — un seul commit par tâche sur `main`, pas de commits
  intermédiaires ni de commit de fusion. Résoudre les conflits (documents compris),
  `scripts/verifier.sh` une fois, puis `git commit` : titre ≤ 72 caractères qui dit la tâche,
  corps qui résume ses commits (`git log --oneline main..<branche>`). Enfin `git worktree remove
  <chemin>` et `git branch -D <branche>` (`-D` : après un squash, git ne voit pas la branche comme
  fusionnée). **Jamais de push** : c'est Lino qui pousse.
- **Sous-agents** qui modifient du code : `subagent_type: "methode:implementeur"` (son worktree
  part du HEAD de la session) ; un audit en lecture seule : `subagent_type: "methode:auditeur"`.
  La session fusionne chaque branche d'agent dans la sienne dès son rapport, lance `verifier.sh`,
  puis supprime aussitôt le worktree et la branche de l'agent (une commande git simple par appel) ;
  les correctifs se font dans sa propre branche. Puis fin de tâche comme ci-dessus.
- **Modèle d'un sous-agent, à la mesure de sa tâche** (paramètre `model` de l'outil Agent, même
  critère que la relecture) : tâche bornée et mécanique sans changement de contrat →
  `model: "sonnet"` ; sinon pas de `model`, l'agent garde celui de la session. Dans le doute, le
  modèle de la session. Le rapport de la session dit le modèle retenu pour chaque agent.
- **Navigateur** : seulement par le sous-agent `subagent_type: "navigateur"` (portée utilisateur,
  installé par `/methode:installer-navigateur`), pas de MCP Playwright dans la session. Contrôle
  final d'une fonctionnalité terminée (après `verifier.sh` vert, avant la relecture), tous les
  contrôles dans un même passage. Ses captures sont sous `.playwright-mcp/`, que la session
  supprime après les avoir lues.
- **Sur `main`, arbre partagé** : jamais de `git stash`, `reset`, `checkout -- .`, `add -A` ni
  `verifier.sh --corriger` (il refuse) ; ne lister que ses propres fichiers.

## Conduite

- **Fin de tour** : dire ce qui est fait, ce qui ne l'est pas, et comment reprendre. Après une
  interruption ou une reprise, relire `git status` et `git log` avant d'agir. Sessions disparues
  après un redémarrage (restées dans leur worktree) : `/methode:reprendre-sessions`, ou
  `scripts/reprendre-sessions.sh` depuis un terminal.
- **Ne pas élargir la demande** : ne jamais assouplir une validation, retirer une explication ou un
  garde-fou existant sans l'avoir proposé à Lino.
- **Modifier le code avec Edit/Write**, pas par heredoc ou script : le suivi des fichiers et
  `/rewind` ne voient que les premiers.
- **Une commande à faire lancer par Lino** dit où (poste, serveur, conteneur,
  interface), ce qu'elle fait et le résultat attendu.
- **Secrets** : jamais recopiés dans une réponse, un fichier ou une consigne d'agent ; si
  Lino en colle un, le signaler pour qu'il soit renouvelé.
