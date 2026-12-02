# 设计：规则集独立建模（规则集库 / 托管规则集 / 规则片段）

- 日期：2026-12-02
- 状态：已批准（用户选择方案 B：配置保存规则集引用）
- 关联：`docs/superpowers/specs/2026-07-08-rule-providers-editor-design.md`、`CONTEXT.md`
- 参考：https://github.com/PrintNow/clash-config-store

## 背景

当前 `rule-providers` 只作为配置 YAML 的一部分存在（`src/lib/clash-rule-providers.ts` 负责解析/序列化，编辑器逐条内联编辑）。同一个规则集在多份配置里各存一份定义，无法复用，也无法集中改名、更新 URL。规则校验只覆盖了 provider 字段合法性与 `RULE-SET` 引用存在性。

参考项目把规则集拆成独立实体：`RuleProvider`（规则集库，含内置预设）、`HostedRuleSet`（自托管规则内容，公开链接下发）、配置只保存 `rule_provider_ids`。本项目采用同样的方向（方案 B），并额外提供「规则片段」。

## 目标与成功标准

- 规则集定义集中存放在「规则集库」，配置只保存**引用 ID 列表**（有序），生成时解析注入。
- 库内提供内置预设（Loyalsoldier 文本规则集、MetaCubeX `.mrs` 规则集），首次使用时自动写入。
- 配置编辑器改为从库中选择规则集、排序、移除；定义编辑统一在规则集库页完成。
- 库中重命名规则集时，自动重写所有引用配置的 `RULE-SET` 规则并重新生成内容；更新/删除时联动重新生成（删除默认拒绝，`force=1` 时清除引用）。
- 旧配置（`rule-providers` 内联在 content 中、无引用 ID）在首次读取/保存时自动「收养」为库条目，不丢数据。
- 托管规则集：库内维护规则内容，提供带 token 的公开只读链接（支持 ETag），可被任意 `type: http` 规则集引用。
- 规则片段：命名的一组规则 + 依赖的规则集 ID，可一键插入配置（去重），并自动补齐规则集引用。
- 规则校验增强：完整的 mihomo 规则类型白名单、`MATCH/FINAL` 必须位于末尾、目标必须是内置策略或已存在的分组、`RULE-SET` 引用必须存在。
- 既有纯函数自检（`*.check.ts`）全部通过；`npx tsc --noEmit` 与 `npm run lint` 通过。

## 非目标

- 不引入「订阅启用规则集」这类多租户语义（本项目单管理员）。
- 不改变 `Config.content` 作为「成品 YAML」的定位：content 仍是可导出成品，只是其中 `rule-providers` 段由库定义派生。
- 不支持托管 `.mrs` 二进制内容（内容按文本存储，`yaml`/`text`）。

## 数据模型

```prisma
model RuleProvider {
  id        String   @id @default(cuid())
  name      String   // rule-providers 键名，RULE-SET 引用此名
  type      String   @default("http")   // http | file
  behavior  String   @default("domain") // domain | ipcidr | classical
  format    String   @default("yaml")   // yaml | text | mrs
  url       String   @default("")
  path      String   @default("")
  interval  Int      @default(86400)
  isPreset  Boolean  @default(false)
  presetTag String?  // loyalsoldier | metacubex
  createdAt DateTime @default(now())
  updatedAt DateTime @updatedAt
  @@index([name])
}

model HostedRuleSet {
  id        String   @id @default(cuid())
  name      String   @unique
  behavior  String   @default("domain")
  format    String   @default("yaml") // yaml | text
  content   String
  token     String   @unique          // 公开链接凭证（非密钥，仅防猜测）
  createdAt DateTime @default(now())
  updatedAt DateTime @updatedAt
}

model RuleSnippet {
  id          String   @id @default(cuid())
  name        String
  description String?
  rules       String   // JSON string[]
  providerIds String   @default("[]") // JSON string[]（RuleProvider.id）
  createdAt   DateTime @default(now())
  updatedAt   DateTime @updatedAt
}

model Config {
  // ...
  ruleProviderIds String @default("[]") // JSON string[]，有序
}
```

`RuleProvider.name` 不设唯一约束（预设与自定义可能同名；生成时同一配置内按名去重并报错）。

## 关键决策

