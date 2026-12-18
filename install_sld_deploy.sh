#!/usr/bin/env bash
# One-time installation on the Hostinger VPS.
set -euo pipefail
install -d -m 700 /var/lib/sld-deploy
cat > /usr/local/sbin/sld-deploy <<'COMMAND'
#!/usr/bin/env bash
set -euo pipefail
if [[ ${1:-} == --service ]]; then
  cd /var/www/sld_system
  git fetch origin refs/heads/main:refs/remotes/origin/main
  sha=$(git rev-parse refs/remotes/origin/main)
  script=$(mktemp /var/lib/sld-deploy/release.XXXXXXXX)
  trap 'rm -f "$script"' EXIT
  git show "$sha:deploy_release.sh" > "$script"
  bash "$script" "$sha"
else
  echo 'Deploying GitHub main. Live progress: journalctl -fu sld-deploy'
  result=0
  systemctl start sld-deploy.service || result=$?
  journalctl -u sld-deploy.service -n 10 --no-pager
  exit "$result"
fi
COMMAND
chmod 755 /usr/local/sbin/sld-deploy
cat > /etc/systemd/system/sld-deploy.service <<'UNIT'
[Unit]
Description=Publish SLD frontend and backend from GitHub main
After=network-online.target nginx.service pm2-root.service
[Service]
Type=oneshot
ExecStart=/usr/local/sbin/sld-deploy --service
TimeoutStartSec=infinity
UNIT
systemctl daemon-reload
