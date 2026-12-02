# 使用官方 Node.js 运行时作为基础镜像
FROM node:20-alpine AS base

# 安装依赖阶段
FROM base AS deps
# 安装 libc6-compat 以支持某些 npm 包
RUN apk add --no-cache libc6-compat openssl
WORKDIR /app

# 复制 package.json 和 package-lock.json
COPY package.json package-lock.json* ./
# 安装依赖
RUN npm ci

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
# 生成 Prisma Client
RUN npx prisma generate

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

# 生产运行阶段
FROM base AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=3000
ENV HOSTNAME="0.0.0.0"

# 安装运行时所需 OpenSSL、兼容库与 su-exec（entrypoint 降权用）
RUN apk add --no-cache openssl libc6-compat su-exec

# 创建非 root 运行用户与用户组
RUN addgroup -g 1001 -S nodejs && \
    adduser -S -u 1001 -G nodejs nextjs

# 复制必要的文件
COPY --from=builder /app/public ./public
COPY --from=builder /app/.next/standalone ./
COPY --from=builder /app/.next/static ./.next/static

# 安装运行时所需 Prisma CLI（供 entrypoint 与 /setup 初始化向导调用）
RUN npm install --no-save prisma@5.22.0

# 复制 Prisma schema 和生成的 Client
COPY --from=prisma /app/prisma ./prisma
COPY --from=prisma /app/node_modules/.prisma ./node_modules/.prisma
COPY --from=prisma /app/node_modules/@prisma ./node_modules/@prisma

# 启动脚本：修正挂载目录属主、降权到 nextjs，再按运行期配置同步表结构并启动应用
COPY docker-entrypoint.sh ./docker-entrypoint.sh
# Prisma CLI 在执行 generate / db push 前会校验自身安装目录与引擎目录是否可写，
# 不可写时直接报 "Can't write to /app/node_modules/prisma" 退出；
# 这里的 prisma 包由上一行 npm install 以 root 安装，必须一并授权给运行用户
RUN chmod +x ./docker-entrypoint.sh && \
    mkdir -p /app/data /home/nextjs && \
    chown -R nextjs:nodejs /app/data /app/prisma /home/nextjs /app/node_modules/prisma /app/node_modules/.prisma /app/node_modules/@prisma

# 不在此处切换用户：entrypoint 需要以 root 修正绑定挂载的 /app/data 属主，
# 随后通过 su-exec 降权到 nextjs 运行应用（构建镜像仍用 Dockerfile 默认 root 即可）

# 暴露端口
EXPOSE 3000

# 健康检查
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/api/setup/status').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

# 启动应用（entrypoint 会先按已初始化配置切换 schema、生成客户端并同步表结构）
CMD ["./docker-entrypoint.sh"]
