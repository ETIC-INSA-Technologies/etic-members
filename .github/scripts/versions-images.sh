#!/usr/bin/env bash
# Vérifie que les images de production partent des versions sur lesquelles la CI teste :
#   - chaque `FROM python:` de backend/Dockerfile est `python:<v>-slim`, où <v> est
#     backend/.python-version (lu par uv en CI) ;
#   - chaque `FROM node:` de admin-frontend/Dockerfile est `node:<m>-alpine`, où <m> est
#     admin-frontend/.nvmrc (lu par setup-node), et la majeure de @types/node est <m>.
# Une PR Dependabot qui monte une image seule ferait sinon construire la prod sur un runtime jamais
# testé ; un @types/node en avance accepterait des API absentes à l'exécution.
# Modèle : .github/scripts/python-image.sh d'ETIC Docs. Lu par la CI (job images), par
# scripts/tester-images.sh et par scripts/verifier.sh (cible images). À lancer depuis la racine
# du dépôt.
set -euo pipefail

erreur() { echo "::error::$*" >&2; exit 1; }

# aligne <Dockerfile> <image> <tag attendu> <fichier de version>
aligne() {
  local tags
  tags=$(sed -n "s|^FROM $2:\([^ @]*\).*|\1|p" "$1")
  [[ -n "$tags" ]] || erreur "$1 : aucun FROM $2:"
  while read -r tag; do
    [[ "$tag" == "$3" ]] ||
      erreur "$1 part de $2:$tag, $4 demande $2:$3 : aligner les deux"
  done <<< "$tags"
}

python=$(< backend/.python-version)
aligne backend/Dockerfile python "$python-slim" backend/.python-version

node=$(< admin-frontend/.nvmrc)
aligne admin-frontend/Dockerfile node "$node-alpine" admin-frontend/.nvmrc
types=$(node -p 'require("./admin-frontend/package.json").devDependencies["@types/node"]')
[[ "$types" =~ ^[\^~]?$node\. ]] ||
  erreur "admin-frontend/package.json : @types/node $types, admin-frontend/.nvmrc demande $node"

echo "python $python-slim, node $node-alpine, @types/node $types"
