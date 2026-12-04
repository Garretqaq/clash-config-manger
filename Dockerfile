# 使用官方 Node.js 运行时作为基础镜像
FROM node:20-alpine AS base

# 安装依赖阶段
FROM base AS deps
# 安装 libc6-compat 以支持某些 npm 包
RUN apk add --no-cache libc6-compat openssl
WORKDIR /app

# 复制 package.json 和 package-lock.json
COPY package.json package-lock.json* ./
# 安装依赖；同层清掉 npm 缓存，避免 tarball 缓存在构建层里堆积
RUN npm ci --no-audit --no-fund && npm cache clean --force

# 生成 Prisma Client 阶段
FROM base AS prisma
# 安装必要的依赖
RUN apk add --no-cache libc6-compat openssl openssl-dev
WORKDIR /app
# 从 deps 阶段复制 node_modules
COPY --from=deps /app/node_modules ./node_modules
# 复制 Prisma schema 文件
COPY prisma ./prisma
# 设置占位符 DATABASE_URL（生成 Client 时只需要验证格式，不需要真实连接）
ENV DATABASE_URL="mysql://placeholder:placeholder@localhost:3306/placeholder"
# 镜像只跑在 alpine(linux-musl) 上：把 binaryTargets 里的 debian 目标去掉，
# 生成出来的 client 只带 native/musl 一份引擎（少约 15MB），运行时 generate 也不再联网拉 debian 引擎。
# 然后生成 Prisma Client，并精简 CLI 自带的多平台引擎二进制（运行时 generate / db push 只用到 musl 那份）
RUN sed -i 's/, "debian-openssl-3.0.x"//' \
      prisma/schema.prisma prisma/schema.mysql.prisma prisma/schema.sqlite.prisma && \
    npx prisma generate && \
    rm -f node_modules/prisma/libquery_engine-darwin-*.dylib.node \
          node_modules/prisma/libquery_engine-debian-*.so.node

# 构建阶段
FROM base AS builder
WORKDIR /app
# 从 deps 阶段复制 node_modules
COPY --from=deps /app/node_modules ./node_modules
# 从 prisma 阶段复制生成的 Prisma Client
COPY --from=prisma /app/node_modules/.prisma ./node_modules/.prisma
# 复制源代码
COPY . .

# 设置环境变量
ENV NEXT_TELEMETRY_DISABLED=1
ENV NODE_ENV=production

# 构建 Next.js 应用
RUN npm run build

# Mihomo 内核下载阶段：代理网关运行时会调用 mihomo 子进程
FROM alpine:3.20 AS mihomo
ARG TARGETARCH
ARG MIHOMO_VERSION=v1.19.2
RUN apk add --no-cache curl ca-certificates && \
    case "${TARGETARCH:-$(uname -m)}" in \
      amd64|x86_64) ASSET="mihomo-linux-amd64-compatible-${MIHOMO_VERSION}.gz" ;; \
      arm64|aarch64) ASSET="mihomo-linux-arm64-${MIHOMO_VERSION}.gz" ;; \
      *) echo "不支持的架构: ${TARGETARCH}" >&2 && exit 1 ;; \
    esac && \
    curl -fsSL --retry 3 -o /tmp/mihomo.gz \
      "https://github.com/MetaCubeX/mihomo/releases/download/${MIHOMO_VERSION}/${ASSET}" && \
    gunzip /tmp/mihomo.gz && \
    chmod +x /tmp/mihomo && \
    /tmp/mihomo -v

# 生产运行阶段
FROM base AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=3000
ENV HOSTNAME="0.0.0.0"

# 安装运行时所需 OpenSSL、兼容库与 su-exec（entrypoint 降权用），同时创建非 root 运行用户与用户组
RUN apk add --no-cache openssl libc6-compat su-exec && \
    addgroup -g 1001 -S nodejs && \
    adduser -S -u 1001 -G nodejs nextjs

# Mihomo 内核：代理网关运行时会按 /usr/local/bin/mihomo 自动发现
COPY --from=mihomo /tmp/mihomo /usr/local/bin/mihomo

# 复制应用本体
COPY --from=builder /app/public ./public
COPY --from=builder /app/.next/standalone ./
COPY --from=builder /app/.next/static ./.next/static

# Prisma：直接复用已安装好的阶段产物，不在 runner 里重新 npm install。
# 原先的 `npm install --no-save prisma` 会再拉一份 prisma + @prisma/engines，
# 并把 npm 缓存留在 /root/.npm/_cacache，白占近 200MB 镜像体积。
COPY --from=prisma /app/node_modules/prisma ./node_modules/prisma
COPY --from=prisma /app/node_modules/@prisma ./node_modules/@prisma
COPY --from=prisma /app/node_modules/.prisma ./node_modules/.prisma
COPY --from=prisma /app/prisma ./prisma

# 启动脚本：修正挂载目录属主、降权到 nextjs，再按运行期配置同步表结构并启动应用
COPY docker-entrypoint.sh ./docker-entrypoint.sh

# entrypoint 通过 ./node_modules/.bin/prisma 调用 CLI，这里补上软链；
# 同时把运行期需要写入的目录授权给 nextjs（generate / db push 前 Prisma 会校验可写性）
RUN mkdir -p ./node_modules/.bin /app/data /home/nextjs && \
    ln -sf ../prisma/build/index.js ./node_modules/.bin/prisma && \
    chmod +x ./docker-entrypoint.sh && \
    chown -R nextjs:nodejs /app/data /app/prisma /home/nextjs /app/node_modules/prisma /app/node_modules/.prisma /app/node_modules/@prisma

# 不在此处切换用户：entrypoint 需要以 root 修正绑定挂载的 /app/data 属主，
# 随后通过 su-exec 降权到 nextjs 运行应用（构建镜像仍用 Dockerfile 默认 root 即可）

# 暴露端口：3000 为 Web 管理界面，10808 为代理网关默认监听端口（可在界面修改，需在 compose 中映射才能对外使用）
EXPOSE 3000
EXPOSE 10808

# 健康检查
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/api/setup/status').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

# 启动应用（entrypoint 会先按已初始化配置切换 schema、生成客户端并同步表结构）
CMD ["./docker-entrypoint.sh"]
