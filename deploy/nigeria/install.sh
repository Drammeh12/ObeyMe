#!/usr/bin/env bash
# ObeyMe in Nigeria, in one command, on a fresh Ubuntu 22.04 or 24.04 server.
#
#   curl -fsSL https://raw.githubusercontent.com/Drammeh12/ObeyMe/main/deploy/nigeria/install.sh | sudo bash -s -- ai.example.ng "Lagos"
#
#   1st value: the address people will open (its DNS A record must point to this server first)
#   2nd value: where the server is, shown to people (e.g. "Lagos, Lineserve")
#   3rd value (optional): the AI model to run here (default qwen2.5:1.5b, needs about 4 GB of memory)
#
# Running it again updates ObeyMe and keeps everything (data, keys, model).
set -euo pipefail

DOMAIN="${1:-}"
PLACE="${2:-Lagos, Nigeria}"
MODEL="${3:-qwen2.5:1.5b}"
DIR=/opt/obeyme
REPO=https://github.com/Drammeh12/ObeyMe.git

say() { printf '\n\033[1;34m%s\033[0m\n' "$*"; }
die() { printf '\n\033[1;31m%s\033[0m\n' "$*" >&2; exit 1; }

[ "$(id -u)" = 0 ] || die "Run it with sudo."
[ -n "$DOMAIN" ] || die "Give the address first, for example: sudo bash install.sh ai.example.ng \"Lagos\""
printf '%s' "$DOMAIN" | grep -Eq '^[A-Za-z0-9.-]+\.[A-Za-z]{2,}$' || die "That address does not look right: $DOMAIN"
printf '%s' "$MODEL" | grep -Eq '^[A-Za-z0-9._:/-]{1,100}$' || die "That model name does not look right: $MODEL"
case "$PLACE" in *[\"\$\`\\]*) die "Leave quotes, \$ and backslashes out of the place." ;; esac

say "1/5  Installing what ObeyMe needs (git, Docker)"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq git curl openssl ca-certificates >/dev/null
if ! command -v docker >/dev/null 2>&1; then curl -fsSL https://get.docker.com | sh >/dev/null; fi
systemctl enable --now docker >/dev/null 2>&1 || true

say "2/5  Getting ObeyMe"
if [ -d "$DIR/.git" ]; then git -C "$DIR" pull -q --ff-only; else git clone -q "$REPO" "$DIR"; fi
cd "$DIR/deploy/nigeria"

say "3/5  Settings (kept in $DIR/deploy/nigeria/.env, readable by root only)"
if [ ! -f .env ]; then
  umask 077
  cat > .env <<EOF
DOMAIN=$DOMAIN
OBEYME_PUBLIC_URL=https://$DOMAIN
OBEYME_LOCATION=nigeria
OBEYME_PLACE=$PLACE
OBEYME_LOCAL_MODEL=$MODEL
OBEYME_DATA_KEY=$(openssl rand -base64 32)
OBEYME_HOSTED=0
EOF
  echo "Made a new master key. Copy the OBEYME_DATA_KEY line from .env somewhere safe: without it, backups cannot be opened."
else
  echo "Keeping your existing settings and master key."
fi

if command -v ufw >/dev/null 2>&1 && ufw status | grep -q active; then ufw allow 80/tcp >/dev/null; ufw allow 443/tcp >/dev/null; fi

say "4/5  Starting ObeyMe, the model and HTTPS"
docker compose up -d --build

say "5/5  Downloading the model ($MODEL). This can take a few minutes."
docker compose logs -f model 2>/dev/null | grep -Ev '^\s*$' | tail -n 3 || true
for i in $(seq 1 60); do docker compose exec -T obeyme node -e "fetch('http://127.0.0.1:4700/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" 2>/dev/null && break; sleep 2; done

CODE=$(docker compose logs obeyme 2>/dev/null | grep -o 'setup code: [^ ]*' | tail -n 1 | cut -d' ' -f3 || true)
say "Done. ObeyMe runs at https://$DOMAIN"
if [ -n "$CODE" ]; then
  echo "Open it and register your company with this one-time setup code: $CODE"
else
  echo "Already set up. To see the logs: cd $DIR/deploy/nigeria && docker compose logs obeyme"
fi
echo "The model $MODEL runs on this server and is connected as \"assistant\", in Nigeria, up to Level 4."
