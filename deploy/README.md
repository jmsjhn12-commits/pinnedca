# Deploy (shared VPS, nginx + systemd)

- Code: `/opt/pinnedca` (from `git archive`), `npm ci --omit=dev` in `engine/`
- Data: `/var/lib/pinnedca` (database, logo cache, backups); `/opt/pinnedca/engine/data` is a symlink to it
- Settings: `/etc/pinnedca.env` (see `engine/.env.example`; `PORT=8791`, `DB_PATH=/var/lib/pinnedca/pinnedca.db`, `WEB_DIR=/opt/pinnedca/web`, a random `ADMIN_TOKEN`)
- Service: `pinnedca.service` → `/etc/systemd/system/`, user `pinnedca`
- nginx: `pinnedca.xyz.conf` → `/etc/nginx/conf.d/`; certificate with `certbot certonly --webroot -w /var/www/pinnedca-acme -d pinnedca.xyz -d www.pinnedca.xyz`

Update: upload a new `git archive`, unpack over `/opt/pinnedca` (keep `engine/node_modules` and the `data` link), `systemctl restart pinnedca`.
