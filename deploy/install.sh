#!/usr/bin/env bash
set -Eeuo pipefail

REPO_URL="${REPO_URL:-}"
APP_DIR="${APP_DIR:-/opt/youyou-chatroom}"
BRANCH="${BRANCH:-main}"
DOMAIN="${DOMAIN:-}"
EMAIL="${EMAIL:-}"
PORT="${PORT:-3000}"

[[ "$(id -u)" -eq 0 ]] || { echo '请使用 root 执行：sudo bash deploy/install.sh' >&2; exit 1; }
[[ -n "$REPO_URL" ]] || { echo '请设置 REPO_URL，例如 https://github.com/用户名/仓库.git' >&2; exit 1; }
[[ "$REPO_URL" =~ ^(https://github\.com/[^[:space:]]+\.git|git@github\.com:[^[:space:]]+\.git)$ ]] || { echo 'REPO_URL 仅接受 GitHub HTTPS/SSH 克隆地址。' >&2; exit 1; }
[[ "$APP_DIR" == /* && "$APP_DIR" != '/' ]] || { echo 'APP_DIR 必须是非根目录的绝对路径。' >&2; exit 1; }
[[ "$BRANCH" =~ ^[A-Za-z0-9._/-]+$ ]] || { echo 'BRANCH 格式不合法。' >&2; exit 1; }
[[ "$PORT" =~ ^[0-9]+$ ]] && (( PORT > 0 && PORT < 65536 )) || { echo 'PORT 必须在 1-65535 之间。' >&2; exit 1; }

apt-get update
apt-get install -y ca-certificates curl git
mkdir -p "$(dirname "$APP_DIR")"
if [[ -d "$APP_DIR/.git" ]]; then
  git -C "$APP_DIR" remote set-url origin "$REPO_URL"
  git -C "$APP_DIR" fetch --prune origin "$BRANCH"
  git -C "$APP_DIR" checkout -B "$BRANCH" "origin/$BRANCH"
else
  [[ ! -e "$APP_DIR" || -z "$(ls -A "$APP_DIR" 2>/dev/null || true)" ]] || { echo "$APP_DIR 已存在且非空，不是 Git 仓库；请更换 APP_DIR。" >&2; exit 1; }
  git clone --branch "$BRANCH" --depth 1 "$REPO_URL" "$APP_DIR"
fi
cd "$APP_DIR"
[[ -f deploy/deploy.sh ]] || { echo '仓库中找不到 deploy/deploy.sh' >&2; exit 1; }
REPO_URL="$REPO_URL" APP_DIR="$APP_DIR" BRANCH="$BRANCH" DOMAIN="$DOMAIN" EMAIL="$EMAIL" PORT="$PORT" bash deploy/deploy.sh
