# 遇见 · 自托管交友聊天室

轻量中文聊天室 MVP：昵称加入、公共房间实时文字聊天、在线成员、浏览器语音输入转文字。服务端使用 Node.js + Express + Socket.IO；Docker Compose 部署。适合个人/小型社群试运行。

> 当前不含账号、私聊、匹配、举报处理或运营后台，昵称不验证身份，聊天历史只保存在内存。正式公开运营前必须补齐账号与滥用治理、隐私和未成年人保护等流程。

## GitHub 仓库初始化

在本地先建立 Git 仓库并提交，然后在 GitHub 新建空仓库（不勾选 README/license），关联推送：

```bash
git init -b main
git add .
git commit -m "Initial self-hosted chatroom"
git remote add origin https://github.com/你的用户名/仓库名.git
git push -u origin main
```

`.gitignore` 已排除 `node_modules`、`.env` 等运行文件，仓库包含 CI 工作流。

## Ubuntu 服务器一键部署（从 GitHub 克隆）

**前提：**Ubuntu 22.04/24.04 x86_64/arm64；服务器 80/443 端口可访问；GitHub 仓库公开，或服务器已配置可读私有仓库的 SSH Deploy Key。脚本会以 root 安装 Docker，且如提供域名还会安装 Nginx/Certbot；先确认服务器中没有会被覆盖的同名 Nginx 站点配置。DNS A/AAAA 记录须指向服务器。

推荐用域名和 HTTPS：

```bash
sudo -i
apt-get update && apt-get install -y curl
curl -fsSL https://raw.githubusercontent.com/你的用户名/仓库名/main/deploy/install.sh -o /tmp/chatroom-install.sh
REPO_URL=https://github.com/你的用户名/仓库名.git \
DOMAIN=chat.example.com EMAIL=admin@example.com \
bash /tmp/chatroom-install.sh
```

私有仓库请预先在服务器配置 SSH key/known_hosts，将 `REPO_URL` 换成 `git@github.com:用户名/仓库名.git`；安装脚本支持 HTTPS/SSH GitHub clone，但脚本引导 URL 本身需可下载。

首次部署会：安装 Docker Engine 与 Compose 插件、克隆代码到 `/opt/youyou-chatroom`、生成权限为 600 的 `.env`（已有 `.env` 不覆盖）、构建启动容器并等待健康检查。设置 `DOMAIN` 时还会配置 Nginx WebSocket 反向代理；提供 `EMAIL` 后自动申请 Let's Encrypt 证书并启用 HTTPS 重定向。证书签发要求 DNS 已生效且外网可访问 80/443。

### 无域名试运行

```bash
sudo -i
REPO_URL=https://github.com/你的用户名/仓库名.git bash /path/to/deploy/install.sh
```

服务只绑定 `127.0.0.1:3000`。无域名模式不会开放公网 HTTP；需自行安装/配置 HTTPS 反向代理。语音识别需安全上下文，生产环境不要直接暴露 HTTP。

### 更新已部署版本

```bash
sudo APP_DIR=/opt/youyou-chatroom bash /opt/youyou-chatroom/deploy/update.sh
```

或手动：`cd /opt/youyou-chatroom && git pull --ff-only && docker compose up -d --build`。查看状态/日志：

```bash
cd /opt/youyou-chatroom
docker compose ps
docker compose logs -f --tail=100
curl -fsS http://127.0.0.1:3000/health
```

## 配置说明

初始环境文件模板为 `.env.example`。常用值：`CHAT_PORT`（本机反代端口，默认 3000）、`MAX_USERS`（默认 200）、`MAX_MESSAGES_PER_MINUTE`（默认 24）、`HISTORY_LIMIT`（默认 80）、`CORS_ORIGIN`（仅跨域部署时使用精确来源，逗号分隔）。部署脚本只在首次创建 `.env` 时写入默认值，后续升级保留服务器现有配置。

聊天最近最多保留 80 条仅在进程内存；容器重启后消息丢失。服务器防火墙只需开放 SSH、HTTP/HTTPS；不需开放应用的 3000 端口。

## 开发与验证

Node.js 20+：

```bash
npm ci
npm run check
npm test
npm start
```

应用地址 `http://localhost:3000`；健康检查 `/health`，就绪检查 `/ready`。语音输入使用浏览器 Web Speech API；浏览器支持各异，部分实现会将音频提交到浏览器厂商服务，不是离线识别。

## 部署脚本

- `deploy/install.sh`：服务器首次执行，拉取仓库并调用部署流程。
- `deploy/deploy.sh`：安装 Docker、启动服务、可选配置 Nginx + HTTPS。
- `deploy/update.sh`：安全快进更新并重建服务。
- `deploy/nginx.conf.template`：反向代理参考模板。