| 决策点 | 选择 | 理由 |
|---|---|---|
| 配置引用方式 | `Config.ruleProviderIds` JSON 字符串 | 与 `nodeMapping` 现行存储风格一致，避免多一张关联表 ×3 套 schema |
| content 定位 | 仍为成品 YAML；库变更时**写时**重算所有引用配置 | 与现有「content 即成品」不变式一致；读取路径无需逐条重生成 |
| 旧数据迁移 | 懒迁移：`GET /api/configs?id=`、`POST /api/rule-providers/adopt` 时收养内联定义 | 无迁移框架，additive `db push` 即可上线；重复执行幂等 |
| 预设写入 | 规则集库内无 `isPreset` 行时整体写入 | 无需额外种子表；用户删掉全部预设才会重新出现 |
| 改名联动 | 服务端改写所有引用配置的 `RULE-SET` 值并重生成 content | 对应参考项目的 `rename-refs`，避免配置失效 |
| 删除被引用规则集 | 默认 409 并列出配置；`force=1` 清除引用 | 与分组删除的谨慎交互一致 |
| 托管规则集 URL | `GET /api/ruleset/{token}/{name}`，公开、ETag、限流 | 复用现有 `/api` 中间件白名单与限流设施 |
| 编辑器职责 | 只选择/排序/移除；定义编辑在规则集库页 | 规则集是共享资源，避免配置间分叉 |
| 规则片段 | 独立表 + 「应用到配置」；不自动建库条目 | 片段是规则文本的复用，不属于规则集 |

## 模块划分

- `src/lib/rule-provider-presets.ts`：内置预设定义（纯数据）。
- `src/lib/rule-provider-service.ts`：预设写入、收养、按 ID 解析、库记录 → 编辑器条目、库变更联动重生成。
- `src/lib/config-build.ts`：从「骨架 content + nodeMapping + 规则 + 规则集」构建成品 YAML 的服务端唯一入口；`/api/configs`、`/api/share/[shareId]`、联动重生成共用。
- `src/lib/base-url.ts`：从 share 路由抽出的受控 `getTrustedBaseUrl`，供托管规则集链接使用。
- `src/lib/clash-rules.ts`：补齐复合规则解析（`AND/OR/NOT/SUB-RULE`、`*-REGEX` 含逗号 payload），新增 `MIHOMO_RULE_TYPES`、`validateRules`。
- `src/lib/clash-rule-providers.ts`：`RuleProviderItem` 增加 `id`、`format`；序列化输出 `format`；校验改为复用 `validateRules`。

## API

| 方法 | 路径 | 说明 |
|---|---|---|
| GET/POST/PUT/DELETE | `/api/rule-providers` | 规则集库 CRUD；PUT 改名联动规则、重生成配置；DELETE 被引用时 409 / `force=1` |
| POST | `/api/rule-providers/adopt` | 把一段 YAML 中的内联 `rule-providers` 收养进库，返回有序条目 |
| GET/POST/PUT/DELETE | `/api/hosted-rule-sets` | 托管规则集 CRUD，GET 附带公开 URL |
| GET/POST/PUT/DELETE | `/api/rule-snippets` | 规则片段 CRUD（GET 附带引用规则集现状） |
| GET | `/api/ruleset/{token}/{name}` | 公开只读下发，ETag/304，`publicLimiter` |
| GET | `/api/configs?id=` | 响应新增 `ruleProviderIds`、`ruleProviders`（已解析定义） |
| POST/PUT | `/api/configs` | 接收 `ruleProviderIds`（有序）；缺省时沿用旧的 `ruleProviders` 内联通道（兼容） |
| GET | `/api/share/[shareId]` | 动态分享按引用 ID 解析规则集后生成 |

## UI

- 侧边栏「产出」组新增「规则集库」`/rule-sets`，页内三个 Tab：规则集库 / 托管规则集 / 规则片段。
- 配置编辑器 `RuleProvidersEditor` 改为「已选规则集列表 + 从库添加 + 拖拽排序 + 跳转库管理」，不再内联编辑字段。
- 配置创建页/编辑页加载库列表，保存时提交 `ruleProviderIds`；创建页在选中模板时调用 adopt 接口把模板内联规则集收进库。
- `RulesEditor`：类型下拉补齐完整类型；`MATCH/FINAL` 不在末尾时显示警告与「移到末尾」按钮。

## 验证

- `npx tsc --noEmit`
- `npm run lint`
- `npx tsx src/lib/clash-rules.check.ts`（含新增复合规则/校验用例）
- `npx tsx src/lib/clash-rule-providers.check.ts`（含 `format`、`id` 往返）
- `npm run build`
- 手工：旧配置打开编辑页 → 规则集自动进库；库内改名 → 配置规则目标同步；删除被引用规则集被拒绝；托管规则集公开链接可访问。
