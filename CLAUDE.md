# ETIC Members

Gestion des membres et RBAC de l'association ETIC : API FastAPI (`backend/`) + admin React/Vite (`admin-frontend/`). Détails dans `ARCHITECTURE.md` et `DATABASE.md` — à lire au besoin seulement.

## Tests et vérifications

**Fin de tâche : `scripts/verifier.sh [backend|contrat|frontend|images]`** (sans cible : tout). Il rejoue les contrôles
de la CI, une ligne par étape, et **ne relance pas une étape dont les fichiers n'ont pas changé**
depuis son dernier succès. `--corriger` applique d'abord les formateurs (en worktree seulement) ;
`--force` ignore le cache. Le build Docker des images (plusieurs minutes) ne tourne que sur
demande, `scripts/verifier.sh images` (ni sans cible ni par `--force`) ; sinon une ligne `–` le
signale, sans avertissement. Le test complet des images à jour est celui de la CI, à chaque push
et au passage planifié (un matin sur deux). Le demander en local seulement pour mettre au point
un Dockerfile, l'entrypoint ou ce que l'image embarque.
**Lire la dernière ligne** : `✔` tout a été joué (hors build Docker) ; `⚠` vert mais quelque
chose reste à faire (étape non jouée, fichier régénéré à commiter, constat d'un contrôle :
dépendances installées en retard — la commande est donnée —, vulnérabilité que la CI refusera).
Un échec affiche la fin de son journal et le chemin du journal complet : le lire, ne pas relancer
pour voir la sortie. Ne pas lancer de suite complète à la main.

En itération, seulement le(s) fichier(s) concerné(s) :
- backend, depuis `backend/`, venv `backend/.venv` : `.venv/bin/python -m pytest -q tests/test_members.py`
  (~2 s ; la suite complète prend ~25 s en série, ~14 s avec `-n 4`, comme dans `verifier.sh`) ;
- frontend, depuis `admin-frontend/`, Node de nvm : `npx vitest run src/chemin/Fichier.test.tsx`.

Backend : ruff est épinglé en version exacte dans `pyproject.toml` ; la CI bloque sur
`ruff format --check` (`scripts/verifier.sh --corriger backend` pour corriger).

Frontend (depuis `admin-frontend/`) :
- Si l'API backend a changé : `npm run gen:api` (l'étape `contrat` le fait) et committer `src/types/openapi.gen.ts`.
- Si une dépendance a changé : `npm audit --omit=dev --audit-level=high` (bloquant en CI ; contrôle
  `frontend-audit` de `verifier.sh`).
- Navigateur **seulement après un changement de mise en page** (CSS, grille/flex, largeurs de
  table, nouveau composant visuel, vue mobile) : c'est là qu'il trouve des défauts que happy-dom ne voit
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
(format, contrat d'API, pip-audit, npm audit, versions et cycles des images) sans cache, hors build
Docker des images (`scripts/verifier.sh images` au besoin ; la CI le joue au push). Toute modification de la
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
`dev-admin@etic-insa.com` (superadmin). « Compte de poste (mock) » connecte `dev-role@etic-insa.com`,
sans droit : le second compte, pour essayer deux comptes à la fois.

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
correspond au membre créé par le seed (`backend/seeds/seed_dev_admin.py`) ; garder leurs
constantes synchronisées. Rien de tout ceci n'existe en production (bouton absent du build, jeton
mock refusé par le backend).

## Dépôt frère : ETIC Docs

