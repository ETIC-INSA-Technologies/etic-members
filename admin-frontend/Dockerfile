# --- Build stage --------------------------------------------------------
FROM node:22-alpine AS build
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
FROM nginx:1.27-alpine AS runtime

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
