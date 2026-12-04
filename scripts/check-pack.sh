#!/bin/sh
# Proves the packed tarball holds only what it should: dist/**, README.md, LICENSE, CHANGELOG.md and
# package.json. No src, tests or config, no workspace: ranges, and no import of @laudrohq/contracts
# (it is bundled). Needs `pnpm build` first. Run from the repo root: sh scripts/check-pack.sh
set -eu

root="$(cd "$(dirname "$0")/.." && pwd)"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

(cd "$root" && pnpm pack --pack-destination "$tmp" >/dev/null)
tgz="$(ls "$tmp"/laudrohq-sdk-*.tgz)"
bad="$(tar tzf "$tgz" | sed 's#^package/##' | grep -v -E '^(dist/.+|README\.md|LICENSE|CHANGELOG\.md|package\.json)$' || true)"
if [ -n "$bad" ]; then
  echo "FAIL: unexpected files in the tarball:" >&2
  echo "$bad" >&2
  exit 1
fi
for need in README.md LICENSE package.json dist/index.js dist/index.d.ts dist/core.js dist/core.d.ts dist/next.js dist/next.d.ts dist/forms.js dist/forms.d.ts; do
  if ! tar tzf "$tgz" | grep -qx "package/$need"; then
    echo "FAIL: $need is missing from the tarball" >&2
    exit 1
  fi
done
tar xzf "$tgz" -C "$tmp"
if grep -q 'workspace:' "$tmp/package/package.json"; then
  echo "FAIL: workspace: range in package.json" >&2
  exit 1
fi
if grep -rqE "['\"]@laudrohq/contracts['\"/]" "$tmp/package/dist"; then
  echo "FAIL: dist imports @laudrohq/contracts; it must be bundled" >&2
  exit 1
fi
if grep -q '"@laudrohq/contracts"' "$tmp/package/package.json" && node -e 'const p=require(process.argv[1]);process.exit((p.dependencies||{})["@laudrohq/contracts"]?0:1)' "$tmp/package/package.json"; then
  echo "FAIL: @laudrohq/contracts is a runtime dependency; it must stay a dev dependency" >&2
  exit 1
fi
# Every path in exports and types must be a file in the tarball (npm ignores publishConfig.exports).
missing="$(node -e '
const fs = require("fs"), path = require("path");
const dir = process.argv[1];
const p = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
const paths = [p.types];
for (const e of Object.values(p.exports)) paths.push(...Object.values(e));
console.log(paths.filter((f) => !f || !fs.existsSync(path.join(dir, f))).join(" "));
' "$tmp/package")"
if [ -n "$missing" ]; then
  echo "FAIL: exports or types point at missing files: $missing" >&2
  exit 1
fi
echo "sdk tarball ok"
