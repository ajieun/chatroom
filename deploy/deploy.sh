#!/usr/bin/env bash
# 服务器部署脚本：安装 Docker、生成配置、构建启动、健康检查。
# 用法：
#   sudo bash deploy/deploy.sh                          # 使用当前克隆目录，无域名则 HTTP 直连
#   sudo DOMAIN=chat.example.com EMAIL=me@example.com bash deploy/deploy.sh   # Nginx + 自动 HTTPS
#   sudo REPO_URL=https://github.com/user/repo.git bash deploy/deploy.sh      # 由脚本拉取/更新到 APP_DIR
set -Eeuo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SOURCE_DIR="$(dirname "$SCRIPT_DIR")"
REPO_URL="${REPO_URL:-}"
APP_DIR="${APP_DIR:-}"
BRANCH="${BRANCH:-main}"
DOMAIN="${DOMAIN:-}"
EMAIL="${EMAIL:-}"
PORT="${PORT:-3000}"

log() { printf '\n[%s] %s\n' "$(date '+%F %T')" "$*"; }
die() { echo "错误：$*" >&2; exit 1; }
set_env() { # set_env KEY VALUE —— 在 .env 中幂等写入配置
  if grep -q "^$1=" .env; then sed -i "s|^$1=.*|$1=$2|" .env; else printf '%s=%s\n' "$1" "$2" >> .env; fi
}

