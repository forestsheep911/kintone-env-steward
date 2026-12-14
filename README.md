# kintone-env-Steward

`kintone-env-Steward` 是一个帮助用户理解、建设和演进 kintone 环境的 Codex 插件项目。
它围绕配置对象、依赖关系和操作机制建立共同能力，支持环境治理、新建系统和存量
改造。当前已实现的运行能力仍限于部分配置的只读采集与报告；建设和演进执行属于规划。

当前版本是开发版（`0.0.17`）。它提供基于 React、Vite 和 shadcn 组件结构的自适应
本地配置工作台，不需要手工编辑配置文件。简单任务只显示必要字段；多环境、证书、
或实施目标等复杂任务会自动显示完整设置。聊天中已经确认的非敏感信息可以在
启动时预填，用户名和密码仍只在本机页面中录入。只读分析完成后会生成独立的
HTML 治理报告，并通过 `127.0.0.1:4318` 提供本地浏览、筛选和 App 结构下钻。

## 为什么做这个项目

kintone 很容易从少量 App 快速成长为业务关键系统，但环境长期演进后，常见问题
并不只在记录数据本身，而在配置层：

- App、字段和流程缺少统一的命名与设计基线；
- 权限、负责人和用途随着人员与业务变化而失真；
- JavaScript/CSS、插件、Webhook 和外部集成缺少清单；
- 测试、交付和生产环境之间的 schema 差异难以解释；
- 整改依赖人工经验，缺少证据、优先级、审批和复核闭环。

本项目把这些问题视为“环境治理”，而不是一次性的 App 检查。

## 产品能力与共同链路

- 理解环境：说明对象、关系、运行机制和未知项，支持盘点、治理与差异分析。
- 建设系统：把需求变成目标蓝图，在隔离环境逐步验证创建、部署和验收。
- 演进系统：在已有数据、流程和集成约束下，规划并验证变更。

三个层级表示能力成熟度。操作授权和具体任务风险分别判断，详见
[产品概念图](docs/concept-model.md)。以下为目标链路，尚未全部实现。

```text
环境发现 → 现状快照与依赖
需求 / 治理发现 → 目标蓝图
现状 + 目标 → 变更计划 / 差异预览
  → 明确审批后执行
  → 复核与治理记录
```

首版默认只读。任何写操作都必须由后续实现显式支持，并在当次任务中获得用户对
目标和变更内容的明确授权。

## 范围

核心关注：

- 环境、空间和 App 清单；
- 用户、组织、组、服务账号与管理员身份；
- 字段、布局、视图、流程管理与权限；
- 自定义 JavaScript/CSS、插件、Webhook 与外部集成；
- App 所有者、用途、生命周期、重复与废弃风险；
- 环境间 schema/config 差异；
- 治理基线、例外、整改计划和验证证据；
- 系统建设蓝图，以及实施所必需的受控数据导入、迁移与正确性校验。

暂不作为核心：

- 面向具体业务的销售、续约或经营看板；
- 大规模记录内容分析或数据质量修复；
- 未经审批的自动配置变更；
- 备份、迁移和发布平台的完整替代品。

记录数据以后可以用来补充判断，例如空字段比例、长期无记录更新或流程滞留，但
它必须与 schema/config 治理分层。

## 仓库结构

```text
.
├── docs/
├── plugins/
│   └── kintone-env-steward/
│       ├── .codex-plugin/plugin.json
│       ├── .mcp.json
│       └── skills/kintone-env-steward/
└── .env.example
```

## 文档入口

- [产品背景](docs/product-background.md)
- [产品概念图与共同模型](docs/concept-model.md)
- [产品范围与能力边界](docs/product-scope.md)
- [技术架构](docs/architecture.md)
- [能力路线图](docs/roadmap.md)
- [能力目录契约与离线验证](docs/capability-catalog.md)
- [蓝图与变更计划的离线契约](docs/blueprint-change-plan.md)
- [六对象库存业务操作契约](docs/business-operation-contract.md)
- [库存原生配置预览](docs/inventory-configuration-preview.md)
- [库存开发环境配置部署命令](docs/inventory-development-deployer.md)
- [库存平台约束与修正](docs/inventory-platform-issues.md)
- [六对象库存样板：字段、关系与流程](docs/inventory-sample-design.md)
- [库存样板的开发环境验证计划](docs/inventory-development-validation.md)
- [运行时凭据与读取限速](docs/runtime-credentials.md)
- [开发环境接入与基线](docs/development-baseline.md)
- [kintone 开发知识来源](docs/knowledge-sources.md)
- [从固定源码材料构建业务样板](docs/source-business-development.md)
- [开发实践中的困难与处理办法](docs/development-lessons.md)
- [参考项目结论](docs/reference-projects.md)
- [官方 MCP 接入](docs/mcp-integration.md)
- [多环境治理工作流](docs/multi-environment-workflow.md)
- [本地环境配置台规格](docs/local-configuration-console.md)

