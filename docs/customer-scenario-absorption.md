# 客户需求场景吸收（55 仓库）

## 目标

从固定归档的 **55 个客户源码仓库**中吸收**客户需求场景**，用于后续在 kintone 上独立设计与验证。吸收的是业务要解决的问题、角色、验收边界和须保留的客户意图，**不是**历史实现、原表结构或插件写法。

这与 [知识来源](knowledge-sources.md) 中的约定一致：材料在忽略目录，研究证据不进 Git；进 Git 的是**可版本化的场景目录**和工具。

## 当前分层

| 层级 | 数量 | 含义 |
| --- | ---: | --- |
| 已选典型系统 | 12 | 经独立 portfolio 审查，已在 `tools/source-business/domains/` 有重设计领域模块，可编蓝图、跑合成验收。 |
| 场景待吸收 | 43 | 已完成 triage 研究、但未进入 12 典型集；只提炼场景条目，不部署旧代码。 |
| 通用台账原型 | 12 | `docs/subsystems-12-build.md` 中的 Space 样板，**不是** 55 源码 portfolio 的同一套选择；保留作配置实验，不与源码典型混为一谈。 |

典型 12 与 registry 一致：`registeredSystems()` 与 `buildSourceBlueprint` 使用的 `selection-proposal.json` 必须对齐。

## 仓库内产物

- Schema：[customer-scenario-portfolio.schema.json](../plugins/kintone-env-steward/skills/kintone-env-steward/references/customer-scenario-portfolio.schema.json)
- 目录数据：[customer-scenario-portfolio.catalog.json](../data/customer-scenario-portfolio.catalog.json)
- 典型锚点与 2water 预设映射：[customer-scenario-typical-links.json](../data/customer-scenario-typical-links.json)
- CLI：[customer-scenario-portfolio.mjs](../tools/customer-scenario-portfolio.mjs)

每条目录项包含：

- `customer_scenario`：标题、问题陈述、角色、验收结果、保留的客户意图、`explicit_non_goals`
- `implementation_policy`：固定为 `redesign_from_evidence`
- 典型项另有 `system_id` 与 `links.domain_module`，指向重设计领域代码

## 工作流

1. **仅有典型 12（本机无研究目录时）**  
   ```bash
   node tools/customer-scenario-portfolio.mjs seed-typical
   node tools/customer-scenario-portfolio.mjs validate
   ```
   生成 12 条典型场景；`repository_id` 为占位，待研究目录可用后由 `sync-research` 覆盖为真实仓库名。

2. **研究目录就绪后（完整 55 条）**  
   **不要求多台开发机共用 NAS 或同一挂载点。** 每台电脑只要把「研究卷」放在本机可读的忽略目录即可；`discover` 会按顺序尝试：环境变量、`research-root.local.json`、默认相对路径，并**扫描** `outputs/kintone-env-steward/incoming/` 与 `business-research/` 下含标记文件的子目录。

   研究卷内需有 `portfolio-review/selection-proposal.json`、`source-triage-checkpoint.json` 及各 study JSON。推荐本机落点（任选其一）：

   - `outputs/kintone-env-steward/business-research/2026-11-15-source-derived-12/`
   - `outputs/kintone-env-steward/incoming/business-research/2026-11-15-source-derived-12/`（从 Shared Zone 等解压时常用）

   指向任意绝对路径：

   ```powershell
   node tools/customer-scenario-portfolio.mjs set-research-root --path 'D:\data\2026-11-15-source-derived-12'
   # 或会话内：$env:KINTONE_CUSTOMER_RESEARCH_ROOT = 'D:\data\...'
   npm run absorb:customer-scenarios
   ```

   若研究卷或源码快照在别的盘符/共享上，仍可用仓库里的 `link-business-research.ps1` / `link-customer-code-snapshots.ps1` 做 junction（**可选**，非唯一方式）。客户源码 7z **不是**研究卷，不能代替 `selection-proposal`。

   吸收前可运行 `node tools/customer-scenario-portfolio.mjs preflight` 查看目录条数与研究根是否就绪。

   ```bash
   node tools/customer-scenario-portfolio.mjs discover
   # 或设置 KINTONE_CUSTOMER_RESEARCH_ROOT 后：
   node tools/customer-scenario-portfolio.mjs absorb
   ```

   `absorb` 会写入 12 典型 + 43 `scenario_backlog`。backlog 项根据 study 文本和 [typical-links](../data/customer-scenario-typical-links.json) 中的关键词，自动填入 `related_typical_system_ids`（可再在 study JSON 里显式覆盖）。同时在忽略目录 `outputs/kintone-env-steward/scenario-portfolio-absorption/<时间戳>/review-summary.json` 生成复核摘要（不含 study 全文）。

   吸收后运行 `npm run audit:customer-scenarios` 列出仍像占位符、缺典型关联或缺验收条目的 backlog，便于人工改 study 后重新 `absorb`。

