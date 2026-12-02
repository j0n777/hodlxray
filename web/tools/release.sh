#!/usr/bin/env bash
# Builds the deploy branch `site` from web/: scripts and styles go into a folder named after the
# commit, so browsers and the CDN never serve a mix of old and new files.
# Usage (from the repository root): web/tools/release.sh <empty-build-dir>
set -euo pipefail
build="$1"
[ -d "$build" ] && [ -z "$(ls -A "$build")" ] || { echo "give an empty directory"; exit 2; }
ver="r$(git rev-parse --short HEAD)"
mkdir -p "$build/$ver"
cp web/index.html web/setup.html web/.htaccess "$build/"
cp -r web/js web/img web/style.css "$build/$ver/"
sed -i "s#href=\"style.css\"#href=\"$ver/style.css\"#; s#src=\"js/app.js\"#src=\"$ver/js/app.js\"#; s#\"img/#\"$ver/img/#g" "$build/index.html"
sed -i "s#href=\"style.css\"#href=\"$ver/style.css\"#; s#\"img/#\"$ver/img/#g" "$build/setup.html"
grep -q "$ver/js/app.js" "$build/index.html"
grep -q "$ver/style.css" "$build/setup.html"
node web/tools/offline.mjs "$build/hodlxray.html"
export GIT_INDEX_FILE="${build%/}.index"
git read-tree --empty
git --work-tree="$build" add -A
tree=$(git write-tree)
parent=$(git rev-parse --verify -q refs/heads/site || true)
commit=$(git -c user.name="${GIT_AUTHOR_NAME:-release}" -c user.email="${GIT_AUTHOR_EMAIL:-noreply@anthropic.com}" commit-tree "$tree" ${parent:+-p "$parent"} -m "Release $ver")
git update-ref refs/heads/site "$commit"
echo "site -> $commit ($ver)"
