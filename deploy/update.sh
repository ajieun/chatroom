#!/usr/bin/env bash
set -Eeuo pipefail
APP_DIR="${APP_DIR:-/opt/youyou-chatroom}"
[[ "$(id -u)" -eq 0 ]] || { echo '请使用 root 执行：sudo bash deploy/update.sh' >&2; exit 1; }
[[ -d "$APP_DIR/.git" ]] || { echo "找不到仓库：$APP_DIR" >&2; exit 1; }
git -C "$APP_DIR" pull --ff-only
cd "$APP_DIR"
docker compose up -d --build --remove-orphans
docker compose ps
