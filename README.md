<p align="center">
  <img src="./assets/readme/hero.png" width="100%" alt="Clash Config Manager — 自托管的 Clash/Mihomo 配置管理面板与内置代理网关">
</p>

<p align="center">
  <a href="#license"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="MIT License"></a>
  <a href="https://nextjs.org"><img src="https://img.shields.io/badge/Next.js-14-151A25?logo=nextdotjs&logoColor=white" alt="Next.js 14"></a>
  <a href="https://www.typescriptlang.org"><img src="https://img.shields.io/badge/TypeScript-5-3178C6?logo=typescript&logoColor=white" alt="TypeScript 5"></a>
  <a href="#快速部署"><img src="https://img.shields.io/badge/Docker-amd64%20%7C%20arm64-2496ED?logo=docker&logoColor=white" alt="Docker multi-arch amd64/arm64"></a>
  <a href="#内置代理网关"><img src="https://img.shields.io/badge/Mihomo-Built--in-49BF8A" alt="Built-in Mihomo Runtime"></a>
</p>

<p align="center">
  <a href="#核心能力">核心能力</a> ·
  <a href="#系统架构">系统架构</a> ·
  <a href="#内置代理网关">内置代理网关</a> ·
  <a href="#快速部署">快速部署</a> ·
  <a href="#使用流程">使用流程</a> ·
  <a href="#技术参考">技术参考</a>
</p>

**Clash Config Manager** 是一款完全自托管的 Clash / Mihomo 配置控制面与代理网关面板。适合手里有多个机场订阅与自建节点、需要把节点重新编排分组、按自己的规则集稳定输出 YAML，且不愿把订阅地址与配置明文交给第三方在线转换服务的人。所有数据与凭据仅保留在本地 `data/` 目录或自建 MySQL 中。

<p align="center">
  <img src="./assets/readme/screenshot-configs.png" width="100%" alt="Clash Config Manager 可视化配置编排工作台真实界面：展示左侧导航、节点池与远程代理集、策略组拖拽编排、整组引用及分段 YAML 视图">
</p>

---

## 核心能力

### 1. 多源节点整合与动态同步
- **多订阅聚合**：支持 Clash YAML、Base64 及常见 URI（`ss` / `vmess` / `vless` / `trojan` / `hysteria2` / `anytls` / `tuic` / `socks5` 等）批量解析，同步后自动归入「订阅名 - 默认」分组。
- **整组引用（Node Group Mount）**：将节点池里的整个分组挂载进策略组；上游订阅新增或下线节点时自动展开并联动重生成关联配置，无需回到编辑器重新拖拽。
- **代理集（Proxy Providers）直连 / 中转**：既可直连输出机场原始订阅，也可通过 `/api/proxy-provider/{token}` 在服务端代拉并清洗为标准 `proxies:` YAML（过滤、加前缀、内部重名消歧并透传 `subscription-userinfo` 流量头）。

### 2. 可视化配置编排与结构化校验
- **拖拽编排与双向 YAML**：`常规`、`DNS`、`代理组`、`规则集`、`规则` 均提供可视化控件并支持分段切换原生 YAML 双向编辑，既免去手写缩进，也不限制高阶参数。
- **模板与分叉机制**：基于可复用的模板骨架（Template）派生多份独立配置（Config）；配置保存后与模板分叉，只修改当前配置，不回写污染原模板。
- **规则集库、托管规则集与规则片段**：内置 Loyalsoldier / MetaCubeX 常见预设并支持收养旧配置里的内联规则集；支持通过 `/api/ruleset/{token}/{name}` 托管自定义规则文件；支持用「规则片段」批量插入可复用规则并自动补齐依赖规则集与兜底规则顺序。

### 3. 动态订阅下发与节点测活
- **动态分享链接**：生成带访问令牌的 `?token=xxx` 订阅链接（支持设置过期时间与备注）；启用「动态」后每次客户端拉取均按当前最新节点与规则实时生成 YAML，调整策略后客户端刷新即生效，订阅 URL 无需更换。
- **连通性测活与公网防护**：内置 TCP / TLS / QUIC 批量握手测活；面板登录配备图形验证码、失败次数锁定、内存级接口限流与 `jose` JWT 鉴权。

