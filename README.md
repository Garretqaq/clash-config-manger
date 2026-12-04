# Clash Config Manager

> 自托管的 Clash 配置管理面板：拉取订阅、拖拽编排分组与规则、生成 YAML，并通过带 token 的分享链接直接喂给客户端订阅。

[![License](https://img.shields.io/badge/license-MIT-blue.svg)](#-license)
[![Next.js](https://img.shields.io/badge/Next.js-14-black.svg)](https://nextjs.org)
[![TypeScript](https://img.shields.io/badge/TypeScript-5-blue.svg)](https://www.typescriptlang.org)

**适合谁用**：手上有多个机场订阅、想把节点重新分组、按自己的规则集拼出一份干净配置，并且不愿把配置交给第三方在线转换服务的人。

**最短上手方式**（Docker，零配置，默认 SQLite，支持 `linux/amd64` / `linux/arm64`）：

```bash
docker run -d \
  --name clash-config-manage \
  -p 3000:3000 \
  -v ./clash-data:/app/data \
  -e TZ=Asia/Shanghai \
  ghcr.io/garretqaq/clash-config-manage:latest
```

> 国内服务器若拉取 GHCR 较慢，可将镜像替换为阿里云镜像：`registry.cn-hangzhou.aliyuncs.com/dato/clash-config-manage:latest`。

打开 http://localhost:3000 ，按初始化向导走完即可。

## ✨ 项目亮点

- **订阅聚合**：添加多个订阅链接，一键同步解析出节点，自动归入「订阅名 - 默认」分组。
- **整组引用**：节点池里的任意分组可以整组拖进配置的 proxy-group，展开成它的全部节点；上游同步后自动跟随，并联动重生成引用了它的配置。
- **拖拽编排**：节点拖进代理组、规则条目拖动排序，所见即所得地拼出配置，不用手写 YAML 缩进。
- **规则与规则集编辑**：`rules` 与 `rule-providers` 都有结构化编辑器，类型和目标是下拉选择，写错的机会更少。
- **动态分享链接**：生成 `?token=xxx` 的订阅地址给客户端。标记为「动态」的链接会在每次拉取时按当前节点与规则重新生成 YAML，改完配置客户端刷新就生效，链接不用换。
- **节点连通性测试**：批量测试节点是否可达，剔除失效节点再生成配置。
- **自带认证**：登录、图形验证码、登录失败次数限制、接口限流，可以放心暴露在公网上（仍建议套一层反代 + HTTPS）。
- **数据都在本地**：一个 `data/` 目录装下所有东西，删掉即彻底卸载。

## 📦 安装

需要 Node.js 20+。

```bash
git clone <your-repo-url> clash-config-manage
cd clash-config-manage
npm install
```

## 🚀 快速开始

### 本地开发

Prisma 的 `schema.prisma` 从环境变量读取数据库地址，本地开发时先建一个 `.env`：

```env
DATABASE_URL="file:./data/clash.db"
```

然后建表并启动：

```bash
npx prisma db push   # 建表
npm run dev          # 启动开发服务器
```

访问 http://localhost:3000 ，会被自动重定向到 `/setup` 初始化向导：填写数据库类型（SQLite 或 MySQL）、管理员账号密码。向导会把这些写入 `data/config.json`，并自动生成随机 JWT 密钥。

> 运行期的数据库连接由 `data/config.json` 决定，`.env` 里的 `DATABASE_URL` 只服务于 `prisma db push` / `prisma generate` 这类 CLI 命令。两者不要求一致，但本地开发建议保持一致，免得对着两个库调试。

### Docker 部署

公共多架构镜像（`linux/amd64`、`linux/arm64`）默认推送至 GitHub Container Registry（GHCR），同时会按需同步推送至阿里云容器镜像服务与 Docker Hub（可选），基于 `node:20-alpine` 的 Next.js standalone 产物，宿主机不需要装 Node：

```bash
docker run -d \
  --name clash-config-manage \
  --restart unless-stopped \
  -p 3000:3000 \
  -v ./clash-data:/app/data \
  -e TZ=Asia/Shanghai \
  ghcr.io/garretqaq/clash-config-manage:latest
```

如需在国内环境使用阿里云镜像，可将上述镜像替换为 `registry.cn-hangzhou.aliyuncs.com/dato/clash-config-manage:latest`。

然后访问 http://localhost:3000/setup 完成初始化向导。数据库选 SQLite 无需任何外部依赖；选 MySQL 则在向导里填连接信息，程序会自动建库（`utf8mb4` / `utf8mb4_unicode_ci`）。

参数说明：

| 参数 | 作用 |
|------|------|
| `-p 3000:3000` | 应用固定监听容器内 3000 端口（`ENV PORT 3000`）。宿主机 3000 被占用就改冒号左边，比如 `-p 6001:3000` |
| `-v ./clash-data:/app/data` | 唯一的持久化挂载点：`config.json`（应用配置）+ `clash.db`（SQLite 数据库，选 MySQL 时不生成）。删掉这个目录等于彻底重置应用 |
| `-e TZ=Asia/Shanghai` | 时区。影响日志时间戳与 `createdAt` / `updatedAt` 的显示 |
| `--restart unless-stopped` | 宿主机重启后自动拉起 |

常用运维命令：

```bash
docker pull ghcr.io/garretqaq/clash-config-manage:latest  # 拉取最新公共镜像
docker logs -f clash-config-manage    # 查看日志
docker restart clash-config-manage    # 重启
docker rm -f clash-config-manage      # 删除容器（数据目录保留）
```

> **CI 自动推送说明**：`.github/workflows/docker-build-push.yml` 默认使用内置 `GITHUB_TOKEN` 推送 `ghcr.io/<owner>/clash-config-manage`（支持 `amd64`/`arm64`）；若仓库 Secrets 配置了 `DOCKER_USERNAME` / `DOCKER_PASSWORD` 会同时推送阿里云 ACR，配置了 `DOCKERHUB_USERNAME` / `DOCKERHUB_TOKEN` 会同时推送 Docker Hub。首次推送 GHCR 后，如需公开拉取，请在 GitHub Package 设置中确认其可见性为 **Public**。

容器以 root 启动，entrypoint 会先把 `./clash-data` 的属主修正为容器内运行用户（uid/gid 1001），再降权到非 root 用户 `nextjs` 运行应用；因此宿主机目录原本由谁创建都不影响写入。若仍报权限错误，检查该目录是否被挂载为只读（`ro`）。

容器内 `nextjs` 用户的 uid/gid 均为 `1001`，如需在宿主机上手动授权：`sudo chown -R 1001:1001 ./clash-data`。

> `-v ./clash-data:...` 这种相对路径写法需要 Docker 23+。老版本请写绝对路径，例如 `-v /root/app/clash-data:/app/data`。

### Docker Compose 部署

仓库根目录已提供 `docker-compose.yml`，默认是 SQLite 单服务：

```bash
docker compose up -d
```

然后访问 http://localhost:3000/setup 初始化。数据落在 compose 文件同级的 `./clash-data` 目录，宿主机端口在 `ports` 里改冒号左边。

**改用 MySQL**：取消 `docker-compose.yml` 里 `mysql` 服务和 `volumes` 段的注释，把 `MYSQL_ROOT_PASSWORD` 换成自己的密码，再 `docker compose up -d`。初始化向导里数据库主机填 `mysql`（compose 服务名，容器间可直接解析），端口 `3306`，用户 `root`，密码与 `MYSQL_ROOT_PASSWORD` 一致。

> compose 里没有给 app 加 `depends_on: mysql`。应用启动时并不连数据库——连接信息要等你在向导里填完才写进 `data/config.json`，所以先起谁都行。等你走到向导那一步，MySQL 早就绪了。

常用命令：

```bash
docker compose pull          # 拉取最新镜像
docker compose up -d         # 启动 / 更新
docker compose logs -f       # 查看日志
docker compose restart       # 重启
docker compose down          # 停止并删除容器（数据目录保留）
```

**从源码构建**：把 `docker-compose.yml` 里的 `image:` 注释掉、换成 `build: .`，然后 `docker compose up -d --build`。

**机场按来源 ASN 封禁机房 IP 时**：云服务器上同步订阅会直接返回 `403`，响应体写明「ASN 命中黑名单」。此时在「添加订阅 / 编辑订阅」弹窗的「拉取代理」里选择：

- `直连（默认）`：不经过代理
- `使用节点管理中的节点`：从节点管理里挑一个节点当拉取出口，**只支持 http / socks5 协议的节点**（其他协议需要完整协议栈，无法直接当代理用）
- `使用代理通道`：选一个代理网关里的通道当拉取出口，任意协议的节点都可以（需要该通道处于启用且内核运行中，失败时降级直连）

配置保存在 `Subscription.fetchProxy`，订阅同步与中转下发都按它拉取；节点被删除或协议不支持时自动降级为直连，并在服务端日志里告警。

## 🌐 代理网关

除生成给 Clash 客户端用的 YAML 外，系统还自带一个「代理网关」：由后台常驻的 **Mihomo（Clash.Meta）内核**把节点池里的节点转换成本机可用的 SOCKS5 / HTTP 代理，适合让服务器上的其他程序、内网设备或订阅同步本身共用这些出口。

入口在侧边栏「代理 → 代理网关」（`/proxy-gateway`）：

- **代理通道**：一条通道 = 一组出口节点（显式选择 / 分组 / 名称正则过滤，可排除或屏蔽指定节点）+ 选路策略 + 访问凭据。
  - `gateway` 接入方式：所有通道共用一个 `mixed` 端口（默认 `10808`），按每个通道独立的 `username` 用 `IN-USER` 规则分流。
  - `standalone` 接入方式：通道独占监听端口与协议（`mixed` / `http` / `socks`）。
  - **本机直连**：出口可勾选「本机直连」，流量直接从运行网关的机器出网（也能访问它所在的内网），可单独使用或与节点混选。
  - 选路策略：`手动`、`故障转移`、`最低延迟`（按健康探测自动选最快）、`负载均衡`（按 `hash-key`）。
  - **前置跳板链**：最多 5 跳，每跳可选节点或分组，用 `dialer-proxy` 串起来，实现「先走自建中转再出机场」。
- **真代理测速 / 出口 IP**：在运行中的内核里实测每个出口节点的延迟，并按通道真实发起请求查询出口 IP，能区分「端口通但密码错」的节点。
- **内核维护**：页面上可热重载、重启、停止内核，查看内核日志，以及在线下载/更新 Mihomo 二进制（会从 GitHub Releases 拉取最新稳定版到 `data/bin/mihomo`）。

二进制查找顺序：`MIHOMO_BIN` 环境变量 → `data/bin/mihomo` 与 `/usr/local/bin/mihomo` 中版本较新者 → `PATH`。Docker 镜像在构建时默认内置最新稳定版对应架构的 Mihomo，无需额外安装；容器内网关监听 `0.0.0.0`，需要对外使用时在 `docker-compose.yml` 里取消 `10808:10808` 端口映射（并保证界面里的监听端口一致）。

订阅的「拉取代理」也可以直接选择某个**代理通道**作为拉取出口（见上一节），这样任意协议的节点都能承担拉取任务，而不再局限于 http / socks5。

## 🧭 使用示例

**典型流程**：添加订阅 → 同步 → 调整分组 → 编辑规则 → 生成配置 → 创建分享链接 → 填进客户端。

1. 「订阅管理」→ 添加订阅 → 填名称和链接 → 点「同步」拉取节点。
2. 「节点管理」→ 拖拽节点到目标分组；需要的话先跑一遍连通性测试。
3. 「配置管理」→ 点「新建配置」→ 选模板 → 把节点拖进各代理组 → 在规则编辑器里增删排序 → 保存。
4. 「分享管理」→ 为该配置创建分享链接，勾上「动态」。
5. 把返回的 URL（形如 `http://your-host:3000/api/share/<shareId>?token=<accessToken>`）填进 Clash 客户端的订阅地址。

之后再改节点或规则，客户端刷新订阅即可，链接保持不变。

**手动拉一次配置**：

```bash
curl "http://localhost:3000/api/share/<shareId>?token=<accessToken>"
```

token 不对、链接过期、或 `shareId` 不存在都会被拒绝。

## 📁 项目结构

```
clash-config-manage/
├── prisma/schema.prisma        # 数据模型（provider: sqlite；mysql/sqlite 变体同目录）
├── data/                       # 运行时数据：config.json + clash.db
├── src/
│   ├── middleware.ts           # 认证拦截、公开路径放行、初始化重定向
│   ├── app/
│   │   ├── (setup)/setup/      # 首次初始化向导
│   │   ├── (auth)/login/       # 登录页
│   │   ├── (dashboard)/        # 节点 / 订阅 / 模板 / 规则集库 / 配置 / 生成结果 / 分享
│   │   ├── (public)/share/     # 分享链接的公开访问页
│   │   └── api/                # 见下方「API 接口」
│   ├── components/             # ui / layout / nodes / groups / config / share
│   ├── lib/
│   │   ├── config.ts           # 读写 data/config.json
│   │   ├── db.ts               # Prisma 客户端单例
│   │   ├── setup.ts            # 初始化与 MySQL 建库
│   │   ├── auth.ts             # JWT 签发与校验（jose）
│   │   ├── captcha.ts          # 图形验证码
│   │   ├── rate-limit.ts       # 内存限流
│   │   ├── clash-parser.ts     # 订阅 YAML → 节点
│   │   ├── clash-generator.ts  # 节点 + 模板 → Clash YAML
│   │   ├── clash-rules.ts      # rules 解析 / 序列化 / 语义校验
│   │   ├── clash-rule-providers.ts  # rule-providers 解析 / 校验
│   │   ├── rule-provider-service.ts # 规则集库：预设、收养、引用解析、联动重生成
│   │   ├── config-build.ts     # 服务端配置生成唯一入口
│   │   ├── rule-snippet-utils.ts    # 规则片段合并
│   │   ├── base-url.ts         # 受控站点基地址（分享 / 托管规则集链接）
│   │   └── services/connectivity.ts # 节点连通性测试
│   └── hooks/ contexts/
└── Dockerfile
```

## 🗄️ 数据库设计

### ProxyNode（代理节点）

| 字段 | 类型 | 说明 |
|------|------|------|
| id | String | 唯一标识 |
| name | String | 节点名称 |
| type | String | 节点类型（ss / vmess / vless / trojan / hysteria2 / anytls / tailscale / openvpn / trusttunnel / gost-relay 等） |
| server | String | 服务器地址 |
| port | Int | 端口 |
| config | String | 完整节点配置（JSON 字符串） |
| groupId | String? | 所属分组，分组删除时置空 |
| subscriptionId | String? | 来源订阅，订阅删除时置空 |

### Group（分组）

| 字段 | 类型 | 说明 |
|------|------|------|
| id | String | 唯一标识 |
| name | String | 分组名称 |
| type | String | 分组类型（select / url-test / fallback） |
| sortOrder | Int | 排序权重 |
| subscriptionId | String? | 所属订阅 |

### ProxyGatewayConfig（代理网关设置）

| 字段 | 类型 | 说明 |
|------|------|------|
| id | String | 唯一标识，固定为 `default` |
| enabled | Boolean | 是否启用共享网关监听 |
| listenAddress | String | 网关监听地址，默认 `127.0.0.1` |
| listenPort | Int | 网关监听端口，默认 10808 |
| protocol | String | 监听协议（mixed / http / socks5） |

### ProxyChannel（代理通道）

| 字段 | 类型 | 说明 |
|------|------|------|
| id | String | 唯一标识 |
| name | String | 通道名称 |
| enabled | Boolean | 是否启用 |
| remark | String | 备注 |
| sortOrder | Int | 排序权重 |
| accessMode | String | 接入方式（gateway 共享网关 / standalone 独立监听） |
| username | String | 网关模式的认证用户名，必填且唯一 |
| password | String | 网关模式密码，不回传前端（仅返回 hasPassword） |
| listenAddress | String | 独立监听的监听地址，仅 standalone 使用 |
| listenPort | Int? | 独立监听的端口，仅 standalone 使用 |
| protocol | String | 监听协议（mixed / http / socks5） |
| nodeIds | String | 显式选中的节点 ID（JSON 字符串数组） |
| groupIds | String | 纳入的分组 ID（JSON 字符串数组） |
| filter | String | 节点名包含正则 |
| excludeFilter | String | 节点名排除正则 |
| blockedNodeIds | String | 明确排除的节点 ID（JSON 字符串数组） |
| strategy | String | 选路策略（manual / failover / least-latency / load-balance） |
| loadBalanceStrategy | String | 负载均衡方式（round-robin / consistent-hashing / sticky-sessions） |
| hashKey | String | 负载均衡哈希键，如 `in-user` |
| activeNodeId | String? | manual 策略当前选中的出口节点 |
| chainHops | String | 前置跳板链（JSON ProxyChainHop 数组，最多 5 跳） |
| probeUrl | String | 健康探测地址，默认 `https://www.gstatic.com/generate_204` |
| probeInterval | Int | 健康探测间隔（秒），默认 300 |

### Subscription（订阅）

| 字段 | 类型 | 说明 |
|------|------|------|
| id | String | 唯一标识 |
| name | String | 订阅名称 |
| url | String | 订阅链接 |
| yamlContent | String? | 上次同步到的原始 YAML |
| enabled | Boolean | 是否启用 |
| lastSyncAt | DateTime? | 最后同步时间 |

### Template（模板）

| 字段 | 类型 | 说明 |
|------|------|------|
| id | String | 唯一标识 |
| name | String | 模板名称 |
| description | String? | 模板描述 |
| content | String | YAML 内容 |
| isDefault | Boolean | 是否默认模板 |

### Config（配置）

| 字段 | 类型 | 说明 |
|------|------|------|
| id | String | 唯一标识 |
| name | String | 配置名称 |
| templateId | String | 使用的模板 ID |
| nodeMapping | String | 节点映射 `{ groupId: [nodeIds] }`（JSON 字符串） |
| ruleProviderIds | String | 引用的规则集 ID 列表（有序，JSON 字符串） |
| content | String | 生成的 YAML 内容（`rule-providers` 段由引用解析注入） |

### RuleProvider（规则集库）

| 字段 | 类型 | 说明 |
|------|------|------|
| id | String | 唯一标识 |
| name | String | `rule-providers` 键名，`RULE-SET` 引用此名 |
| type / behavior / format | String | `http`/`file`、`domain`/`ipcidr`/`classical`、`yaml`/`text`/`mrs` |
| url / path | String | 远程地址 / 本地缓存路径 |
| interval | Int | 刷新间隔（秒） |
| extra | String | 未知透传键（`proxy` / `size-limit` 等，JSON 字符串） |
| isPreset / presetTag | Boolean / String? | 内置预设标记与来源标签（loyalsoldier / metacubex） |

### HostedRuleSet（托管规则集）

| 字段 | 类型 | 说明 |
|------|------|------|
| name | String | 名称（唯一） |
| behavior / format | String | `domain`/`ipcidr`/`classical`、`yaml`/`text` |
| content | String | 规则内容 |
| token | String | 公开链接凭证（唯一），链接为 `/api/ruleset/{token}/{name}` |

### RuleSnippet（规则片段）

| 字段 | 类型 | 说明 |
|------|------|------|
| name / description | String / String? | 片段名称与描述 |
| rules | String | 规则行数组（JSON 字符串） |
| providerIds | String | 依赖的规则集 ID（JSON 字符串） |

### ShareLink（分享链接）

| 字段 | 类型 | 说明 |
|------|------|------|
| id | String | 唯一标识 |
| shareId | String | 对外暴露的链接 ID（唯一） |
| accessToken | String | 访问令牌，作为 `?token=` 传入（唯一） |
| configId | String? | 关联配置；动态链接据此重新生成 |
| configName / configContent | String? | 静态快照：链接创建时的配置名与内容 |
| description | String? | 备注 |
| expiresAt | DateTime? | 过期时间，为空则永不过期 |
| views | Int | 访问次数 |
| isDynamic | Boolean | 是否每次访问都重新生成 YAML |

## 🔌 API 接口

除 `/login`、`/api/auth/*`、`/api/setup/status`、`/api/setup/initialize`、`/share`、`/api/share/*`、`GET /api/ruleset/*` 外，其余路径都需要携带 `clash-auth-token` cookie，由 `src/middleware.ts` 统一拦截。

| 资源 | 接口 |
|------|------|
| 节点 | `GET/POST/PUT /api/nodes`、`DELETE /api/nodes?id=xxx`、`POST /api/nodes/test`（连通性测试）、`POST /api/nodes/import`（批量导入，`preview` 只解析不入库） |
| 分组 | `GET/POST/PUT /api/groups`、`DELETE /api/groups?id=xxx` |
| 代理网关 | `GET/PUT /api/proxy-gateway/settings`、`GET/POST /api/proxy-gateway/channels`、`PUT/DELETE /api/proxy-gateway/channels/[id]`、`POST .../[id]/test`、`POST .../[id]/ip-lookup`、`POST .../[id]/switch`、`POST .../[id]/disconnect`、`GET/POST /api/proxy-gateway/runtime`（reload / restart / stop / download-binary） |
| 订阅 | `GET/POST /api/subscriptions`、`PUT /api/subscriptions`（传 `{ id, action: "sync" }` 同步）、`DELETE /api/subscriptions?id=xxx` |
| 模板 | `GET/POST/PUT /api/templates`、`DELETE /api/templates?id=xxx` |
| 配置 | `GET/POST/PUT /api/configs`、`DELETE /api/configs?id=xxx`（读写 `ruleProviderIds`，单条 GET 会收养旧配置的内联规则集） |
| 规则集库 | `GET/POST/PUT /api/rule-providers`、`DELETE /api/rule-providers?id=xxx[&force=1]`、`POST /api/rule-providers/adopt` |
| 托管规则集 | `GET/POST/PUT /api/hosted-rule-sets`、`DELETE /api/hosted-rule-sets?id=xxx`、`GET /api/ruleset/[token]/[name]` — **公开接口** |
| 规则片段 | `GET/POST/PUT /api/rule-snippets`、`DELETE /api/rule-snippets?id=xxx` |
| 分享 | `GET /api/share`（支持 `?q=` 搜索、`?status=` 过滤）、`POST /api/share`、`DELETE /api/share?shareId=xxx`、`POST /api/share/batch-delete` |
| 分享内容 | `GET /api/share/[shareId]?token=xxx` — **公开接口**，客户端订阅地址 |
| 认证 | `POST /api/auth/login`、`POST /api/auth/logout`、`GET /api/auth/status`、`GET /api/auth/captcha` |
| 初始化 | `GET /api/setup/status`、`POST /api/setup/validate-db`、`POST /api/setup/initialize` |
| 维护 | `POST /api/maintenance/fix-nodes` |

## 🔐 安全说明

- 管理员密码、JWT 密钥都存放在 `data/config.json`，**不要把这个目录提交进 Git**。
- JWT 密钥在初始化时随机生成；若跳过向导手工写配置且留空 secret，代码会退回到一个硬编码默认值——生产环境务必确保 `jwt.secret` 非空。
- 登录带图形验证码与失败次数限制（默认 3 次，见 `session.maxLoginAttempts`）；接口限流是**单实例内存实现**，多副本部署时不共享计数。
- 分享链接的 token 就是全部凭证，泄露等同于配置泄露。给公网链接设个 `expiresAt`。

## 🛠️ 开发

```bash
npm run dev          # 开发服务器
npm run build        # 生产构建
npm run start        # 启动生产服务器
npm run lint         # ESLint 检查

npm run db:push      # 同步 schema 到数据库
npm run db:studio    # 打开 Prisma Studio
npm run db:generate  # 生成 Prisma Client
```

技术栈：Next.js 14（App Router）+ TypeScript、Prisma + SQLite/MySQL、Tailwind CSS + shadcn/ui、Zustand、@dnd-kit、js-yaml、jose。

界面支持深色（默认）、浅色、跟随系统三种主题，切换按钮在侧边栏底部。

## 🤝 贡献

欢迎 Issue 与 PR。提交前请跑一遍 `npm run lint` 和 `npm run build`。

## 📝 License

MIT
