#!/usr/bin/env bash
# One-command installer for Ubuntu/Debian (run as root on the target server).
#   sudo DOMAIN=app.example.com ADMIN_EMAIL=you@example.com ./deploy/install.sh
# Without DOMAIN the app listens on http://<server-ip> (no TLS). Re-running is safe (idempotent).
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "Run as root (sudo)."; exit 1; }
DOMAIN="${DOMAIN:-}"; ADMIN_EMAIL="${ADMIN_EMAIL:-admin@localhost.invalid}"; ADMIN_USER="${ADMIN_USER:-admin}"
APP_DIR=/opt/hotel-ai; SRC="$(cd "$(dirname "$0")/.." && pwd)"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq; apt-get install -y -qq curl ca-certificates gnupg nginx build-essential python3 openssl ufw rsync sqlite3 unattended-upgrades fail2ban >/dev/null
if ! command -v node >/dev/null || [ "$(node -v | cut -d. -f1 | tr -d v)" -lt 20 ]; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash - >/dev/null; apt-get install -y -qq nodejs >/dev/null; fi
id hotelai >/dev/null 2>&1 || useradd --system --home "$APP_DIR" --shell /usr/sbin/nologin hotelai
mkdir -p "$APP_DIR/data"; rsync -a --delete --exclude data --exclude .env --exclude node_modules "$SRC/" "$APP_DIR/" 2>/dev/null || { cp -a "$SRC/." "$APP_DIR/"; }
cd "$APP_DIR"; node scripts/patch-app.js; npm ci --omit=dev --silent || npm install --omit=dev --silent
if [ ! -f .env ]; then
  BASE="http://$(hostname -I | awk '{print $1}')"; [ -n "$DOMAIN" ] && BASE="https://$DOMAIN"
  { sed -e "s|^BASE_URL=.*|BASE_URL=$BASE|" -e "s|^SECRET_KEY=.*|SECRET_KEY=$(openssl rand -hex 32)|" .env.example
    echo "DB_FILE=$APP_DIR/data/app.db"; echo "PORT=3000"; } > .env
fi
chown -R hotelai:hotelai "$APP_DIR"; chmod 600 .env; chmod 700 data
cp deploy/hotel-ai.service /etc/systemd/system/hotel-ai.service; systemctl daemon-reload; systemctl enable --now hotel-ai
for i in $(seq 1 20); do curl -fs localhost:3000/healthz >/dev/null && break; sleep 1; done
CREDS=""
if [ -z "$(sqlite3 data/app.db 'select 1 from licenses limit 1' 2>/dev/null || true)" ]; then
  PW="$(openssl rand -base64 18 | tr -d '/+=' | cut -c1-16)A1!"
  CREDS=$(sudo -u hotelai env DB_FILE="$APP_DIR/data/app.db" node scripts/create-account.js "$ADMIN_USER" "$ADMIN_EMAIL" "$PW")
fi
# administrator (e-mail + initial password, valid 72 h, must be changed at first sign-in); e-mailed if SMTP_* is set in .env
ADMIN_OUT=""
if [ -z "$(sqlite3 data/app.db 'select 1 from admins limit 1' 2>/dev/null || true)" ]; then
  ADMIN_OUT=$(sudo -u hotelai env DB_FILE="$APP_DIR/data/app.db" node --env-file=.env scripts/create-admin.js "$ADMIN_EMAIL" 2>&1 || true)
fi
SN="${DOMAIN:-_}"
sed "s|__SERVER_NAME__|$SN|" deploy/nginx.conf > /etc/nginx/sites-available/hotel-ai; ln -sf /etc/nginx/sites-available/hotel-ai /etc/nginx/sites-enabled/hotel-ai; rm -f /etc/nginx/sites-enabled/default
nginx -t && systemctl reload nginx
if [ -n "$DOMAIN" ]; then apt-get install -y -qq certbot python3-certbot-nginx >/dev/null
  certbot --nginx -d "$DOMAIN" -m "$ADMIN_EMAIL" --agree-tos --no-eff-email --redirect -n || echo "!! certbot failed - check that DNS for $DOMAIN points to this server, then re-run."; fi
# firewall: SSH (change the port here if yours differs), HTTP/HTTPS only; automatic OS security updates; brute-force protection for SSH
SSHP=$(awk '/^[[:space:]]*Port[[:space:]]+[0-9]+/{print $2; exit}' /etc/ssh/sshd_config 2>/dev/null); ufw allow "${SSHP:-22}/tcp" >/dev/null; ufw allow 80/tcp >/dev/null; ufw allow 443/tcp >/dev/null; ufw --force enable >/dev/null || true
printf 'APT::Periodic::Update-Package-Lists "1";\nAPT::Periodic::Unattended-Upgrade "1";\nUnattended-Upgrade::Automatic-Reboot "false";\n' > /etc/apt/apt.conf.d/20auto-upgrades
systemctl enable --now fail2ban >/dev/null 2>&1 || true
# daily DB backup (14 days)
cat > /etc/cron.daily/hotel-ai-backup <<'B'
#!/bin/sh
mkdir -p /var/backups/hotel-ai; sqlite3 /opt/hotel-ai/data/app.db ".backup /var/backups/hotel-ai/app-$(date +%F).db" 2>/dev/null || cp /opt/hotel-ai/data/app.db /var/backups/hotel-ai/app-$(date +%F).db
find /var/backups/hotel-ai -mtime +14 -delete
B
chmod +x /etc/cron.daily/hotel-ai-backup
echo; echo "=== Hotel AI Visibility is running: ${DOMAIN:+https://$DOMAIN}${DOMAIN:-http://<server-ip>} ==="; systemctl is-active hotel-ai
[ -n "$CREDS" ] && echo "Account created (store it safely, shown only once): $CREDS" || echo "Existing accounts kept. Create more: sudo -u hotelai env DB_FILE=$APP_DIR/data/app.db node $APP_DIR/scripts/create-account.js <user> <email> [password]"
[ -n "$ADMIN_OUT" ] && echo "$ADMIN_OUT" || echo "Administrator exists. Reset password: sudo -u hotelai env DB_FILE=$APP_DIR/data/app.db node --env-file=$APP_DIR/.env $APP_DIR/scripts/create-admin.js <email> --reset"