### 更多界面实拍

<table>
  <tr>
    <td width="50%" align="center">
      <a href="./assets/readme/screenshot-nodes.png"><img src="./assets/readme/screenshot-nodes.png" width="100%" alt="节点与分组管理实拍界面：展示多协议节点、分组类型、延迟测活徽章与批量操作"></a>
      <br>
      <sub><b>节点与分组管理</b>（多协议接入 · 批量连通性测活）</sub>
    </td>
    <td width="50%" align="center">
      <a href="./assets/readme/screenshot-rule-sets.png"><img src="./assets/readme/screenshot-rule-sets.png" width="100%" alt="规则集管理实拍界面：展示规则集库预设、配置引用计数、托管规则集与规则片段"></a>
      <br>
      <sub><b>规则集与规则片段</b>（预设库 · 托管下发 · 联动重生成）</sub>
    </td>
  </tr>
</table>

---

## 系统架构

<p align="center">
  <img src="./assets/readme/architecture.svg" width="100%" alt="Clash Config Manager 系统数据流与核心边界：展示订阅与素材输入、节点池与配置编排引擎，以及动态订阅分发与内置 Mihomo 代理网关双路输出">
</p>

- **节点名唯一（Unique Proxy Name）**：配置生成入口（保存配置、动态分享、订阅联动重生成）会校验所有进入 `proxies` 的节点名称是否冲突；遇到重名直接明确报错，不做猜测式改名或静默丢弃。
- **覆盖与透传边界**：结构化编辑器接管的段落（分组、规则、规则集、DNS、常规）以覆盖通道注入，而未提供专属控件的自定义 YAML 键通过透传机制原样保留，避免往返编辑丢失字段。
- **配置生成与代理网关解耦**：YAML 配置生成服务与内置 Mihomo 代理网关相互独立——网关直接读取节点池与通道编排，不依赖导出给外部客户端的配置文本。

---

## 内置代理网关

<p align="center">
  <img src="./assets/readme/screenshot-proxy-gateway.png" width="100%" alt="内置 Mihomo 代理网关实拍界面：展示运行中的共享网关端口、多通道卡片、选路策略、前置跳板链及本机直连切换">
</p>

除下发客户端配置外，系统在 `/proxy-gateway` 侧边栏入口内置了由后台常驻 **Mihomo（Clash.Meta）内核**驱动的代理网关，直接将节点池转化为本机程序、内网设备或订阅拉取共用的 SOCKS5 / HTTP 出口：

- **双接入模式**：`gateway` 模式共用一个 `mixed` 端口（默认 `:10808`），按每个通道独立的 `username` 通过 `IN-USER` 规则分流；`standalone` 模式为通道独占独立监听端口与协议（`mixed` / `http` / `socks5`）。
- **四类选路 + 本机直连**：支持 `手动`、`故障转移`、`最低延迟`、`负载均衡`（`round-robin` / `consistent-hashing` / `sticky-sessions` 与 `hash-key`）；出口可勾选**本机直连（`__direct__`）**单独使用或与节点混选兜底。
- **前置跳板链（≤ 5 跳）**：每条通道支持最多 5 跳前置链路（节点或分组），底层通过 `dialer-proxy` 依次串联，满足「先连自建中转再出机场」的串联场景。
- **真代理测速与实时洞察**：通过 Mihomo 内核实测每个出口协议延迟并用通道真实发起出口 IP 查询（区分「端口通但认证错」的节点）；支持按通道筛选活跃连接与单条断开、查看实时上/下行速率与内存占用趋势，并在面板内一键检查更新 Mihomo 二进制。

> **运行时与端口说明**：内核查找顺序为 `MIHOMO_BIN` 环境变量 → `data/bin/mihomo` 与 `/usr/local/bin/mihomo` 中版本较新者 → `PATH`。Docker 镜像构建时已默认内置对应架构的稳定版 Mihomo；容器内网关默认监听 `0.0.0.0:10808`，需要宿主机或内网直连使用时在 `docker-compose.yml` 中取消 `10808:10808` 端口映射即可。

