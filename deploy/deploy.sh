#!/usr/bin/env bash
set -Eeuo pipefail

APP_DIR="${APP_DIR:-/opt/youyou-chatroom}"
REPO_URL="${REPO_URL:-}"
BRANCH="${BRANCH:-main}"
DOMAIN="${DOMAIN:-}"
EMAIL="${EMAIL:-}"
PORT="${PORT:-3000}"

log() { printf '\n[%s] %s\n' "$(date '+%F %T')" "$*"; }
die() { printf '错误：%s\n' "$*" >&2; exit 1; }
need_cmd() { command -v "$1" >/dev/null 2>&1 || die "缺少命令 $1，请先安装。"; }

[[ "$(id -u)" -eq 0 ]] || die '请使用 root 执行：sudo bash deploy/deploy.sh'
[[ -n "$REPO_URL" ]] || die '请设置 REPO_URL，例如 REPO_URL=https://github.com/用户名/仓库.git'
[[ "$REPO_URL" =~ ^(https://github\.com/[^[:space:]]+\.git|git@github\.com:[^[:space:]]+\.git)$ ]] || die 'REPO_URL 仅支持 GitHub HTTPS 或 SSH 克隆地址。'
[[ "$BRANCH" =~ ^[A-Za-z0-9._/-]+$ ]] || die 'BRANCH 格式不合法。'
[[ "$APP_DIR" == /* && "$APP_DIR" != "/" ]] || die 'APP_DIR 必须是绝对路径且不能为 /。'
[[ "$PORT" =~ ^[0-9]+$ ]] && (( PORT >= 1 && PORT <= 65535 )) || die 'PORT 必须介于 1-65535。'
[[ -z "$DOMAIN" || "$DOMAIN" =~ ^[A-Za-z0-9.-]+$ ]] || die 'DOMAIN 格式不合法。'
[[ -z "$EMAIL" || "$EMAIL" =~ ^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$ ]] || die 'EMAIL 格式不合法。'

export DEBIAN_FRONTEND=noninteractive
need_cmd apt-get
log '安装 Docker Engine、Compose 插件与基础工具'
apt-get update
apt-get install -y ca-certificates curl git openssl
if ! command -v docker >/dev/null 2>&1; then
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
  chmod a+r /etc/apt/keyrings/docker.asc
  . /etc/os-release
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu ${VERSION_CODENAME:-$UBUNTU_CODENAME} stable" > /etc/apt/sources.list.d/docker.list
  apt-get update
  apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
elif ! docker compose version >/dev/null 2>&1; then
  apt-get install -y docker-compose-plugin
fi

systemctl enable --now docker
need_cmd docker

log '获取或更新项目代码'
mkdir -p "$(dirname "$APP_DIR")"
if [[ -d "$APP_DIR/.git" ]]; then
  git -C "$APP_DIR" remote set-url origin "$REPO_URL"
  git -C "$APP_DIR" fetch --prune origin "$BRANCH"
  git -C "$APP_DIR" checkout -B "$BRANCH" "origin/$BRANCH"
else
  [[ ! -e "$APP_DIR" || -z "$(ls -A "$APP_DIR" 2>/dev/null || true)" ]] || die "$APP_DIR 已存在且非空但不是 Git 仓库，请设置其他 APP_DIR。"
  git clone --branch "$BRANCH" --depth 1 "$REPO_URL" "$APP_DIR"
fi
cd "$APP_DIR"
[[ -f docker-compose.yml && -f Dockerfile ]] || die '仓库缺少 docker-compose.yml 或 Dockerfile。'

log '创建生产环境配置'
if [[ ! -f .env ]]; then
  cp .env.example .env
  chmod 600 .env
  sed -i "s/^CHAT_PORT=.*/CHAT_PORT=$PORT/" .env
  if [[ -n "$DOMAIN" ]]; then sed -i "s|^CORS_ORIGIN=.*|CORS_ORIGIN=https://$DOMAIN|" .env; fi
  log '已生成 .env；更新部署时不会覆盖现有配置。'
fi

log '构建并启动聊天室容器'
docker compose up -d --build --remove-orphans
for attempt in $(seq 1 30); do
  if docker compose exec -T chatroom node -e "fetch('http://127.0.0.1:3000/ready').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" >/dev/null 2>&1; then break; fi
  [[ "$attempt" -lt 30 ]] || { docker compose logs --tail=100 chatroom; die '聊天室健康检查超时。'; }
  sleep 2
done

if [[ -n "$DOMAIN" ]]; then
  log '配置 Nginx HTTPS 反向代理'
  apt-get install -y nginx
  cat > /etc/nginx/sites-available/youyou-chatroom <<NGINX
server {
  listen 80;
  server_name $DOMAIN;
  location /.well-known/acme-challenge/ { root /var/www/html; }
  location / {
    proxy_pass http://127.0.0.1:$PORT;
    proxy_http_version 1.1;
    proxy_set_header Host \$host;
    proxy_set_header X-Real-IP \$remote_addr;
    proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto \$scheme;
    proxy_set_header Upgrade \$http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_read_timeout 3600s;
  }
}
NGINX
  ln -sfn /etc/nginx/sites-available/youyou-chatroom /etc/nginx/sites-enabled/youyou-chatroom
  nginx -t
  systemctl enable --now nginx
  if [[ -n "$EMAIL" ]]; then
    apt-get install -y certbot python3-certbot-nginx
    certbot --nginx --non-interactive --agree-tos --redirect --email "$EMAIL" -d "$DOMAIN"
  else
    log "域名 HTTP 反代已配置；尚未签发 HTTPS 证书。配置 DNS 后执行：certbot --nginx -d $DOMAIN"
  fi
fi

log '部署成功'
docker compose ps
printf '\n访问地址：%s\n' "${DOMAIN:+https://$DOMAIN}"
[[ -n "$DOMAIN" ]] || printf '本机检查：http://服务器IP:%s（仅在服务器直连或自行配置 HTTPS 反代时）\n' "$PORT"
printf '部署目录：%s\n更新部署：cd %s && git pull --ff-only && docker compose up -d --build\n' "$APP_DIR" "$APP_DIR"