## 开发状态

当前工作区版本已接入本地 SQLite 扫描存储（需要 Node.js 24.16+），逐资源落盘，支持
历史查询、失败重试和 JSON 快照导出；原有 HTML 报告流程保留。详见
[本地扫描存储](docs/local-scan-storage.md)。

已完成 Git 仓库、Codex 插件基础结构、单一入口治理 skill、治理对象与安全边界，
并接入 kintone 官方 MCP `1.9.0` 的只读配置工具集。v0.0.17 的本地配置工作台支持
直接输入账号信息；真实值保存到 git-ignored 的本机文件，环境契约使用更易读的 YAML：

```powershell
node plugins/kintone-env-steward/skills/kintone-env-steward/scripts/config-ui-server.mjs
```

打开 `http://127.0.0.1:4317` 后即可编辑当前工作目录的环境契约。服务器不接受公网或
局域网连接，配置中只保存凭据环境变量名，不保存真实凭据。

治理运行生成 `snapshot.json` 后，插件会在同一运行目录创建 `report-site/`，并在
`http://127.0.0.1:4318` 展示。报告只包含治理证据和结构信息，不包含凭据或记录内容。

`0.0.17` 提供可重复的一键只读分析入口：

```powershell
node plugins/kintone-env-steward/skills/kintone-env-steward/scripts/analyze-environment.mjs `
  --workspace . `
  --environment customer-source
```

当前开发分支的只读采集器需要 Node.js 24.16 或更高版本。扫描证据保存在工作区 SQLite，
并继续导出 JSON 与本地报告。[本地扫描存储](docs/local-scan-storage.md)说明历史复核和中断续跑。
用 `--include-admin-ui` 补充管理页可见的 App 目录、容量和管理设置摘要，
快照将这部分标记为 `ui-derived`。用 `--include-app-settings` 补充官方 REST 应用设置。

身份治理已进入快照契约，但 `0.0.17` 仍明确标记为未采集。下一步先为样板系统
补齐所需覆盖、版本化契约、差异比较与离线验证，再打通隔离环境新建及第二版升级。
更广的只读治理覆盖并行推进。具体验收门槛见 [路线图](docs/roadmap.md)。

M1 首个单元已提供能力目录 v0.1 Schema、合成样例与开发期离线验证。运行
`npm ci --ignore-scripts` 后使用 `npm test` 检查；详见
[能力目录契约](docs/capability-catalog.md)。合成写能力状态不代表真实支持，插件运行时仍只读。

M1 也已提供蓝图 v0.1/v0.2、变更计划 v0.2 与库存业务操作契约 v0.1 的 Schema、完整合成样例和开发期离线验证器。
计划绑定既有普通 Space 与线程、系统 App 清单、步骤和恢复边界，并评估声明的环境
App 数量容量。无复核时间的有效计划返回容量未知，退出码为 `3`；容量充足为 `0`，
不足为 `4`。工具不访问 kintone 或修改现有 App，也不判断执行就绪。详见
[蓝图与变更计划的离线契约](docs/blueprint-change-plan.md)。


`npm run preview:inventory -- <blueprint.json> --operations <operations.json> --output <new-file.json>`
生成绑定两个精确输入摘要的六 App 原生配置预览。它不访问环境或读取凭据，拒绝覆盖已有输出。
配置预览不代表部署或业务执行就绪，业务执行仍为 `NOT IMPLEMENTED`。
详见[原生配置预览](docs/inventory-configuration-preview.md)。

仓库内独立的[库存开发部署器](docs/inventory-development-deployer.md)已在授权开发环境
完成六 App、107 个业务叶字段及布局的部署和回读；全套 660 项测试通过。
这不改变已发布插件 v0.0.17 的只读边界，业务记录操作仍为 `NOT IMPLEMENTED`。
实际结果和下一阶段验收见[开发环境验证](docs/inventory-development-validation.md)。

2026-11-14 已增加[库存桌面草稿工作台](docs/inventory-customization.md)，提供统一导航、
身份生成、商品带入和精确数量校验；手写 CSS 使用专属前缀，不引入 Tailwind。
六个 App 已发布，实际商品和采购草稿保存通过，库存过账与服务端权限仍未实现。

2026-11-15 已增加[库存业务核心与本机状态入口](docs/inventory-business-runtime.md)，
15 个动作可生成受约束的业务计划，本机入口已真实验证采购提交与取消。
[业务工作逻辑与状态图](docs/inventory-how-it-works.md)区分已验证能力与待开放的收发货、冲销和权限。
