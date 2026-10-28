#!/usr/bin/env bash
# Affiche la version de uv que déclare `backend/Dockerfile` (`FROM ghcr.io/astral-sh/uv:<tag>
# AS uv`, sans un éventuel digest `@sha256:…`) ; échoue si la ligne est introuvable. Lu par
# l'action `installer-backend` (version de uv de la CI) et par `scripts/verifier.sh` (contrôle
# `backend-uv`) : une seule lecture, pour que l'image, la CI et le poste lisent le lock avec le
# même uv. Repris d'ETIC Docs.
# À lancer depuis la racine du dépôt.
set -euo pipefail
version=$(sed -n 's|^FROM ghcr.io/astral-sh/uv:\([^ @]*\)[^ ]* AS uv$|\1|p' backend/Dockerfile)
[[ -n "$version" ]] || {
  echo "::error::backend/Dockerfile : ligne FROM ghcr.io/astral-sh/uv:<tag> AS uv introuvable" >&2
  exit 1
}
echo "$version"