[[ "$(id -u)" -eq 0 ]] || die '请使用 root 执行：sudo bash deploy/deploy.sh'
[[ "$PORT" =~ ^[0-9]+$ ]] && (( PORT >= 1 && PORT <= 65535 )) || die 'PORT 必须介于 1-65535。'
[[ -z "$DOMAIN" || "$DOMAIN" =~ ^[A-Za-z0-9.-]+$ ]] || die 'DOMAIN 格式不合法。'
[[ -z "$EMAIL" || "$EMAIL" =~ ^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$ ]] || die 'EMAIL 格式不合法。'
[[ -z "$EMAIL" || -n "$DOMAIN" ]] || die '设置 EMAIL 时必须同时设置 DOMAIN。'
[[ -z "$REPO_URL" || "$REPO_URL" =~ ^(https://github\.com/[^[:space:]]+\.git|git@github\.com:[^[:space:]]+\.git)$ ]] || die 'REPO_URL 仅接受 GitHub HTTPS/SSH 克隆地址。'

export DEBIAN_FRONTEND=noninteractive
log '检查操作系统并安装基础工具'
[[ -r /etc/os-release ]] || die '无法读取 /etc/os-release。'
# shellcheck disable=SC1091
. /etc/os-release
[[ "${ID:-}" == "ubuntu" ]] || die "此脚本针对 Ubuntu 编写，当前系统是 ${ID:-unknown}。"
apt-get update
apt-get install -y ca-certificates curl git

log '安装 Docker Engine 与 Compose 插件'
if ! command -v docker >/dev/null 2>&1; then
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
  chmod a+r /etc/apt/keyrings/docker.asc
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu ${VERSION_CODENAME:-$UBUNTU_CODENAME} stable" > /etc/apt/sources.list.d/docker.list
  apt-get update
  apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
elif ! docker compose version >/dev/null 2>&1; then
  apt-get install -y docker-compose-plugin
fi
systemctl enable --now docker
docker compose version >/dev/null 2>&1 || die 'Docker Compose 插件不可用。'

if [[ -n "$REPO_URL" ]]; then
  APP_DIR="${APP_DIR:-/opt/youyou-chatroom}"
  [[ "$APP_DIR" == /* && "$APP_DIR" != '/' ]] || die 'APP_DIR 必须是非根目录的绝对路径。'
  [[ "$BRANCH" =~ ^[A-Za-z0-9._/-]+$ ]] || die 'BRANCH 格式不合法。'
  log "拉取代码到 $APP_DIR"
  mkdir -p "$(dirname "$APP_DIR")"
  if [[ -d "$APP_DIR/.git" ]]; then
    git -C "$APP_DIR" remote set-url origin "$REPO_URL"
    git -C "$APP_DIR" fetch --prune origin "$BRANCH"
    git -C "$APP_DIR" checkout -B "$BRANCH" "origin/$BRANCH"
  else
    [[ ! -e "$APP_DIR" || -z "$(ls -A "$APP_DIR" 2>/dev/null || true)" ]] || die "$APP_DIR 已存在且非空，请改用 APP_DIR 指定其他目录。"
    git clone --branch "$BRANCH" --depth 1 "$REPO_URL" "$APP_DIR"
  fi
else
  APP_DIR="${APP_DIR:-$SOURCE_DIR}"
  [[ -d "$APP_DIR/.git" ]] || die "未设置 REPO_URL，且 $APP_DIR 不是 Git 仓库。请先 git clone 后在本目录执行。"
  log "使用当前克隆目录 $APP_DIR"
fi
cd "$APP_DIR"
[[ -f docker-compose.yml && -f Dockerfile ]] || die "仓库缺少 docker-compose.yml 或 Dockerfile（目录：$APP_DIR）。"

log '生成环境配置'
[[ -f .env ]] || { cp .env.example .env; chmod 600 .env; log '已创建 .env（后续部署不会覆盖其他配置）。'; }
sed -i 's/\r$//' .env   # 兼容在 Windows 上编辑过、带 CRLF 的配置文件
if [[ -n "$DOMAIN" ]]; then set_env CHAT_BIND 127.0.0.1; else set_env CHAT_BIND 0.0.0.0; fi
set_env CHAT_PORT "$PORT"
chmod 600 .env

log '构建并启动容器'
docker compose up -d --build --remove-orphans
# 命名卷首次挂载可能是 root 所有，确保 node 用户能写入上传目录
docker compose exec -T -u root chatroom sh -c 'mkdir -p /app/uploads && chown -R node:node /app/uploads' >/dev/null 2>&1 || true
healthy=0
for _ in $(seq 1 30); do
  if docker compose exec -T chatroom node -e "fetch('http://127.0.0.1:3000/ready').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" >/dev/null 2>&1; then healthy=1; break; fi
  sleep 2
done
if [[ "$healthy" -ne 1 ]]; then
  docker compose logs --tail=100 chatroom || true
  die '容器健康检查超时。'
fi
curl -fsS "http://127.0.0.1:$PORT/health" >/dev/null || die "应用未在 127.0.0.1:$PORT 正常响应。"

if [[ -n "$DOMAIN" ]]; then
  log '安装并配置 Nginx 反向代理'
  apt-get install -y nginx
  if [[ -f /etc/nginx/sites-available/youyou-chatroom ]]; then
    cp /etc/nginx/sites-available/youyou-chatroom "/etc/nginx/sites-available/youyou-chatroom.bak.$(date +%Y%m%d%H%M%S)"
  fi
  cat > /etc/nginx/sites-available/youyou-chatroom <<NGINX
server {
  listen 80;
  server_name $DOMAIN;
  client_max_body_size 16m;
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
    log "HTTP 反代已就绪。DNS 生效后执行以下命令启用 HTTPS：certbot --nginx -d $DOMAIN"
  fi
fi

log '部署完成'
docker compose ps
if [[ -n "$DOMAIN" ]]; then
  echo "访问地址：https://$DOMAIN"
else
  echo "访问地址：http://<服务器公网IP>:$PORT"
  echo '注意：无域名时页面是明文 HTTP，浏览器不视为安全上下文，麦克风/语音输入会被禁用，仅文字聊天可用。'
  echo '启用语音：准备域名指向本机，再带 DOMAIN/EMAIL 重新执行本脚本即可自动配置 HTTPS。'
  echo "如启用了 ufw，请放行：ufw allow $PORT/tcp"
fi
echo "部署目录：$APP_DIR"
echo "更新命令：sudo APP_DIR=$APP_DIR bash $APP_DIR/deploy/update.sh"