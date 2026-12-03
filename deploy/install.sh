#!/usr/bin/env bash
# 从 GitHub 一键引导部署（可选）：下载本脚本后在服务器执行。
# 用法：
#   sudo REPO_URL=https://github.com/user/repo.git DOMAIN=chat.example.com EMAIL=me@example.com bash install.sh
set -Eeuo pipefail

REPO_URL="${REPO_URL:-}"
APP_DIR="${APP_DIR:-/opt/youyou-chatroom}"
BRANCH="${BRANCH:-main}"
DOMAIN="${DOMAIN:-}"
EMAIL="${EMAIL:-}"
PORT="${PORT:-3000}"

die() { echo "错误：$*" >&2; exit 1; }
[[ "$(id -u)" -eq 0 ]] || die '请使用 root 执行：sudo bash deploy/install.sh'
[[ -n "$REPO_URL" ]] || die '请设置 REPO_URL，例如 https://github.com/用户名/仓库名.git'
[[ "$REPO_URL" =~ ^(https://github\.com/[^[:space:]]+\.git|git@github\.com:[^[:space:]]+\.git)$ ]] || die 'REPO_URL 仅接受 GitHub HTTPS/SSH 克隆地址。'
[[ "$APP_DIR" == /* && "$APP_DIR" != '/' ]] || die 'APP_DIR 必须是非根目录的绝对路径。'
[[ "$BRANCH" =~ ^[A-Za-z0-9._/-]+$ ]] || die 'BRANCH 格式不合法。'

export DEBIAN_FRONTEND=noninteractive
apt-get update
apt-get install -y ca-certificates curl git
mkdir -p "$(dirname "$APP_DIR")"
if [[ -d "$APP_DIR/.git" ]]; then
  git -C "$APP_DIR" remote set-url origin "$REPO_URL"
  git -C "$APP_DIR" fetch --prune origin "$BRANCH"
  git -C "$APP_DIR" checkout -B "$BRANCH" "origin/$BRANCH"
else
  [[ ! -e "$APP_DIR" || -z "$(ls -A "$APP_DIR" 2>/dev/null || true)" ]] || die "$APP_DIR 已存在且非空，请更换 APP_DIR。"
  git clone --branch "$BRANCH" --depth 1 "$REPO_URL" "$APP_DIR"
fi
cd "$APP_DIR"
[[ -f deploy/deploy.sh ]] || die '仓库中找不到 deploy/deploy.sh'
# 代码已由本脚本拉取到 APP_DIR，因此传空的 REPO_URL 让 deploy.sh 直接使用当前克隆目录
REPO_URL='' DOMAIN="$DOMAIN" EMAIL="$EMAIL" PORT="$PORT" APP_DIR="$APP_DIR" bash deploy/deploy.sh