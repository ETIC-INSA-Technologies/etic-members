# Version de Trivy, le scanner des images (job de CI qui construit les images, scripts de test
# local) : jamais construit, seulement lu par `.github/scripts/scanner-images.sh`. Une ligne FROM
# pour que Dependabot (écosystème `docker`, répertoire `/.github/trivy`) en propose les montées,
# étiquette ET digest.
#
# Digest obligatoire : en mars 2026, des étiquettes de l'image Trivy sur Docker Hub ont été
# remplacées par un voleur d'identifiants (avis GHSA de aquasecurity/trivy, « supply chain
# temporarily compromised ») ; une image référencée par digest n'était pas touchée. Pour la même
# raison, pas d'action `aquasecurity/trivy-action` : elle télécharge Trivy par étiquette.
#
# Gabarit du plugin `methode` (dépôt claude-outils), à copier en `.github/trivy/Dockerfile`.
# Montée à la main : une version publiée depuis plus de deux semaines (`gh release list -R
# aquasecurity/trivy`), son digest par `docker buildx imagetools inspect aquasec/trivy:<v>`.
FROM aquasec/trivy:0.75.0@sha256:af6acf9a6b85dfe389a1941505c0ce9efef52a4719635e1a962f022a3d855daa