3. **Shared Zone 私人库（Notion）**  
   交接材料在 Notion「共享文件｜私人库」，不是 Cursor 内置 Notion MCP（`parking` 集成未授权）。本机用 Azure CLI 别名 **`az2`** 读 Key Vault，再用 `C:\Users\bxu\dev\personal\notion-file-sharing` 下脚本查询（示例：`$env:NOTION_AZURE_CLI='az2'; node scripts/list-private-records.mjs`）。

   | 记录 | 用途 |
   | --- | --- |
   | `kintone-env-steward 接手运行包 · 39c6ca2` | Steward 固定提交 `39c6ca2` 的运行包（含 `START-HERE.md`），**不含** 55 仓库 study JSON。 |
   | `大项目代码备份` | 附件 `SH-SE客户自定义项目合集-2026-11-11.7z`（约 927 MB 客户源码快照），解压后可 junction 到 `customer-code-snapshots/2026-11-11`。 |

   **完整 55 条吸收**需要研究卷三件套（`portfolio-review/selection-proposal.json`、`source-triage-checkpoint.json`、各 `studies/*.json`）。私人库当前只有源码 7z，**没有**单独研究附件时，在本机**重新研究**：

   1. 从 7z 解压到忽略目录，生成 **恰好 55 条**仓库清单：  
      `node tools/sh-se-portfolio-manifest.mjs from-dir --dir <快照根> --write` → `data/sh-se-customer-portfolio.repos.json`  
      （勿用 `sync` 扫全组织：排除后仍有约 160 仓，与固定 55 归档不一致。）
   2. 按清单拉 GitHub 元数据并写出研究卷：  
      `npm run refresh:customer-scenarios-research`（默认输出 `outputs/.../incoming/business-research/2026-11-15-source-derived-12/`）
   3. 用本地快照补全 study 文案与典型关联（不读客户线上环境）：  
      `npm run enrich:customer-scenarios-snapshots`（要求 `customer-code-snapshots/2026-11-11/sh-se-customer-repos` 已解压）
   4. （可选深化）从快照 JS 摘录流程/事件语义（脱敏）：`npm run triage:customer-scenarios-snapshots`
   5. （可选深化）按 `scenario_clusters` 生成分簇业务目标与验收：`npm run deepen:customer-scenarios-clusters`（或 `deepen:customer-scenarios-pending` 清队）
   5b. （可选深化）从快照 JS 行注释摘录业务线索：`npm run harvest:customer-scenarios-comments`（写入 study `observed_business_rules`，吸收进目录 `preserved_customer_intent`）
   6. `npm run absorb:customer-scenarios` → `validate` → `audit`  
      43 条 backlog 可持续迭代：`enrich` → `triage` → 人工修订 `studies/<repo>.json` → 再 `absorb`。

### 持续分析进度

```bash
npm run analyze:customer-scenarios
```

写入 `outputs/kintone-env-steward/scenario-portfolio-absorption/latest-analysis.json`（忽略目录），汇总每仓 L1–L5 标志、目录验收条数与待深化计数。经验条目见 [EXP-044](development-lessons.md)。

### Backlog 深化排队

按模块规模与已研究深度排序，优先攻坚面大、triaged 仍浅的仓库：

```bash
node tools/customer-scenario-portfolio.mjs research-queue
```

单仓深化示例：

```bash
node tools/customer-scenario-snapshot-triage.mjs --apply --repository hikari
npm run absorb:customer-scenarios
```

4. **与交付衔接**  
   - 典型系统：继续走 [source-business 开发](source-business-development.md) → 子系统部署器 → 合成验收。  
   - 待吸收场景：先写入目录，再按优先级转为 2water 试跑单或新的领域模块；试跑单遵循 [2water 队列](2water-queue.md) 的「每单一个验证问题」原则。  
   - 下单时引用目录中的 `acceptance_outcomes`，不把旧实现细节写进验收字段。  
   - 从目录生成发单草稿 JSON（字段与 [2water-publish](../tools/2water-publish.py) 一致）：
     ```bash
     node tools/customer-scenario-portfolio.mjs intake-draft --system-id nonstandard_rfq --out draft.json
     node tools/customer-scenario-portfolio.mjs list --tier scenario_backlog
     ```
     完整验收条目写在草稿的「复验约定」；`acceptance_criteria` 自动截断至 App 617 当前 255 字符上限。

## 不做的事

- 不执行、不安装客户快照代码。  
- 不把客户凭据、审查细节或 study 全文提交进 Git。  
- 不因为某仓库「以前做过 UI」就照搬字段和流程；缺陷与临时逻辑记入 `explicit_non_goals` 或研究备注，不进入保留意图。