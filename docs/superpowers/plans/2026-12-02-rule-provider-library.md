# 实施计划：规则集独立建模

- 日期：2026-12-02
- 设计：`docs/superpowers/specs/2026-12-02-rule-provider-library-design.md`

## 步骤

| # | 变更 | 验证 |
|---|------|------|
| 1 | 三套 Prisma schema 增加 `RuleProvider` / `HostedRuleSet` / `RuleSnippet`，`Config` 增加 `ruleProviderIds` | `prisma generate`、`db push` 成功 |
| 2 | `clash-rules.ts` 补齐复合/正则规则解析、完整类型白名单、`validateRules` | `npx tsx src/lib/clash-rules.check.ts` |
| 3 | `clash-rule-providers.ts` 增加 `id` / `format`，序列化按需输出 `format` | `npx tsx src/lib/clash-rule-providers.check.ts` |
| 4 | 新增 `rule-provider-presets.ts`（Loyalsoldier 13 + MetaCubeX 26）、`rule-provider-service.ts`（预设、收养、解析、联动） | 服务层冒烟：预设 39、收养幂等、改名同步 |
| 5 | 新增 `config-build.ts`，`/api/configs`、动态分享共用生成入口 | `tsc` / 构建 |
| 6 | 新增 `/api/rule-providers`（含 adopt）、`/api/hosted-rule-sets`、`/api/rule-snippets`、公开 `/api/ruleset/[token]/[name]`；middleware 放行 | 构建通过；公开路由独立于登录 |
| 7 | 规则集库页面 `/rule-sets`（三个 Tab）、侧边栏入口 | `npm run build` |
| 8 | 配置创建/编辑页改为引用库、加载库与片段、保存 `ruleProviderIds`、应用/保存规则片段 | `tsc` / `lint` |
| 9 | `RuleProvidersEditor` 改为「选库 + 排序 + 管理入口」，`RulesEditor` 补类型、MATCH 警告、片段工具栏 | `lint` |
| 10 | 文档：CONTEXT 术语、README 模型/API | 人工检查 |

## 关键约束

- `Config.content` 仍是成品 YAML；库变更时**写时**重算所有引用配置。
- 旧配置懒迁移：`GET /api/configs?id=` 或 `/api/rule-providers/adopt` 时收养内联定义，幂等。
- 删除被引用规则集默认 409；`force=1` 时移除引用并删除对应 `RULE-SET` 规则后重生成。
- 配置保存对规则做严格语义校验（仅当显式提交 rules），历史配置的无关保存不受影响。

## 验证命令

```bash
npx tsc --noEmit
npm run lint
npx tsx src/lib/clash-rules.check.ts
npx tsx src/lib/clash-rule-providers.check.ts
npx tsx src/lib/clash-dns.check.ts
npm run build
```
