#!/usr/bin/env bash
# 更新已部署实例：快进拉取代码并重建容器。
# 用法：sudo APP_DIR=/opt/youyou-chatroom bash deploy/update.sh
set -Eeuo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SOURCE_DIR="$(dirname "$SCRIPT_DIR")"
APP_DIR="${APP_DIR:-$SOURCE_DIR}"

[[ "$(id -u)" -eq 0 ]] || { echo '请使用 root 执行：sudo bash deploy/update.sh' >&2; exit 1; }
[[ -d "$APP_DIR/.git" ]] || { echo "找不到 Git 仓库：$APP_DIR" >&2; exit 1; }
[[ -f "$APP_DIR/docker-compose.yml" ]] || { echo "找不到 docker-compose.yml：$APP_DIR" >&2; exit 1; }

cd "$APP_DIR"
echo '== 拉取最新代码 =='
git pull --ff-only
echo '== 重建并重启容器 =='
docker compose up -d --build --remove-orphans
docker compose exec -T -u root chatroom sh -c 'mkdir -p /app/uploads && chown -R node:node /app/uploads' >/dev/null 2>&1 || true
docker compose ps
echo '== 健康检查 =='
docker compose exec -T chatroom node -e "fetch('http://127.0.0.1:3000/ready').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" && echo '服务正常。'