#!/usr/bin/env bash
# Invoked by the VPS deployment service with the fetched origin/main commit.
set -euo pipefail
repo=/var/www/sld_system
site=/var/www/sld-frontend
api_sites=/etc/nginx/sites-available
config=$(readlink -e /etc/nginx/sites-enabled/sld-backend)
[[ $config == "$api_sites/sld-backend" ]]
commit=$(git -C "$repo" rev-parse --verify "${1:?Missing release commit}^{commit}")
exec 9>/run/lock/sld-publish-frontend.lock
flock -n 9 || { echo 'Another publication is running.' >&2; exit 1; }
state=/var/lib/sld-deploy
mkdir -p "$state" /var/www/sld-api/releases
work=$(mktemp -d)
previous_web=$(readlink -e "$site/current")
cp -p "$config" "$work/previous.conf"
active=$(sed -nE 's@^\s*proxy_pass http://127\.0\.0\.1:(5000|5101|5102);\s*$@\1@p' "$config")
case "$active" in
  5000) old=sld-backend; port=5101 ;;
  5101) old=sld-api-5101; port=5102 ;;
  5102) old=sld-api-5102; port=5101 ;;
  *) echo 'Unexpected API proxy configuration' >&2; exit 1 ;;
esac
name=sld-api-$port
changed_config=0
changed_web=0
started=0
complete=0
replace_link() {
  ln -s "$1" "$site/.switch-$$"
  mv -Tf "$site/.switch-$$" "$site/current"
}
install_config() {
  install -m 644 "$1" "$config.new"
  mv -Tf "$config.new" "$config"
}
cleanup() {
  result=$?
  trap - EXIT
  if (( ! complete )); then
    if (( changed_web )); then replace_link "$previous_web"; fi
    if (( changed_config )); then
      install_config "$work/previous.conf"
      nginx -t && systemctl reload nginx || { echo 'Proxy rollback needs inspection; both processes retained.' >&2; exit 1; }
    fi
    if (( started && ! changed_config )); then pm2 delete "$name" && pm2 save; fi
  fi
  rm -rf -- "$work"
  exit "$result"
}
trap cleanup EXIT
health() {
  curl -fsS --max-time 4 "$@" | jq -e --arg sha "$commit" '.dbConnected == true and .release == $sha' >/dev/null
}
if [[ -f $state/live ]] && [[ $(cat "$state/live") == "$commit" ]] &&
   [[ ${previous_web##*/} == "${commit:0:12}."* ]] &&
   health "http://127.0.0.1:$active/api/health"; then
  echo "Already serving $commit"; exit 0
fi
# An old worker can still be serving an upload after a graceful nginx reload.
if ps -C nginx -o args= | grep -q 'worker process is shutting down'; then
  echo 'Previous connections are draining; retry the deployment shortly.' >&2; exit 1
fi
git -C "$repo" show "$commit:publish_frontend.sh" > "$work/frontend.sh"
bash "$work/frontend.sh" --stage "$commit" | tee "$work/build.log"
web=$(tail -1 "$work/build.log")
[[ $web == "$site/releases/${commit:0:12}."* && -s "$web/index.html" ]]
release=$(mktemp -d "/var/www/sld-api/releases/${commit:0:12}.XXXXXXXX")
git -C "$repo" archive "$commit" backend ':!backend/node_modules' ':!backend/logs' ':!backend/uploads' | tar -x -C "$work"
chmod 711 "$work"
chown -R nobody:nogroup "$work/backend"
(
  cd "$work/backend"
  runuser -u nobody -- env HOME="$PWD" nice -n 15 npm ci --omit=dev --no-audit --no-fund
  node --check server.js
)
mv "$work/backend" "$release/backend"
chown -R root:root "$release/backend"
for item in .env logs uploads; do
  test -e "$repo/backend/$item"
  ln -s "$repo/backend/$item" "$release/backend/$item"
done
ln -s "$repo/uploads" "$release/uploads"
if pm2 describe "$name" >/dev/null 2>&1; then pm2 delete "$name"; fi
PORT="$port" SLD_BIND_ADDRESS=127.0.0.1 SLD_DEPLOY_SHA="$commit" NODE_OPTIONS=--max-old-space-size=1536 \
  pm2 start "$release/backend/server.js" --cwd "$release/backend" --name "$name" --max-memory-restart 1500M
started=1
for ((i=0; i<60; i++)); do
  if health "http://127.0.0.1:$port/api/health" 2>/dev/null; then break; fi
  sleep 1
done
health "http://127.0.0.1:$port/api/health"
pm2 save
cp -p "$config" "$state/pre-deploy-nginx.conf"
sed "s@proxy_pass http://127.0.0.1:$active;@proxy_pass http://127.0.0.1:$port;@" "$config" > "$work/next.conf"
changed_config=1
install_config "$work/next.conf"
nginx -t
systemctl reload nginx
for ((i=0; i<15; i++)); do
  if health --resolve api.sldsystem.com:443:127.0.0.1 https://api.sldsystem.com/api/health; then break; fi
  sleep 1
done
health --resolve api.sldsystem.com:443:127.0.0.1 https://api.sldsystem.com/api/health
replace_link "$web"
changed_web=1
for host in sldsystem.com www.sldsystem.com; do
  curl -fsS --max-time 10 --resolve "$host:443:127.0.0.1" "https://$host/login" -o "$work/served.html"
  cmp "$work/served.html" "$web/index.html"
done
echo "$commit" > "$state/live.new"
mv "$state/live.new" "$state/live"
complete=1
# Keep the previous backend until nginx has finished requests routed to it.
for ((i=0; i<60; i++)); do
  if ! ps -C nginx -o args= | grep -q 'worker process is shutting down'; then
    pm2 delete "$old"
    pm2 save
    break
  fi
  sleep 1
done
echo "Serving $commit (API $port, frontend $web)"
