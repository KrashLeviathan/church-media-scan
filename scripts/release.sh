#!/usr/bin/env bash
# Cuts a release: bumps the version in package.json, commits, tags vX.Y.Z and pushes.
# The tag push starts .github/workflows/deploy.yml, which tests and deploys it.
#
# Usage: npm run release -- patch|minor|major|<x.y.z>
set -euo pipefail

BUMP=${1:-}
if [[ -z "$BUMP" ]]; then
  echo "Usage: npm run release -- patch|minor|major|<x.y.z>" >&2
  exit 1
fi

branch=$(git rev-parse --abbrev-ref HEAD)
if [[ "$branch" != "main" ]]; then
  echo "Release from main (you are on $branch)." >&2
  exit 1
fi
if [[ -n "$(git status --porcelain)" ]]; then
  echo "Commit or stash your changes first." >&2
  exit 1
fi

git pull --ff-only
version=$(npm version "$BUMP" -m "Release v%s")
git push --follow-tags origin main

repo=$(gh repo view --json nameWithOwner -q .nameWithOwner 2>/dev/null || true)
echo "Pushed $version."
[[ -n "$repo" ]] && echo "Watch the deploy: https://github.com/$repo/actions/workflows/deploy.yml"
exit 0
