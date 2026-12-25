#!/bin/sh
set -e

# 以 root 启动时（默认）：绑定挂载会覆盖镜像内 /app/data 的属主设置，
# 这里先修正属主，再降权到 nextjs 重新执行本脚本，避免 SQLite 报
# "attempt to write a readonly database"。
# 若容器被指定了非 root 用户（例如 compose 里的 user:），则直接走下面的流程。
if [ "$(id -u)" = "0" ]; then
  mkdir -p /app/data
  if ! chown -R nextjs:nodejs /app/data; then
    echo "[entrypoint] 警告：无法修改 /app/data 属主，数据库可能写入失败" >&2
  fi
  # su-exec 不会重置环境变量，HOME 保持为 /root 会让 Prisma 缓存目录不可写
  export HOME=/home/nextjs
  exec su-exec nextjs:nodejs "$0" "$@"
fi

# 容器启动时自动同步数据库表结构（prisma db push 只增列/建表，不动存量数据）
# config.json 由 /setup 初始化向导生成；未初始化时跳过迁移直接启动
if [ -f /app/data/config.json ]; then
  DB_INFO=$(node -e '
    const fs = require("fs");
    const path = require("path");
    const c = JSON.parse(fs.readFileSync("/app/data/config.json", "utf8"));
    if (!c || c.initialized !== true) {
      process.exit(0);
    }
    const dbType = c.databaseType === "mysql" ? "mysql" : "sqlite";
    let url = "";
    if (dbType === "sqlite") {
      const filename = (c.database && c.database.filename) || "clash.db";
      url = "file:" + path.join("/app/data", filename);
    } else {
      const d = c.database || {};
      const hostStr = String(d.host || "localhost");
      const host = hostStr.includes(":") && !hostStr.startsWith("[") ? `[${hostStr}]` : hostStr;
      const port = d.port || 3306;
      const user = encodeURIComponent(d.username || "");
      const pass = encodeURIComponent(d.password || "");
      const db = encodeURIComponent(d.database || "");
      url = `mysql://${user}:${pass}@${host}:${port}/${db}`;
    }
    process.stdout.write(dbType + "\n" + url);
  ')

  if [ -n "$DB_INFO" ]; then
    DB_TYPE=$(printf '%s\n' "$DB_INFO" | sed -n '1p')
    DATABASE_URL=$(printf '%s\n' "$DB_INFO" | sed -n '2p')
    export DATABASE_URL

    if [ -f "/app/prisma/schema.${DB_TYPE}.prisma" ]; then
      cp -f "/app/prisma/schema.${DB_TYPE}.prisma" /app/prisma/schema.prisma
    fi

    ./node_modules/.bin/prisma generate
    # 清理 v1.0.14 已下线的废弃表，避免非空时阻塞 prisma db push，同时保留对其余表的防误删保护
    if [ "$DB_TYPE" = "mysql" ] || [ -f "${DATABASE_URL#file:}" ]; then
      printf '%s\n' 'DROP TABLE IF EXISTS `ShareLinkAccess`;' \
        | ./node_modules/.bin/prisma db execute --stdin --schema=/app/prisma/schema.prisma
    fi
    ./node_modules/.bin/prisma db push
  fi
fi

exec node server.js
