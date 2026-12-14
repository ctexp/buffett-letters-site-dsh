#!/usr/bin/env bash
# Push this project to GitHub and (optionally) publish it with Cloudflare Pages.
#
# Usage:
#   scripts/deploy.sh <github-repo-url> [branch]
#
# Examples:
#   scripts/deploy.sh git@github.com:USER/buffett-letters-site.git main
#   scripts/deploy.sh https://github.com/USER/buffett-letters-site.git main
#
# Before running, make sure a credential exists for the host:
#   * SSH:  ssh -T git@github.com   should greet you by name
#   * HTTPS: export GITHUB_TOKEN=...    (used once via an askpass helper below)
#
# Cloudflare Pages is meant to be connected to the repository in the dashboard,
# so that every push redeploys automatically. See README.md for the settings.

set -euo pipefail

REPO_URL="${1:-}"
BRANCH="${2:-main}"

if [[ -z "$REPO_URL" ]]; then
  echo "usage: $0 <github-repo-url> [branch]" >&2
  exit 2
fi

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

SOURCE_DIR="${BERKSHIRE_SOURCE:-}"
if [[ -z "$SOURCE_DIR" ]]; then
  echo "请先设置 BERKSHIRE_SOURCE，指向本地 Berkshire_Hathaway_Letters 源目录。" >&2
  exit 2
fi

echo "==> rebuilding content and dist"
python3 scripts/build_letters.py \
  --src "$SOURCE_DIR" \
  --out .
python3 scripts/build_site.py

echo "==> checking for uncommitted changes"
if [[ -n "$(git status --porcelain)" ]]; then
  git add -A
  git commit -m "重新构建内容与站点产物"
fi

echo "==> configuring remote"
if git remote get-url origin >/dev/null 2>&1; then
  git remote set-url origin "$REPO_URL"
else
  git remote add origin "$REPO_URL"
fi

echo "==> pushing $BRANCH"
if [[ "$REPO_URL" == https://* && -n "${GITHUB_TOKEN:-}" ]]; then
  # One-shot token auth; the token is never written to git config.
  GIT_ASKPASS="$(mktemp)"
  printf '#!/bin/sh\necho "%s"\n' "$GITHUB_TOKEN" >"$GIT_ASKPASS"
  chmod +x "$GIT_ASKPASS"
  GIT_USERNAME="x-access-token" GIT_ASKPASS="$GIT_ASKPASS" \
    git -c credential.helper= push -u origin "$BRANCH"
  rm -f "$GIT_ASKPASS"
else
  git push -u origin "$BRANCH"
fi

echo
echo "push 完成。接下来在 Cloudflare Dashboard 连接该仓库："
echo "  Workers & Pages → Create → Pages → Connect to Git"
echo "  Framework preset      : None"
echo "  Build command         : （留空）"
echo "  Build output directory: dist"
echo "  Root directory        : （仓库根目录就是站点，留空）"
echo
echo "之后每次 git push 都会自动重新发布。"