---

## 快速部署

### 方式一：Docker 一键启动（推荐，零依赖 SQLite）

公共多架构镜像支持 `linux/amd64` 与 `linux/arm64`，内置 Next.js standalone 产物与 Mihomo 内核，宿主机无需安装 Node.js：

```bash
docker run -d \
  --name clash-config-manage \
  --restart unless-stopped \
  -p 3000:3000 \
  -v ./clash-data:/app/data \
  -e TZ=Asia/Shanghai \
  ghcr.io/garretqaq/clash-config-manage:latest
```

> 国内网络拉取 GHCR 较慢时，可将镜像替换为阿里云镜像：`registry.cn-hangzhou.aliyuncs.com/dato/clash-config-manage:latest`。

启动后访问 `http://localhost:3000/setup` 完成初始化向导（选择 SQLite 无需外部数据库；选择 MySQL 并填写连接信息后会自动创建使用 `utf8mb4` 字符集的库与表）。

| 参数 | 说明 |
|------|------|
| `-p 3000:3000` | 应用固定监听容器内 `3000` 端口；宿主机端口冲突时只修改冒号左侧（如 `-p 6001:3000`） |
| `-v ./clash-data:/app/data` | 唯一持久化挂载点，存放 `config.json`、SQLite `clash.db` 与下载的内核（删掉即重置；Docker 23 以下请使用绝对路径） |
| `-e TZ=Asia/Shanghai` | 时区设置，影响日志时间与记录展示 |
| `--restart unless-stopped` | 宿主机重启后自动拉起容器 |

<details>
<summary>展开查看：常用 Docker 运维命令、文件权限（uid 1001）与 CI/发版说明</summary>

- **常用运维命令**：
  ```bash
  docker pull ghcr.io/garretqaq/clash-config-manage:latest  # 拉取最新镜像
  docker logs -f clash-config-manage                        # 查看实时日志
  docker restart clash-config-manage                        # 重启容器
  docker rm -f clash-config-manage                          # 删除容器（数据目录保留）
  ```
- **目录属主与权限**：容器以 root 启动后会自动将 `/app/data` 属主修正为非 root 用户 `nextjs`（`uid/gid = 1001`）再降权运行。若仍出现写入失败，请确认宿主机未以只读（`ro`）挂载，或手动授权 `sudo chown -R 1001:1001 ./clash-data`。
- **CI 校验**：[.github/workflows/ci.yml](./.github/workflows/ci.yml) 在推送 `master`/`main` 及 PR 时只做 `prisma generate` + 类型检查 + ESLint，不构建镜像。
- **发版**：只有推送 `vX.Y.Z` 形式的 tag 才会触发 [.github/workflows/release.yml](./.github/workflows/release.yml)，镜像标签（`1.2.3` / `1.2` / `latest` / `sha-xxxxxxx`）与 GitHub Release 版本号都取自该 tag，Release 附件为锁定该版本镜像的部署包。
  ```bash
  # 发布前先把 package.json 的 version 改成同一版本（不一致时 CI 会给出警告）
  git tag v1.2.3
  git push origin v1.2.3
  ```
- **镜像仓库**：默认通过内置 `GITHUB_TOKEN` 推送至 `ghcr.io/<owner>/clash-config-manage`；配置对应 Secrets 后可同步推送至阿里云 ACR（`DOCKER_USERNAME` / `DOCKER_PASSWORD`）与 Docker Hub（`DOCKERHUB_USERNAME` / `DOCKERHUB_TOKEN`）。首次推送 GHCR 后需在 GitHub Package 设置中将可见性设为 **Public**。

</details>

### 方式二：Docker Compose 部署（支持一键启用 MySQL）

仓库根目录的 [docker-compose.yml](./docker-compose.yml) 默认以 SQLite 单服务启动：

```bash
docker compose up -d
```

