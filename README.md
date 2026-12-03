# 遇见 · 自托管交友聊天室

轻量中文聊天室：昵称加入、**50 个按兴趣分类的聊天室**（8 个分类）、实时文字/图片/文件聊天、**1v1 私信**、**浏览器本地缓存聊天记录（IndexedDB）**、在线成员、正在输入提示、浏览器语音输入转文字。服务端使用 Node.js + Express + Socket.IO；Docker Compose 部署，支持只有公网 IP、没有域名的 HTTP 直连部署。

> 当前不含账号体系、匹配、举报处理或运营后台；昵称不验证身份，私信身份由浏览器本地随机生成。正式公开运营前必须补齐账号、内容治理、隐私和未成年人保护等流程。

## 聊天室与使用方式

- 侧栏按 8 个兴趣分类列出 50 个聊天室：轻松闲聊、音乐、影视剧集、游戏开黑、读书写作、生活方式、学习职场、情感树洞。
- 顶部搜索框可按名称/简介过滤；每个房间显示当前在线人数。手机端用顶部的房间下拉框切换。
- 昵称与上次所在房间保存在浏览器 `localStorage`（并写入同源 Cookie 兜底），**刷新页面会自动回到原房间，无需重新输入昵称**；点击右上角头像可修改昵称。
- 点击侧栏其他房间即可切换，旧房间会自动退出、新房间自动加入，消息不会串台。
- 界面为固定视口布局：左侧房间列表固定、右侧成员列表固定、输入框固定在底部，只有中间消息区滚动。
- **图片/文件**：支持粘贴（Ctrl+V）、拖拽或 📎 选择发送图片（PNG/JPEG/GIF/WebP，≤5MB）和文本/代码文件（≤512KB）。截图/相册大图会自动压缩到最长边 1600px；SVG/BMP/AVIF 等格式会自动转成 PNG/JPEG；上传接口不可用时小图自动改为内嵌 data URL 发送。图片点击可看原图。
- **剪切板**：粘贴 ```代码块``` 自动切换为代码格式；点 `</>` 可把当前文字按代码发送。代码块和文字消息都带"复制"按钮，IP 直连的 HTTP 页面没有 `navigator.clipboard` 时自动回退到 `execCommand`，照样能复制。
- **1v1 私信**：点击右侧任意在线成员即可发起私信；左侧"私信"列表显示会话、未读角标与对方在线状态（手机端点右上角 ✉）。私信只在双方之间传递，同房间其他人收不到；对方离线时消息留在服务端，上线后自动补发。
- **本地缓存**：房间与私信的聊天记录写入浏览器 IndexedDB（每个会话最多 500 条），刷新/重新打开页面会先秒开本地记录，再与服务端历史合并去重；跨天消息带日期分隔。右上角头像菜单里可"清除本地聊天缓存"。
- 其他：正在输入提示；消息区滚到上方时来了新消息会显示"↓ 新消息"而不是强行拉到底；自己发的消息用浅绿气泡区分。
- 房间目录定义在 [`rooms.js`](rooms.js)，`GET /api/rooms` 返回分类、房间与实时在线数；`POST /api/upload` 接收附件。

## 本地 Git 仓库与推送到 GitHub

本目录已经是初始化好的 Git 仓库（`main` 分支，忽略 `node_modules` 与 `.env`，含 CI 工作流）。在 GitHub 新建**空仓库**（不要勾选 README / .gitignore / license），然后：

```bash
git remote add origin https://github.com/你的用户名/你的仓库名.git
git push -u origin main
```

已设置过 origin 时用 `git remote set-url origin <新地址>`。推送前可用 `git log --oneline`、`git status` 确认。

## 服务器部署（Ubuntu 22.04 / 24.04）

**前提**

- root 权限，可访问 `apt`。
- GitHub 仓库可被服务器读取：公开仓库用 `https`；私有仓库需预先配置可读该仓库的 SSH key 与 `known_hosts`。
- HTTPS 方案要求：域名 A/AAAA 已指向服务器，80/443 对公网开放。

### 推荐流程：克隆后执行部署脚本

```bash
git clone https://github.com/你的用户名/你的仓库名.git
cd 你的仓库名

# 有域名：自动装 Docker + Nginx + Let's Encrypt 证书
sudo DOMAIN=chat.example.com EMAIL=you@example.com bash deploy/deploy.sh

# 暂无域名：明文 HTTP 直连 IP:3000
sudo bash deploy/deploy.sh
```

脚本会校验操作系统，安装 Docker Engine 与 Compose 插件，生成 `600` 权限的 `.env`（首次）、构建启动容器，并等到容器内 `/ready` 与宿主机 `/health` 都通过。指定 `DOMAIN` 时安装 Nginx（带 WebSocket 升级头；同名站点先备份），指定 `EMAIL` 时用 Certbot 申请 Let's Encrypt 证书并开启 HTTPS 跳转。

