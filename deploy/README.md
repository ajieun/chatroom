# 部署脚本说明

目标系统：Ubuntu 22.04 / 24.04（x86_64、arm64），root 权限，已装 `apt`。

## 方式一：服务器克隆后直接执行（推荐）

```bash
git clone https://github.com/你的用户名/你的仓库名.git
cd 你的仓库名

# 有域名（自动 HTTPS，语音可用）
sudo DOMAIN=chat.example.com EMAIL=you@example.com bash deploy/deploy.sh

# 无域名（明文 HTTP 直连 IP:3000，仅文字聊天，语音会被浏览器禁用）
sudo bash deploy/deploy.sh
```

- 不设置 `REPO_URL` 时，脚本部署当前克隆目录；`APP_DIR` 默认为脚本所在仓库根目录。
- 设置 `REPO_URL` 时，脚本会克隆/更新到 `APP_DIR`（默认 `/opt/youyou-chatroom`）。
- `PORT` 默认 `3000`，`BRANCH` 默认 `main`。

## 方式二：从 raw GitHub 一键引导

```bash
sudo -i
curl -fsSL https://raw.githubusercontent.com/你的用户名/你的仓库名/main/deploy/install.sh -o /tmp/install.sh
REPO_URL=https://github.com/你的用户名/你的仓库名.git \
DOMAIN=chat.example.com EMAIL=you@example.com \
bash /tmp/install.sh
```

私有仓库需先在服务器配置可读该仓库的 SSH key，并将 `REPO_URL` 换成 `git@github.com:用户名/仓库名.git`。

## 脚本行为

1. 校验操作系统、端口、域名、邮箱与仓库地址格式。
2. 安装 `ca-certificates curl git`，并安装 Docker Engine + Compose 插件（已装则跳过）。
3. 获取代码（克隆 / 快进 / 使用当前目录）。
4. 首次运行时从 `.env.example` 生成 `600` 权限的 `.env`；每次部署同步 `CHAT_BIND` 与 `CHAT_PORT`，其余配置保留。
5. `docker compose up -d --build`，轮询容器内 `/ready`，再从宿主机请求 `/health`。
6. 提供 `DOMAIN` 时安装 Nginx（WebSocket 反代，已有同名站点先备份），提供 `EMAIL` 时用 Certbot 申请证书并开启 HTTPS 跳转。

## 更新

```bash
sudo APP_DIR=/opt/youyou-chatroom bash /opt/youyou-chatroom/deploy/update.sh
```

## 注意事项

- 无域名模式会以明文 HTTP 暴露 `PORT`，且浏览器不把远程页面当作安全上下文，麦克风/语音输入不可用；拿到域名后带 `DOMAIN`/`EMAIL` 重跑即可切换为 HTTPS。
- 加固建议：云安全组/`ufw` 只放行 SSH 与 80/443（HTTPS 模式），不要长期开放 3000 明文端口。
- 脚本只操作本仓库的 compose 项目与名为 `youyou-chatroom` 的 Nginx 站点，不改动其他站点；升级前会自动备份同名 Nginx 配置。
- 服务端消息历史只存在内存（默认 80 条），容器重启后会清空；用户浏览器本地会用 IndexedDB 缓存聊天记录（每会话最多 500 条），可在头像菜单里清除。
- 只有 IP、没有域名时，语音输入不可用（需要 HTTPS）；图片粘贴/压缩、复制、本地缓存、私信均可正常使用。