- **切换为 MySQL**：取消 `docker-compose.yml` 中 `mysql` 服务与 `volumes` 段的注释并修改 `MYSQL_ROOT_PASSWORD`，执行 `docker compose up -d` 后，在 `/setup` 向导中填写主机 `mysql`、端口 `3306`、用户 `root` 及对应密码即可。
- **为什么没有 `depends_on: mysql`**：应用容器启动时不连接数据库，直到在初始化向导保存配置后才写入 `data/config.json` 并建立连接，因此两个服务任意顺序启动均可。

<details>
<summary>展开查看：Docker Compose 常用命令与从源码构建</summary>

```bash
docker compose pull          # 拉取最新镜像
docker compose up -d         # 启动或更新容器
docker compose logs -f       # 查看日志
docker compose restart       # 重启服务
docker compose down          # 停止并移除容器（保留数据卷与目录）
```

如需从本地修改源码构建镜像，将 `docker-compose.yml` 中的 `image:` 注释并改为 `build: .`，再执行 `docker compose up -d --build`。

</details>

### 方式三：本地源码开发（Node.js 20+）

```bash
git clone https://github.com/Garretqaq/clash-config-manger.git clash-config-manage
cd clash-config-manage
npm install
```

在项目根目录创建 `.env`（仅供 `prisma db push` / `prisma generate` 等 CLI 命令读取，运行期数据库连接由向导写入 `data/config.json`，本地开发建议两者保持指向同一库）：

```env
DATABASE_URL="file:./data/clash.db"
```

同步表结构并启动开发服务器：

```bash
npx prisma db push
npm run dev
```

访问 `http://localhost:3000`，将自动跳转至 `/setup` 完成初始化向导。

---

## 使用流程

典型端到端使用路径为：**添加并同步订阅 → 整理节点与分组 → 编排配置与规则 → 创建动态分享链接 → 客户端拉取**。

1. **订阅管理（`/subscriptions`）**：添加订阅名称与 URL，点击「同步」解析节点。
   - **云主机同步遇 ASN 封禁（403）？** 在「添加 / 编辑订阅」弹窗的「拉取代理」中切换出口：`直连（默认）`、`使用节点管理中的节点`（仅支持 `http` / `socks5` 节点），或选择`使用代理通道`（支持任意协议节点，复用启用中的代理网关通道；异常时降级直连并在服务端记录告警）。
2. **节点管理（`/nodes`）**：按地区或用途将节点拖入目标分组，可批量运行 TCP / TLS / QUIC 连通性测试剔除失效节点。
3. **配置编排（`/configs`）**：基于模板新建配置，把节点或「整组引用」拖入各策略组，在结构化编辑器或 YAML 视图里调整规则、规则集与 DNS 后保存。
4. **分享管理（`/shares`）**：为配置创建分享链接并勾选「动态」，可选填到期时间。
5. **客户端导入**：将返回的完整 URL 填入 Clash / Mihomo 客户端订阅栏即可；此后调整节点或规则只需在客户端刷新订阅，链接无需更换。

可使用 `curl` 验证分享端点下发结果（令牌错误、链接过期或 `shareId` 不存在时返回拒绝）：

```bash
curl "http://localhost:3000/api/share/<shareId>?token=<accessToken>"
```

---

## 安全说明

- **严禁提交 `data/` 目录**：管理员账号口令、JWT 密钥与运行期数据库配置均保存在 `data/config.json`，仓库默认 `.gitignore` 已忽略 `/data`。
- **确保 `jwt.secret` 非空**：初始化向导会自动生成随机密钥；若跳过向导手工创建配置，务必填写强随机 `jwt.secret`，切勿留空回退至代码默认测试值。
- **公网暴露与限流**：登录页启用了图形验证码与连续失败次数锁定（默认 3 次），接口限流基于单实例内存实现（多副本部署不共享计数）；公网部署请务必通过反向代理套用 HTTPS。
- **妥善保管订阅与公开令牌**：分享链接（`?token=`）、代理集中转（`/api/proxy-provider/{token}`）与托管规则集（`/api/ruleset/{token}/{name}`）均凭 URL 中的随机令牌鉴权，建议对外分享的链接设置 `expiresAt` 过期时间。