### 备选：从 raw GitHub 一键引导

```bash
sudo -i
curl -fsSL https://raw.githubusercontent.com/你的用户名/你的仓库名/main/deploy/install.sh -o /tmp/install.sh
REPO_URL=https://github.com/你的用户名/你的仓库名.git \
DOMAIN=chat.example.com EMAIL=you@example.com \
bash /tmp/install.sh
```

### 无域名时的限制（重要）

无域名模式把应用以**明文 HTTP** 发布到 `<公网IP>:3000`（`CHAT_BIND=0.0.0.0`），需要放行该端口（如 `ufw allow 3000/tcp` 与云安全组）。浏览器不会把远程 HTTP 页面视为安全上下文，**麦克风/语音输入会被禁用**，只有文字聊天可用；聊天内容也是明文传输。

IP 直连下其余功能均已做兼容：图片粘贴/拖拽/压缩、文字与代码复制（回退 `execCommand`）、IndexedDB 本地缓存、私信都正常可用；只有依赖安全上下文的语音输入需要 HTTPS。

要启用语音，准备一个域名解析到本机，然后执行：

```bash
sudo DOMAIN=chat.example.com EMAIL=you@example.com bash deploy/deploy.sh
```

脚本会把绑定地址切回 `127.0.0.1` 并配置 HTTPS。

### 更新与运维

```bash
sudo APP_DIR=/opt/youyou-chatroom bash /opt/youyou-chatroom/deploy/update.sh
```

（在克隆目录内可直接 `sudo bash deploy/update.sh`。）等价于 `git pull --ff-only && docker compose up -d --build`。常用命令：

```bash
cd 你的仓库名
docker compose ps
docker compose logs -f --tail=100
curl -fsS http://127.0.0.1:3000/health
```

## 配置说明

模板见 `.env.example`：`CHAT_BIND`（默认 `127.0.0.1`；无域名模式由脚本改为 `0.0.0.0`）、`CHAT_PORT`（默认 3000）、`MAX_USERS`（200）、`MAX_MESSAGES_PER_MINUTE`（24）、`HISTORY_LIMIT`（80）、`MAX_IMAGE_MB`（单张图片上限，默认 5MB）、`MAX_FILE_KB`（文本/代码文件上限，默认 512KB）、`CORS_ORIGIN`（同源部署无需设置，仅独立前端域名时填写）。脚本每次部署同步 `CHAT_BIND`/`CHAT_PORT`，其余配置保留服务器现值。

服务端消息历史最多 80 条（`HISTORY_LIMIT`）且仅在内存，容器重启即清空；浏览器本地 IndexedDB 缓存每个会话最多 500 条，不受服务端重启影响，可在头像菜单里手动清除。上传的图片/文件保存在 Docker 命名卷 `chatroom-uploads`（容器内 `/app/uploads`），重建容器不会丢失；删除该卷会一并删除上传内容。HTTPS 部署时防火墙只需放行 SSH 与 80/443。

## 开发与验证

Node.js 20+：

```bash
npm install
npm run check
npm test
npm start
```

访问 `http://localhost:3000`；`/health`、`/ready` 用于探活。语音输入基于浏览器 Web Speech API，支持度因浏览器而异，部分实现会把音频交给浏览器厂商的服务，并非离线识别。

`npm test` 会运行五套测试：`test/chatroom.test.js`（消息清理、长度限制、内存历史）、`test/rooms.test.js`（50 个房间目录、房间隔离、切换、重连恢复）、`test/uploads.test.js`（图片/代码文件上传与消息广播）、`test/dm.test.js`（私信收发、离线补发、身份校验、在线通知）与 `test/ui.test.js`（真实 HTML/CSS + 内存版 IndexedDB 下的弹窗、固定布局、媒体消息、粘贴/复制、本地缓存与私信界面）。

## 目录

- `rooms.js`：50 个兴趣聊天室与 8 个分类的定义（服务端与前端共用）。
- `server.js`：Express + Socket.IO 服务，含 `/api/rooms`、`/api/upload`、房间消息、私信（`dm:open`/`dm:send`/`dm:list`/`dm:typing`）与稳定身份校验。
- `public/`：前端页面、样式、交互逻辑（`app.js`）与 IndexedDB 缓存封装（`store.js`）。
- `test/helpers/fake-indexeddb.js`：供 jsdom 测试使用的内存版 IndexedDB。
- `deploy/deploy.sh`：部署主脚本（Docker + 可选 Nginx/HTTPS）。
- `deploy/install.sh`：从 GitHub 拉取后调用部署主脚本。
- `deploy/update.sh`：拉取更新并重建容器。
- `deploy/README.md`：脚本参数与注意事项。
- `deploy/nginx.conf.template`：反向代理配置参考。
