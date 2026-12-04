# syntax=docker/dockerfile:1

# 构建期通用基础镜像（固定在宿主机原生架构运行，避免 QEMU 模拟编译耗时）
FROM --platform=$BUILDPLATFORM node:20-alpine AS build-base
RUN apk add --no-cache libc6-compat openssl
WORKDIR /app

# 1. 安装依赖（npm 下载缓存在 BuildKit 挂载中复用，不写入镜像层）
FROM build-base AS deps
COPY package.json package-lock.json* ./
RUN --mount=type=cache,target=/root/.npm \
    npm ci --no-audit --no-fund

# 2. 构建 Next.js standalone（同样只在原生 BUILDPLATFORM 执行）
FROM build-base AS builder
COPY --from=deps /app/node_modules ./node_modules
COPY . .

ENV DATABASE_URL="mysql://placeholder:placeholder@localhost:3306/placeholder"
ENV NEXT_TELEMETRY_DISABLED=1
ENV NODE_ENV=production

# 构建期只需原生架构 Prisma Client 用于类型校验与打包，然后剔除 standalone 中冗余的 Prisma / data 目录
# （避免 runner 里 COPY --from=builder 提前以 root 创建 /app/prisma 导致后续 COPY --chown 无法改写目录属主）
RUN sed -i 's/binaryTargets = \[.*\]/binaryTargets = ["native"]/' prisma/schema.prisma && \
    npx prisma generate
RUN --mount=type=cache,target=/app/.next/cache \
    npm run build && \
    rm -rf .next/standalone/node_modules/.prisma \
           .next/standalone/node_modules/@prisma \
           .next/standalone/node_modules/prisma \
           .next/standalone/prisma \
           .next/standalone/data

# 3. 为每个 TARGETARCH 精准准备单架构 Prisma 运行时与 CLI（同样在原生 BUILDPLATFORM 执行）
FROM build-base AS prisma-runtime
ARG TARGETARCH
COPY --from=deps /app/package.json ./package.json
COPY --from=deps /app/node_modules/prisma ./node_modules/prisma
COPY --from=deps /app/node_modules/@prisma ./node_modules/@prisma
COPY prisma ./prisma

ENV DATABASE_URL="mysql://placeholder:placeholder@localhost:3306/placeholder"

# 镜像仅运行在 alpine(linux-musl) 上：按目标架构锁定单个 PRISMA_TARGET，
# 清除其余平台（darwin/debian/另一架构）引擎并生成对应 @prisma/client，
# 避免构建机架构二进制混入跨架构镜像，也防止运行时 prisma generate 再联网拉其他引擎。
RUN set -eux; \
    ARCH="${TARGETARCH:-$(uname -m)}"; \
    case "${ARCH}" in \
      amd64|x86_64) PRISMA_TARGET="linux-musl-openssl-3.0.x" ;; \
      arm64|aarch64) PRISMA_TARGET="linux-musl-arm64-openssl-3.0.x" ;; \
      *) echo "不支持的架构: ${ARCH}" >&2; exit 1 ;; \
    esac; \
    sed -i "s/binaryTargets = \\[.*\\]/binaryTargets = [\"${PRISMA_TARGET}\"]/" \
      prisma/schema.prisma prisma/schema.mysql.prisma prisma/schema.sqlite.prisma; \
    rm -f node_modules/@prisma/engines/libquery_engine-* \
          node_modules/@prisma/engines/schema-engine-* \
          node_modules/prisma/libquery_engine-*; \
    PRISMA_CLI_BINARY_TARGETS="${PRISMA_TARGET}" \
      node node_modules/@prisma/engines/scripts/postinstall.js; \
    PRISMA_CLI_BINARY_TARGETS="${PRISMA_TARGET}" \
      node node_modules/prisma/build/index.js generate; \
    find node_modules/prisma node_modules/@prisma/engines node_modules/.prisma/client \
      -maxdepth 2 -type f \( -name "libquery_engine-*" -o -name "schema-engine-*" \) \
      ! -name "*${PRISMA_TARGET}*" -delete; \
    test -f "node_modules/@prisma/engines/schema-engine-${PRISMA_TARGET}"; \
    test -f "node_modules/.prisma/client/libquery_engine-${PRISMA_TARGET}.so.node"

