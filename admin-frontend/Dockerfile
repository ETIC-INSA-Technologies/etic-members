# --- Build stage --------------------------------------------------------
# Majeure de Node alignée sur `admin-frontend/.nvmrc`, celle de la CI (setup-node) et de
# @types/node : garde `.github/scripts/versions-images.sh`. Une LTS active (paire).
FROM node:26-alpine AS build
WORKDIR /app

# Install dependencies first for better layer caching.
COPY package.json package-lock.json ./
RUN npm ci

COPY . .

# Build-time API base URL: baked into the JS bundle as the fallback used
# when no runtime /env-config.js is present (see docker-entrypoint.sh).
ARG VITE_API_BASE_URL=http://localhost:8000/api/v1
ARG VITE_GOOGLE_CLIENT_ID=
ENV VITE_API_BASE_URL=${VITE_API_BASE_URL} \
    VITE_GOOGLE_CLIENT_ID=${VITE_GOOGLE_CLIENT_ID}

RUN npm run build

# --- Runtime stage -------------------------------------------------------
# nginx 1.31 : la branche *mainline*, que nginx.org recommande par défaut — elle reçoit tous les
# correctifs en premier, la *stable* (1.30) seulement les majeurs. Même branche qu'ETIC Docs : une
# seule à suivre pour les deux dépôts. nginx vient du dépôt apk de nginx.org, retiré de l'image
# après installation : `apk upgrade` ne le met jamais à jour, seul un nouveau tag amont le fait.
# Son cycle de vie se suit donc sur endoflife.date.
#
# Correctifs Alpine publiés depuis la dernière reconstruction de l'image nginx : sans eux, l'image
# garde les failles corrigées des bibliothèques (curl, libxml2…) tant que l'amont n'a pas
# republié. Étage à part, pour qu'un build local le rejoue seul (`--no-cache-filter systeme`).
FROM nginx:1.31-alpine AS systeme
RUN apk upgrade --no-cache

FROM systeme AS runtime

COPY --from=build /app/dist /usr/share/nginx/html

# nginx.conf is a TEMPLATE, not the live config: the entrypoint renders it into
# /etc/nginx/conf.d/default.conf at container start, substituting the CSP's
# connect-src with the API origin taken from VITE_API_BASE_URL (see nginx.conf).
# Rendering from a pristine template on every start — rather than editing the
# config in place — is what keeps a restart with a different API origin correct.
COPY nginx.conf /etc/nginx/etic/default.conf.template
COPY docker-entrypoint.sh /docker-entrypoint.d/40-etic-env-config.sh
RUN chmod +x /docker-entrypoint.d/40-etic-env-config.sh

# The official nginx image already runs /docker-entrypoint.d/*.sh scripts
# before starting nginx (its own docker-entrypoint.sh does this), so no
# custom ENTRYPOINT/CMD override is needed here.

EXPOSE 80
