#!/usr/bin/env bash
# Checks the generated data against the decompiled source in DARKTIDE_SOURCE (default: the newest
# checkout next to this repo). It fails only when that revision would change the data: `make check`
# fails against it, or regenerating from it changes a tracked file. A revision that changes nothing
# passes, and the pin may stay where it is. The hourly engine-drift workflow runs this.
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

SOURCE="${DARKTIDE_SOURCE:-../Darktide-Source-Code}"
MANIFEST="data/ground-truth/source-snapshots/manifest.json"

pinned=$(node -p "require('./$MANIFEST').git_revision")
head=$(git -C "$SOURCE" rev-parse HEAD)
subject=$(git -C "$SOURCE" log -1 --format=%s)

if [ "$pinned" = "$head" ]; then
  echo "source check: the manifest pins $head ($subject)"
  exit 0
fi

if [ -n "$(git status --porcelain)" ]; then
  echo "ERROR: the worktree has changes; commit or stash them before regenerating against $head"
  exit 1
fi

# Point the manifest at the new revision but keep its id, so the regenerated records keep their
# source_snapshot_id and only real data changes show up in the diff.
trap 'git checkout -q -- "$MANIFEST"' EXIT
node -e '
  const fs = require("fs");
  const [file, revision] = process.argv.slice(1);
  const manifest = JSON.parse(fs.readFileSync(file, "utf8"));
  manifest.git_revision = revision;
  fs.writeFileSync(file, JSON.stringify(manifest, null, 2) + "\n");
' "$MANIFEST" "$head"

echo "source check: regenerating against $head ($subject), pinned $pinned"
if ! GROUND_TRUTH_SOURCE_ROOT="$SOURCE" make check; then
  echo "ERROR: make check fails against $head ($subject); regenerate the data and pin that revision"
  exit 1
fi

changed=$(git status --porcelain -- . ":(exclude)$MANIFEST" | awk '{print $2}')
if [ -n "$changed" ]; then
  count=$(printf '%s\n' "$changed" | wc -l)
  list=$(printf '%s\n' "$changed" | paste -sd ' ')
  echo "ERROR: regenerating against $head ($subject) changes $count tracked files: $list"
  echo "Regenerate the data and pin that revision (git diff shows the changes)."
  exit 1
fi

echo "source check: $head ($subject) changes no generated data; the pin $pinned can stay"
