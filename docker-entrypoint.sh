#!/bin/sh
# 容器以 root 启动时修正命名卷权限，然后降权到 node 运行应用。
set -e
if [ "$(id -u)" = "0" ]; then
  mkdir -p /app/uploads
  chown -R node:node /app/uploads
  exec su-exec node "$@"
fi
exec "$@"
