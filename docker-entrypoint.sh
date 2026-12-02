#!/bin/sh
set -e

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
      cp "/app/prisma/schema.${DB_TYPE}.prisma" /app/prisma/schema.prisma
    fi

    ./node_modules/.bin/prisma generate
    ./node_modules/.bin/prisma db push
  fi
fi

exec node server.js
