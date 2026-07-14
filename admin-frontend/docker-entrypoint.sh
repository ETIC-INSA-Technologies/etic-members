#!/bin/sh
# Runs as an nginx `/docker-entrypoint.d/*.sh` hook (executed by the base
# image's own entrypoint before nginx starts — no exec/CMD override needed
# here). Two jobs, both driven by environment variables present at *container
# start* (not build time), so the same image can be reused across environments
# without rebuilding:
#
#   1. /usr/share/nginx/html/env-config.js — read by src/config.ts through
#      window.__ENV__, falling back to the Vite build-time values.
#   2. /etc/nginx/conf.d/default.conf — generated from the nginx.conf template
#      shipped in the image, with the CSP's `connect-src` pinned to the exact
#      origin of the API (see the long comment at the top of nginx.conf).
set -eu

CONFIG_FILE="/usr/share/nginx/html/env-config.js"
NGINX_TEMPLATE="/etc/nginx/etic/default.conf.template"
NGINX_CONF="/etc/nginx/conf.d/default.conf"

{
  printf 'window.__ENV__ = {\n'
  printf '  VITE_API_BASE_URL: "%s",\n' "${VITE_API_BASE_URL:-}"
  printf '  VITE_GOOGLE_CLIENT_ID: "%s"\n' "${VITE_GOOGLE_CLIENT_ID:-}"
  printf '};\n'
} > "$CONFIG_FILE"

# scheme://host[:port] — la CSP raisonne en ORIGINE, donc le suffixe de chemin porté par
# VITE_API_BASE_URL (« /api/v1 ») doit tomber.
api_origin=$(printf '%s' "${VITE_API_BASE_URL:-}" | sed -n 's#^\(https\?://[^/]*\).*#\1#p')

if [ -n "$api_origin" ]; then
  connect_src="'self' $api_origin"
else
  # Aucune origine exploitable : on retombe sur la valeur permissive d'avant plutôt que de
  # livrer une CSP qui casserait tous les appels du SPA. Bruyant, parce que ce repli abandonne
  # précisément la propriété anti-exfiltration qu'on cherche à obtenir.
  connect_src="'self' https:"
  echo "etic: VITE_API_BASE_URL absente ou illisible — la CSP retombe sur connect-src" \
       "'self' https:, qui autorise l'exfiltration vers n'importe quelle origine HTTPS." >&2
fi

sed "s#__ETIC_CONNECT_SRC__#${connect_src}#g" "$NGINX_TEMPLATE" > "$NGINX_CONF"
echo "etic: CSP connect-src = ${connect_src}"