ETIC Docs (gestion documentaire des études, carte HubSpot + admin web) est un **client** de ce dépôt :
il consomme le SSO (`/api/ext/v1/sso/*`) et l'annuaire externe (`/api/ext/v1/directory`), documentés
dans `docs/etic-members-external/` ; la lecture des droits (`/api/ext/v1/authz`) lui est destinée.
Il est accessible — chemin local (poste de l'utilisateur) : `/home/linov/etic_docs`, déclaré dans
`.claude/settings.local.json` (non versionné, `permissions.additionalDirectories`).

**Y aller avant de modifier un contrat qu'il consomme** — endpoints `/api/ext/v1/*`, flux SSO,
scopes M2M, formats des jetons et des réponses, codes de permission. Son usage réel est dans
`backend/app/auth/etic_members.py`, `backend/app/auth/{session,liaison,deps}.py` et
`backend/app/integrations/` (même arborescence `backend/app/{api,auth,core,models,schemas,services}`
qu'ici) : un changement ici qui le casse est une régression, pas un détail d'intégration.

Ce n'est pas une dépendance de build ; une modification s'y fait selon son propre `CLAUDE.md`.

## Travail en parallèle

Méthode du plugin `methode` (dépôt claude-outils) : `docs/convention.md` du plugin la détaille.

- **Toute tâche qui modifie du code se fait dans un worktree créé depuis `main`** : `EnterWorktree`
  (outil différé : `ToolSearch`), puis `scripts/preparer-worktree.sh` (relie les dépendances
  installées au checkout principal ; un `package-lock.json` modifié reçoit du script des
  `node_modules` propres au worktree, quand le dépôt en déclare l'installation). Ne pas créer un
  worktree depuis une branche non fusionnée (seuls les sous-agents partent de la branche de leur
  session). Lecture, diagnostic, audit sans correction : sur `main`, rien à commiter.
- **Un worktree part du dernier commit** : il ne voit pas les modifications non commitées de `main`.
  Si la tâche en dépend, demander à l'utilisateur de les commiter avant de commencer.
- **Fin de tâche, sans attendre qu'on le demande** : `scripts/verifier.sh` vert, puis une relecture
  (outil Skill) **à la mesure du risque** :
  - **risque faible** — diff petit (≤ 150 lignes hors tests et fichiers générés) **sans changement
    de contrat** : UI, textes, styles, documentation, tests seuls → un seul passage,
    `/code-review low` ;
  - **sinon** — route, schéma exposé ou contrat d'API, migration, action destructrice ou
    irréversible, intégration externe, auth et droits, ou diff plus gros → `/simplify` puis
    `/code-review medium` ;
  - dans le doute, le circuit complet. Les réponses ne disent ni le niveau retenu ni pourquoi.

  Corrections appliquées et revérifiées, commit sur sa branche (`git add <ses fichiers>`). Puis
  **demander à l'utilisateur : « Fusionner `<branche>` dans main ? »**, avec le résumé et la
  dernière ligne de `verifier.sh`.
- **Sur son accord, fusionner en squash** : `ExitWorktree` (garder le worktree), puis sur `main`
  `git merge --squash <branche>` — un seul commit par tâche sur `main`, pas de commits
  intermédiaires ni de commit de fusion. Résoudre les conflits (documents compris),
  `scripts/verifier.sh` une fois, puis `git commit` : titre ≤ 72 caractères qui dit la tâche,
  corps qui résume ses commits (`git log --oneline main..<branche>`). Enfin `git worktree remove
  <chemin>` et `git branch -D <branche>` (`-D` : après un squash, git ne voit pas la branche comme
  fusionnée). **Pas de push** : c'est l'utilisateur qui pousse.
- **Sous-agents** qui modifient du code : `subagent_type: "methode:implementeur"` (son worktree
  part du HEAD de la session) ; un audit sans correction : `general-purpose`, consigne de ne rien
  modifier et de rendre des constats vérifiés (`fichier:ligne`, preuve, gravité). La session
  fusionne chaque branche d'agent dans la sienne dès son rapport, lance `verifier.sh`, puis
  supprime aussitôt le worktree et la branche de l'agent (une commande git simple par appel) ;
  les correctifs se font dans sa propre branche. Puis fin de tâche comme ci-dessus.
- **Modèle d'un sous-agent** : `implementeur` et `navigateur` sont sur Sonnet par défaut. Leur
  passer `model: "opus"` quand la tâche demande du jugement, même critère que la relecture (route,
  schéma ou contrat, migration, action destructrice, intégration externe, auth et droits).
  `Explore` et `general-purpose` prennent sinon le modèle de la session : leur passer
  `model: "sonnet"` pour une recherche ou une tâche mécanique. Le rapport de la session dit le
  modèle retenu pour chaque agent.
- **Navigateur** : seulement par le sous-agent `subagent_type: "navigateur"` (portée utilisateur,
  installé par `/methode:installer-navigateur`), pas de MCP Playwright dans la session. Contrôle
  final d'une fonctionnalité terminée (après `verifier.sh` vert, avant la relecture), tous les
  contrôles dans un même passage. Ses captures sont sous `.playwright-mcp/`, que la session
  supprime après les avoir lues.
- **Garde-fous** (hooks du plugin) : sur le checkout principal, arbre partagé, ils refusent toute
  modification d'un fichier suivi hors d'une fusion en cours (Edit/Write, cp/mv/rm, stash,
  reset --hard, restauration de l'arbre, clean, changement de branche, merge hors squash, pull,
  rebase, commit hors squash) ; partout, `git add -A`, `commit -a`, une installation en
  worktree, l'écriture d'un fichier du dépôt par le shell et un test tronqué par `| tail` ; ils
  demandent l'accord pour tout push et tout `gh pr merge`. Lire leur motif, ne pas les contourner.
- **Session isolée dans un worktree** : le harnais refuse les commandes trop complexes pour être
  vérifiées (variables, boucles, `$(…)`, heredoc, arithmétique) et les commandes git qui visent
  un autre dossier. Une commande simple par appel ; un fichier temporaire s'écrit avec Write dans
  le scratchpad.

## Conduite

- **Fin de tour** : d'abord, en une ligne, ce qu'on attend de l'utilisateur — rien (terminé),
  un accord (« Fusionner `<branche>` dans main ? »), une information, une décision (options et
  recommandation), ou le feu vert pour continuer (ce qui reste). Ensuite, court : ce qui change
  pour lui, ce qui n'est pas fait, comment reprendre. Ni récit du travail ni du circuit de
  vérification ; un détail technique seulement s'il sert sa réponse.
- **Reprise** : après une interruption, relire `git status` et `git log` avant d'agir. Sessions
  disparues après un redémarrage (restées dans leur worktree) : `/methode:reprendre-sessions`,
  ou `scripts/reprendre-sessions.sh` depuis un terminal.
- **Ne pas élargir la demande** : ne jamais assouplir une validation, retirer une explication ou un
  garde-fou existant sans l'avoir proposé à l'utilisateur.
- **Modifier le code avec Edit/Write**, pas par script : le suivi des fichiers et `/rewind` ne
  voient que les premiers (redirections, `tee` et `sed -i` sont refusés par hook).
- **Une commande à faire lancer par l'utilisateur** dit où (poste, serveur, conteneur,
  interface), ce qu'elle fait et le résultat attendu.
- **Secrets** : jamais recopiés dans une réponse, un fichier ou une consigne d'agent ; si
  l'utilisateur en colle un, le signaler pour qu'il soit renouvelé.