---

## 技术参考

<details>
<summary>📁 项目结构（对照当前代码树）</summary>

```text
clash-config-manage/
├── prisma/
│   ├── schema.prisma                # 当前启用的 Prisma Schema
│   ├── schema.sqlite.prisma         # SQLite 数据源模板
│   └── schema.mysql.prisma          # MySQL 数据源模板
├── data/                            # 运行期数据：config.json、clash.db、proxy-runtime/
├── src/
│   ├── middleware.ts                # 鉴权拦截、公开端点放行与 JWT 格式校验
│   ├── app/
│   │   ├── (setup)/setup/           # 首次初始化向导
│   │   ├── (auth)/login/            # 登录页（含图形验证码）
│   │   ├── (dashboard)/             # 订阅 / 节点 / 代理网关 / 模板 / 规则集 / 配置编排 / 分享
│   │   ├── (public)/share/          # 公开分享浏览页
│   │   └── api/                     # App Router API 路由
│   ├── components/                  # ui / layout / nodes / groups / config / proxy-gateway / share
│   └── lib/
│       ├── config.ts / db.ts / setup.ts         # 运行期配置、Prisma 单例与 MySQL 建库
│       ├── auth.ts / captcha.ts / rate-limit.ts # JWT 签发校验、图形验证码与限流
│       ├── clash-parser.ts / clash-generator.ts # 订阅解析与 Clash YAML 生成
│       ├── clash-general.ts / clash-dns.ts      # 常规与 DNS 配置解析/序列化/校验
│       ├── clash-rules.ts / clash-rule-providers.ts / clash-proxy-providers.ts
│       ├── rule-provider-service.ts / rule-snippet-utils.ts / config-build.ts
│       ├── proxy-runtime/           # Mihomo 子进程管理、配置构建、探测、流量与内存采集
│       └── services/connectivity.ts # 节点连通性批量探测
├── Dockerfile
├── docker-compose.yml
└── docker-entrypoint.sh
```

</details>

<details>
<summary>🗄️ 数据库模型（Prisma）</summary>

| 模型 | 核心字段与职责 |
|------|----------------|
| `ProxyNode` | `name`, `type`, `server`, `port`, `config`(JSON), `groupId?`, `subscriptionId?`；含最近测活字段 `lastTestStatus`, `lastLatency`, `lastTestPort`, `lastTestMethod`, `lastTestError`, `lastTestedAt` |
| `Group` | `name`, `type`(`select`/`url-test`/`fallback`), `sortOrder`, `subscriptionId?` |
| `Subscription` | `name`, `url`, `yamlContent?`, `enabled`, `providerToken?`, `proxyMode`(`direct`/`relay`), `fetchProxy?`, `interval`, `namePrefix`, `filter`, `excludeFilter`, `lastSyncAt?` |
| `Template` | `name`, `description?`, `content`(YAML 骨架), `isDefault` |
| `Config` | `name`, `templateId`, `nodeMapping`(JSON), `ruleProviderIds`(有序 JSON 数组), `content`(生成后的 YAML) |
| `RuleProvider` | `name`, `type`(`http`/`file`), `behavior`, `format`, `url`, `path`, `interval`, `isPreset`, `presetTag?`, `extra`(透传键 JSON) |
| `HostedRuleSet` | `name`, `behavior`, `format`, `content`, `token`(公开端点 `/api/ruleset/{token}/{name}` 凭证) |
| `RuleSnippet` | `name`, `description?`, `rules`(JSON 数组), `providerIds`(依赖规则集 ID 数组) |
| `ShareLink` | `shareId`, `accessToken`, `configId?`, `configName?`, `configContent?`, `title?`, `description?`, `expiresAt?`, `views`, `isDynamic` |
| `ProxyGatewayConfig` | 全局共享网关设置：`enabled`, `listenAddress`, `listenPort`(默认 `10808`), `protocol`(`mixed`/`http`/`socks5`) |
| `ProxyChannel` | 通道编排：`accessMode`(`gateway`/`standalone`), `username`, `password`, `listenAddress`, `listenPort?`, `protocol`, `nodeIds`, `groupIds`, `filter`, `excludeFilter`, `blockedNodeIds`, `strategy`, `loadBalanceStrategy`, `hashKey`, `activeNodeId?`, `chainHops`(最多 5 跳), `probeUrl`, `probeInterval` |