# 4. Mihomo 内核下载阶段（按 TARGETARCH 拉取对应架构二进制，proxy-gateway 运行时会调用 /usr/local/bin/mihomo）
# 默认使用最新稳定版；传入 --build-arg MIHOMO_VERSION=latest 时会在构建期自动解析最新 Release
FROM --platform=$BUILDPLATFORM alpine:3.20 AS mihomo
ARG BUILDARCH
ARG TARGETARCH
ARG MIHOMO_VERSION=v1.19.34
RUN set -eux; \
    apk add --no-cache curl ca-certificates; \
    VERSION="${MIHOMO_VERSION:-latest}"; \
    if [ "${VERSION}" = "latest" ]; then \
      EFFECTIVE_URL="$(curl -fsSL --retry 3 -o /dev/null -w '%{url_effective}' https://github.com/MetaCubeX/mihomo/releases/latest)"; \
      EFFECTIVE_URL="${EFFECTIVE_URL%/}"; \
      VERSION="${EFFECTIVE_URL##*/}"; \
    fi; \
    case "${VERSION}" in \
      v[0-9]*) ;; \
      *) echo "无效的 Mihomo 版本号: ${VERSION}" >&2; exit 1 ;; \
    esac; \
    ARCH="${TARGETARCH:-$(uname -m)}"; \
    case "${ARCH}" in \
      amd64|x86_64) ASSET="mihomo-linux-amd64-compatible-${VERSION}.gz" ;; \
      arm64|aarch64) ASSET="mihomo-linux-arm64-${VERSION}.gz" ;; \
      *) echo "不支持的架构: ${ARCH}" >&2; exit 1 ;; \
    esac; \
    curl -fsSL --retry 3 -o /tmp/mihomo.gz \
      "https://github.com/MetaCubeX/mihomo/releases/download/${VERSION}/${ASSET}"; \
    gunzip /tmp/mihomo.gz; \
    chmod +x /tmp/mihomo; \
    test -s /tmp/mihomo; \
    if [ "${ARCH}" = "${BUILDARCH:-${ARCH}}" ]; then /tmp/mihomo -v; fi

# 5. 最终生产运行镜像（目标架构，仅做最小系统依赖安装与直接 --chown 复制，消除 chown -R 重复层）
FROM node:20-alpine AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=3000
ENV HOSTNAME="0.0.0.0"

# 安装运行时所需 OpenSSL、兼容库与 su-exec（entrypoint 降权用），创建非 root 运行用户与持久化目录
RUN apk add --no-cache openssl libc6-compat su-exec && \
    addgroup -g 1001 -S nodejs && \
    adduser -S -u 1001 -G nodejs nextjs && \
    mkdir -p /app/data /home/nextjs && \
    chown -R nextjs:nodejs /app/data /home/nextjs

# Mihomo 内核与 Next.js standalone 产物
COPY --from=mihomo /tmp/mihomo /usr/local/bin/mihomo
COPY --from=builder /app/public ./public
COPY --from=builder /app/.next/standalone ./
COPY --from=builder /app/.next/static ./.next/static

# Prisma 运行时与 CLI：直接用 --chown 授权给 nextjs，避免再用 chown -R 复制一层近 90MB 文件
COPY --chown=nextjs:nodejs --from=prisma-runtime /app/node_modules/prisma ./node_modules/prisma
COPY --chown=nextjs:nodejs --from=prisma-runtime /app/node_modules/@prisma ./node_modules/@prisma
COPY --chown=nextjs:nodejs --from=prisma-runtime /app/node_modules/.prisma ./node_modules/.prisma
COPY --chown=nextjs:nodejs --from=prisma-runtime /app/prisma ./prisma

# 启动脚本：修正挂载目录属主、降权到 nextjs，再按运行期配置同步表结构并启动应用
COPY --chmod=755 docker-entrypoint.sh ./docker-entrypoint.sh

# entrypoint 与初始化向导通过 ./node_modules/.bin/prisma 调用 CLI，这里仅补一条 1KB 软链；
# 同时确保运行期需写入的目录本身属主为 nextjs，并在构建期以 nextjs 身份做可写与覆盖复制自检
RUN mkdir -p ./node_modules/.bin && \
    ln -sf ../prisma/build/index.js ./node_modules/.bin/prisma && \
    chown nextjs:nodejs /app/prisma /app/node_modules/prisma /app/node_modules/@prisma /app/node_modules/.prisma && \
    su-exec nextjs:nodejs sh -ec ' \
      test -w /app/prisma && \
      test -w /app/prisma/schema.prisma && \
      cp -f /app/prisma/schema.prisma /app/prisma/.write-check && \
      cp -f /app/prisma/schema.prisma /app/prisma/.write-check && \
      rm -f /app/prisma/.write-check && \
      test -w /app/node_modules/.prisma && \
      test -w /app/node_modules/.prisma/client && \
      test -w /app/node_modules/@prisma && \
      test -w /app/node_modules/prisma \
    '

# 暴露端口：3000 为 Web 管理界面，10808 为代理网关默认监听端口
EXPOSE 3000
EXPOSE 10808

# 健康检查
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/api/setup/status').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

# 启动应用（entrypoint 会先按已初始化配置切换 schema、生成客户端并同步表结构）
CMD ["./docker-entrypoint.sh"]
