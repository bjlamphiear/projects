#!/usr/bin/env bash
# One-time setup of the family site on a server that already runs its own Caddy
# (the "edge" stack). Run it from the lamphiear-family folder:
#
#   bash deploy/setup-server.sh
#
# What it does:
#   1. Creates .env with random secrets (if .env doesn't exist yet)
#   2. Joins the site to the edge Caddy's Docker network, so Caddy reaches it as family-site:3000
#   3. Builds and starts ONLY the site container (never the bundled caddy)
#   4. Checks the site answers and prints the Caddy block to add
# Safe to run again: it keeps an existing .env.
set -euo pipefail
cd "$(dirname "$0")/.."

EDGE_CONTAINER="${EDGE_CONTAINER:-caddy}"
SITE_BIND="${SITE_BIND:-3010}"     # host port 3000 is taken by zwavejs on this server
DOMAIN="${DOMAIN:-lamphiearfamily.com}"

say() { printf '\n\033[1m%s\033[0m\n' "$*"; }

command -v docker >/dev/null || { echo "Docker is not installed."; exit 1; }
docker compose version >/dev/null || { echo "The docker compose plugin is missing."; exit 1; }

# ---------- 1. .env ----------
if [ -f .env ]; then
  say "Keeping the existing .env"
else
  say "Creating .env"
  read -r -p "Email for certificate notices (ACME_EMAIL): " ACME_EMAIL
  ADMIN_PASSWORD="$(openssl rand -base64 18 | tr -d '/+=' | cut -c1-20)"
  COOP_API_KEY="$(openssl rand -hex 24)"
  umask 077
  sed -e "s|^DOMAIN=.*|DOMAIN=${DOMAIN}|" \
      -e "s|^ACME_EMAIL=.*|ACME_EMAIL=${ACME_EMAIL}|" \
      -e "s|^SITE_BIND=.*|SITE_BIND=${SITE_BIND}|" \
      -e "s|^ADMIN_PASSWORD=.*|ADMIN_PASSWORD=${ADMIN_PASSWORD}|" \
      -e "s|^COOP_API_KEY=.*|COOP_API_KEY=${COOP_API_KEY}|" \
      .env.example > .env
  chmod 600 .env
  echo "Admin password (for squares + egg logging): ${ADMIN_PASSWORD}"
  echo "It is also in .env as ADMIN_PASSWORD. Save it in your password manager."
fi

# ---------- 2. Docker network shared with the edge Caddy ----------
say "Finding the edge Caddy's Docker network"
EDGE_NETWORK="$(docker inspect "$EDGE_CONTAINER" -f '{{range $k, $v := .NetworkSettings.Networks}}{{$k}} {{end}}' 2>/dev/null | awk '{print $1}')"
if [ -z "$EDGE_NETWORK" ] || [ "$EDGE_NETWORK" = "host" ]; then
  echo "Could not find a Docker network for container '$EDGE_CONTAINER'."
  echo "The site will still listen on host port ${SITE_BIND}; point Caddy at host.docker.internal:${SITE_BIND} instead."
  rm -f docker-compose.override.yml
  UPSTREAM="host.docker.internal:${SITE_BIND}"
else
  echo "Edge network: $EDGE_NETWORK"
  cat > docker-compose.override.yml <<EOF
# Written by deploy/setup-server.sh. Puts the site on the edge Caddy's network.
services:
  site:
    networks:
      edge:
        aliases: [family-site]
networks:
  edge:
    external: true
    name: ${EDGE_NETWORK}
EOF
  UPSTREAM="family-site:3000"
fi

# ---------- 3. Build and start only the site ----------
say "Building and starting the site container"
docker compose up -d --build site

say "Waiting for the site to answer on port ${SITE_BIND}"
for _ in $(seq 1 30); do
  if curl -fsS "http://127.0.0.1:${SITE_BIND}/healthz" >/dev/null 2>&1; then echo "Site is up."; break; fi
  sleep 1
done
curl -fsS "http://127.0.0.1:${SITE_BIND}/healthz" >/dev/null || { echo "Site did not start. Check: docker compose logs site"; exit 1; }

# ---------- 4. Next step ----------
say "Next: add this block to the edge Caddyfile"
sed "s|family-site:3000|${UPSTREAM}|" deploy/Caddyfile.family-site
cat <<EOF

Then validate and reload Caddy:
  cp /home/bl/docker/edge/caddy/Caddyfile /home/bl/docker/edge/caddy/Caddyfile.bak-\$(date +%F)
  docker exec ${EDGE_CONTAINER} caddy validate --config /etc/caddy/Caddyfile
  docker exec ${EDGE_CONTAINER} caddy reload --config /etc/caddy/Caddyfile
EOF
