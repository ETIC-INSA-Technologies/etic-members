#!/bin/sh
# Runs as an nginx `/docker-entrypoint.d/*.sh` hook (executed by the base
# image's own entrypoint before nginx starts — no exec/CMD override needed
# here). Generates /usr/share/nginx/html/env-config.js from environment
# variables present at *container start* (not build time), so the same image
# can be reused across environments without rebuilding. src/config.ts reads
# window.__ENV__ first, falling back to the Vite build-time values.
set -eu

CONFIG_FILE="/usr/share/nginx/html/env-config.js"

{
  printf 'window.__ENV__ = {\n'
  printf '  VITE_API_BASE_URL: "%s",\n' "${VITE_API_BASE_URL:-}"
  printf '  VITE_GOOGLE_CLIENT_ID: "%s",\n' "${VITE_GOOGLE_CLIENT_ID:-}"
  printf '  VITE_AUTH_MODE: "%s"\n' "${VITE_AUTH_MODE:-mock}"
  printf '};\n'
} > "$CONFIG_FILE"
