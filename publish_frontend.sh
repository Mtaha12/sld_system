#!/usr/bin/env bash
# On the VPS, publish the frontend from GitHub main, or just test the build.
set -euo pipefail
case "${1:-}" in
  ''|--check-only|--stage) ;;
  *) echo "Usage: sld-publish-frontend [--check-only]" >&2; exit 2 ;;
esac
repo=/var/www/sld_system
site=/var/www/sld-frontend
if [[ ${1:-} == --stage ]]; then
  # The full deployment already owns the publish lock.
  commit=$(git -C "$repo" rev-parse --verify "${2:?Missing release commit}^{commit}")
else
  exec 9>/run/lock/sld-publish-frontend.lock
  flock -n 9 || { echo 'Another frontend deployment is running.' >&2; exit 1; }
  git -C "$repo" fetch origin main
  commit=$(git -C "$repo" rev-parse FETCH_HEAD)
fi
work=$(mktemp -d)
links=$(mktemp -d "$site/.publish.XXXXXXXX")
trap 'rm -rf -- "$work" "$links"' EXIT
git -C "$repo" archive "$commit:frontend" | tar -x -C "$work"
for file in .env .env.production .env.local .env.production.local; do
  if [[ -f "$repo/frontend/$file" ]]; then cp "$repo/frontend/$file" "$work/$file"; fi
done
chown -R nobody:nogroup "$work"
(
  cd "$work"
  builder=(runuser -u nobody -- env HOME="$work" NODE_OPTIONS=--max-old-space-size=1024 nice -n 15)
  "${builder[@]}" npm ci --include=dev --no-audit --no-fund
  "${builder[@]}" npm run build
  node --input-type=module <<'JS'
import fs from 'node:fs';
const html = fs.readFileSync('dist/index.html', 'utf8');
const assets = [...html.matchAll(/(?:href|src)="(\/assets\/[^"]+)"/g)];
if (!assets.length) throw new Error('No entry assets in index.html');
for (const [, asset] of assets) {
  if (!fs.statSync('dist' + asset).size) throw new Error('Empty asset: ' + asset);
}
JS
)
if [[ ${1:-} == --check-only ]]; then echo "Build verified for $commit"; exit 0; fi
previous=$(readlink -e "$site/current")
release=$(mktemp -d "$site/releases/${commit:0:12}.XXXXXXXX")
cp -R "$work/dist/." "$release/"
# Keep lazy-loaded chunks reachable for tabs opened before deployment.
cp -aln "$previous/assets/." "$release/assets/"
chmod -R u=rwX,go=rX "$release"
if [[ ${1:-} == --stage ]]; then echo "$release"; exit 0; fi
ln -s "$previous" "$links/rollback"
ln -s "$release" "$links/new"
mv -Tf "$links/new" "$site/current"
if ! curl -fsS --max-time 15 --resolve sldsystem.com:443:127.0.0.1 \
  https://sldsystem.com/login -o "$links/served.html" || ! cmp -s "$links/served.html" "$release/index.html"; then
  mv -Tf "$links/rollback" "$site/current"
  echo 'Site verification failed. Previous release restored.' >&2
  exit 1
fi
echo "Published $commit. Previous release: $previous"
