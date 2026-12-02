#!/usr/bin/env bash
set -euo pipefail

# 用法：GH_TOKEN=github_pat_xxx ./scripts/set-github-metadata.sh [owner/repo]
# Token 需要仓库 Administration 读写权限（经典 token 的 repo scope 也可以）。

REPO="${1:-kenote/shiqu}"
: "${GH_TOKEN:?请先 export GH_TOKEN=...}"

api() {
  curl -fsS \
    -H "Authorization: Bearer ${GH_TOKEN}" \
    -H "Accept: application/vnd.github+json" \
    -H "X-GitHub-Api-Version: 2022-11-28" \
    "$@"
}

api -X PATCH "https://api.github.com/repos/${REPO}" \
  -d '{"description":"自托管个人云盘：内容寻址去重、WebDAV、离线下载、分享、多用户与私密文件夹。Fastify + React + PostgreSQL + Docker。"}' >/dev/null

api -X PUT "https://api.github.com/repos/${REPO}/topics" \
  -d '{"names":["self-hosted","cloud-storage","webdav","fastify","react","typescript","postgresql","docker","file-sharing","personal-cloud","aria2","yt-dlp","vite","tailwindcss","pnpm","monorepo"]}' >/dev/null

echo "已更新 https://github.com/${REPO} 的 description 和 topics"