</details>

<details>
<summary>🔌 API 接口总览</summary>

除 `/login`、`/setup`、`/share/*`、`/api/auth/*`、`/api/setup/status`、`/api/setup/validate-db`、`/api/setup/initialize`、`GET /api/share/*`、`GET /api/ruleset/*`、`GET /api/proxy-provider/*` 外，其余接口均由 [src/middleware.ts](./src/middleware.ts) 校验 `clash-auth-token` Cookie。

| 模块 | 接口路径 |
|------|----------|
| **节点** | `GET/POST/PUT /api/nodes` · `DELETE /api/nodes?id=...` · `POST /api/nodes/test` · `POST /api/nodes/import` |
| **分组** | `GET/POST/PUT /api/groups` · `DELETE /api/groups?id=...` |
| **订阅** | `GET/POST/PUT /api/subscriptions`（`{ id, action: "sync" }` 触发同步）· `DELETE /api/subscriptions?id=...` |
| **代理集中转** | `GET /api/proxy-provider/[token]`（**公开接口**，返回清洗后的 Clash `proxies:` YAML） |
| **代理网关** | `GET/PUT /api/proxy-gateway/settings` · `GET/POST /api/proxy-gateway/channels` · `PUT/DELETE /api/proxy-gateway/channels/[id]` · `GET /api/proxy-gateway/channels/[id]/password` · `POST .../[id]/test` · `POST .../[id]/ip-lookup` · `POST .../[id]/switch` · `POST .../[id]/disconnect` · `GET /api/proxy-gateway/connections` · `DELETE /api/proxy-gateway/connections/[id]` · `GET/POST /api/proxy-gateway/runtime` |
| **模板与配置** | `GET/POST/PUT /api/templates` · `DELETE /api/templates?id=...` · `GET/POST/PUT /api/configs` · `DELETE /api/configs?id=...` |
| **规则集与片段** | `GET/POST/PUT /api/rule-providers` · `DELETE /api/rule-providers?id=...[&force=1]` · `POST /api/rule-providers/adopt` · `GET/POST/PUT /api/hosted-rule-sets` · `DELETE /api/hosted-rule-sets?id=...` · `GET /api/ruleset/[token]/[name]`（**公开接口**）· `GET/POST/PUT /api/rule-snippets` · `DELETE /api/rule-snippets?id=...` |
| **分享** | `GET/POST /api/share` · `DELETE /api/share?shareId=...` · `POST /api/share/batch-delete` · `GET /api/share/[shareId]?token=...`（**公开接口**） |
| **认证与初始化** | `POST /api/auth/login` · `POST /api/auth/logout` · `GET /api/auth/status` · `GET /api/auth/captcha` · `GET /api/setup/status` · `POST /api/setup/validate-db` · `POST /api/setup/initialize` |

</details>

<details>
<summary>🛠️ 本地开发命令与技术栈</summary>

```bash
npm run dev          # 启动 Next.js 开发服务器
npm run build        # 生产构建
npm run start        # 启动生产服务器
npm run lint         # 运行 ESLint 检查
npm run db:push      # 同步 Prisma schema 到数据库
npm run db:studio    # 打开 Prisma Studio
npm run db:generate  # 重新生成 Prisma Client
```

- **核心技术栈**：Next.js 14（App Router）+ TypeScript 5、Prisma + SQLite / MySQL、Tailwind CSS + shadcn/ui、Zustand、@dnd-kit、js-yaml、jose、Mihomo（Clash.Meta）。
- **界面主题**：默认深色主题，支持在侧边栏底部切换深色、浅色或跟随系统主题。

</details>

---

## 贡献与 License

欢迎提交 Issue 与 Pull Request；提交前请运行 `npm run lint` 与 `npm run build` 确认通过。

## License

[MIT](./package.json)
