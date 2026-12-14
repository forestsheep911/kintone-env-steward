# 蓝图与变更计划的离线契约

蓝图描述系统需要哪些 App、字段、布局和业务验收条件。变更计划描述在哪个环境、
按什么步骤在指定普通 Space 的线程内新建这些 App。蓝图支持 v0.1 与 v0.2，计划保持 v0.2。
开发工具检查两份文件是否一致，并评估声明的环境 App 数量容量，不访问 kintone，
不生成计划，也不执行操作。插件 v0.0.17 的运行能力仍只读。

```mermaid
flowchart LR
    B["蓝图<br/>想建什么、怎样才算可用"] --> P["草案计划<br/>在哪建、按什么顺序、失败怎么办"]
    S["现状基线<br/>已知情况与信息缺口"] -. "引用，尚未核实证据" .-> P
    B --> V["当前离线检查<br/>版本、引用、步骤与验收条件是否一致"]
    P --> V
    V -. "后续另需能力验证、最新预览与授权" .-> E["未来受控执行"]
    E --> R["未来结果证据<br/>配置回读与业务验收"]
```

## 本地验证入口

根目录的开发依赖安装完成后，可验证合成样例。

```sh
npm run validate:blueprint -- tests/fixtures/blueprint-plan/blueprint.synthetic.json
npm run validate:plan -- tests/fixtures/blueprint-plan/plan.synthetic.json --blueprint tests/fixtures/blueprint-plan/blueprint.synthetic.json
npm run validate:plan -- tests/fixtures/blueprint-plan/plan.synthetic.json --blueprint tests/fixtures/blueprint-plan/blueprint.synthetic.json --as-of 2026-11-11T01:00:00Z --max-age-seconds 1800
npm test
```

工具只读取命令中明确提供的本地文件和仓库内置 Schema。它不修改输入，不读取环境
配置或凭据，也不打开文件中的证据引用。文件路径相对于调用时的工作目录；内置
Schema 的定位不依赖工作目录。

蓝图通过时输出 `Valid blueprint; execution readiness not assessed.`，退出码为 `0`。
计划先输出 `Draft valid; declared App capacity <status> (<reason>); execution readiness not assessed.`，
随后显示推导的数量，有复核参数时还显示复核上下文。上面的第二条计划命令输出如下。

```text
Draft valid; declared App capacity sufficient (within-declared-app-count-quota); execution readiness not assessed.
Capacity counts: App additions=1; Space additions=0; projected Apps=21; App headroom=79.
Review: as-of=2026-11-11T01:00:00Z; max-age-seconds=1800.
```

容量未知时，预计总量和余量显示为 `unknown`。
计划的退出码含义如下。

| 退出码 | 含义 |
| --- | --- |
| `0` | 草案有效，声明的 App 数量容量充足 |
| `1` | JSON、结构或语义不通过 |
| `2` | 参数、文件读取或内置 Schema 初始化失败 |
| `3` | 草案有效，容量未知 |
| `4` | 草案有效，声明的 App 数量容量不足 |

**迁移提示：未提供复核参数的计划命令现在退出 `3`，不再退出 `0`。** 上面的第一条
计划命令返回容量未知，第二条使用显式复核时间与最长证据年龄，合成样例返回容量充足。
`--as-of` 与 `--max-age-seconds` 必须成对提供，无默认值。前者使用有效的 UTC 秒级
日历时间，后者为非负安全整数的规范十进制表示。重复、未知或不完整参数返回 `2`。
`--help` 返回 `0` 并说明全部退出码。任何有效草案都明确表示执行就绪未评估。
错误信息包含固定约束名称、位置或步骤索引，不回显输入值和逻辑标识。

蓝图 v0.2 增加类型、单层子表、所有权、键与引用图，其结构与独立库存业务契约见
[六对象库存业务契约](business-operation-contract.md)。以下 v0.1 结构继续受支持。

## 蓝图 v0.1

结构由 [blueprint.schema.json](../plugins/kintone-env-steward/skills/kintone-env-steward/references/blueprint.schema.json)
定义，完整样例见 [合成蓝图](../tests/fixtures/blueprint-plan/blueprint.synthetic.json)。

`schema_version` 固定为 `0.1`。`blueprint_id` 标识蓝图，`description` 说明意图。
`apps` 按逻辑标识组织。每个 App 包含名称、用途、字段、布局和验收条件。

- App、字段和验收条件的逻辑标识符合 `^[a-z][a-z0-9_]{0,63}$`。
- 字段只支持 `text` 和 `number`，属性仅限 `type`、`code`、`label`、`required`。
  `code` 是期望的字段代码，符合 `^[A-Za-z][A-Za-z0-9_]{0,63}$`，与字段逻辑标识分开。
- 每行布局的 `fields` 引用当前 App 内的字段逻辑标识。每个声明字段必须出现且只出现一次。
  同一 App 内的字段代码不能重复。
- `acceptance` 按逻辑标识组织验收条件，包含 `criterion` 文本和固定的
  `manual-synthetic-scenario` 方法。它描述未来要验证的业务结果，不记录已通过的结果。

所有对象禁止额外属性，映射不能为空，说明文字不能仅含空白。蓝图没有环境域名、
物理 App ID、空间 ID、跨 App 引用或任意 API 请求体。

## 变更计划 v0.2

结构由 [change-plan.schema.json](../plugins/kintone-env-steward/skills/kintone-env-steward/references/change-plan.schema.json)
定义，完整样例见 [合成计划](../tests/fixtures/blueprint-plan/plan.synthetic.json)。

`status` 固定为 `draft`。`blueprint` 绑定蓝图 ID 和命令中提供的蓝图文件原始字节的
小写 SHA-256 摘要。仅修改空白也会使原摘要失效。工具不规范化、重写或自动更新文件。

`target.environment_origin` 必须是规范的 HTTPS origin。验证器要求 URL 的 `origin`
与原值完全一致，因此拒绝路径、尾部斜杠、账号密码、查询、片段及非规范大小写或端口。
这个检查不证明域名属于 kintone，也不证明用户有访问权限。
`creation_location` 只接受以下形式，适用于计划中的所有新建步骤。

```json
{
  "kind": "existing-ordinary-space",
  "space_id": "11",
  "thread_id": "22"
}
```

Space 和线程 ID 必须是无前导零的正十进制字符串，数值不超过 `9007199254740991`。
不支持环境根位置、访客 Space、自动新建 Space、移动 App 或单步骤位置覆盖。
`existing_apps_policy` 固定为 `preserve-all`。

`system` 包含长期系统逻辑标识 `system_id`、固定的 `space_policy: dedicated-intent`，
以及 `apps` 清单。每个成员只有 `blueprint_app` 和 `created_by`。清单必须与所有蓝图
App、所有 `create_app` 步骤一一对应，且每个生产步骤必须创建该成员指定的 App。
不接受重复、缺失或外来成员，不复制配置，也不保存伪造的物理返回 ID。

`dedicated-intent` 声明一个系统对应一个 Space 的组织意图。离线校验不证明 Space 存在、
属于普通空间、专属或为空，也不证明线程归属、成员访问或创建权限。

`baseline` 有两种闭合形式。

- `{ "status": "absent" }` 表示没有基线证据，不表示确认环境为空。
- `status: referenced` 同时要求 `source_ref`、`sha256`、`provenance`、
  `environment_origin`、`captured_at` 和 `coverage: partial`。时间使用有效的
  `YYYY-MM-DDTHH:mm:ssZ` UTC 日历格式。域名和 provenance 必须与计划相同。

计划的 `provenance` 可以声明为 `synthetic` 或 `real`。这些声明和基线摘要均未认证。
`source_ref` 只是非空文本，既不自动打开本地路径，也不访问 URL。
本仓库的样例全部为合成数据，基线摘要为占位声明，不代表真实基线文件。

`dependencies` 声明 `unknown` 或 `known` 及待核实的要求。未知依赖可以出现在草案中。
`preconditions` 声明前置条件，`impact` 限定 `new-apps-only` 并说明风险。
`recovery` 固定为 `stop-and-preserve`、非空恢复边界和 `automatic_rollback: false`。
它要求未来失败时停止并保留资源，不能授权删除或声称已经验证恢复能力。

## 声明的环境 App 数量容量

`capacity` 只能是 `{ "status": "absent" }`，或以下闭合证据包。

```json
{
  "status": "provided",
  "environment_origin": "https://synthetic.example.invalid",
  "provenance": "synthetic",
  "captured_at": "2026-11-11T00:30:00Z",
  "scope": "environment",
  "coverage": "complete",
  "quota": { "source_ref": "synthetic://capacity/app-limit", "app_limit": 100 },
  "usage": { "source_ref": "synthetic://capacity/app-count", "app_count": 20 }
}
```

证据域名必须与目标 origin 完全一致，`provenance` 必须与计划相同。`scope` 固定为
`environment`，`coverage` 接受 `complete` 或 `partial`。`captured_at` 使用与基线相同的
有效 UTC 秒级日历格式，配额和使用量必须描述该同一观测时刻。
`app_limit` 和 `app_count` 为 `0` 到 `9007199254740991` 的整数，使用量加新建量必须
仍为安全整数。两处 `source_ref` 均为非空惰性文本，工具不打开或认证来源。

使用量必须覆盖整个环境实际占用许可配额的 App，包括实际许可计数中的各生命周期状态。
当前身份可见的 App 列表不能证明环境完整使用量。`scope`、`coverage`、时间、来源和
`real` 都是未认证的输入声明，相同来源引用也不证明真实性。不预置官方标准配额。
无法形成同一时刻的完整观测时，使用 `partial` 或 `absent`。

`validateChangePlan(plan, blueprint, bytes)` 继续返回错误数组。
`assessPlanCapacity(plan, blueprint, bytes, review = null)` 先校验全部契约，返回
`{ errors, capacity }`。输入或直接传入的复核参数无效时，`capacity` 为 `null`。
复核参数只接受 `{ as_of, max_age_seconds }`，分别为有效 UTC 秒级时间和非负安全整数。

评估结果包含 `status`、`required_app_additions`、`required_space_additions`、
`projected_app_count`、`remaining_app_headroom`、`reason`、复核参数及
`execution_readiness: not-assessed`。新增 App 数量只从有效的创建步骤推导，新增 Space
数量始终为 `0`。不接受外部给定的新增量、删除抵扣、余量或权限通过声明。

| 条件 | status | reason |
| --- | --- | --- |
| 无证据 | `unknown` | `capacity-evidence-absent` |
| 部分覆盖 | `unknown` | `capacity-coverage-partial` |
| 无复核参数 | `unknown` | `capacity-review-missing` |
| 观测晚于复核时刻 | `unknown` | `capacity-observation-future` |
| 证据年龄超过最长年龄 | `unknown` | `capacity-observation-expired` |
| 完整且时间有效，使用量加新增量不超过上限 | `sufficient` | `within-declared-app-count-quota` |
| 完整且时间有效，使用量加新增量超过上限 | `insufficient` | `exceeds-declared-app-count-quota` |

表中条件从上至下匹配。年龄等于最长年龄时有效，零年龄也有效。容量未知时，预计总量和
余量为 `null`。恰好达到配额时余量为 `0`，不足时余量为负数，已经超限也判为不足。
评估没有隐藏时钟，相同输入产生相同结果。复核可以针对历史时刻，不证明执行时的新鲜度。
容量充足只涉及声明的 App 数量，不代表存储、API 请求预算、权限、依赖或执行许可通过。

## 从计划 v0.1 手动迁移

验证器拒绝 v0.1 计划并给出固定迁移诊断，不自动升级。将计划版本改为 `0.2`，绑定
实际意图中的既有普通 Space 和线程，补齐系统清单。没有可信计数证据时，明确使用
`capacity: { "status": "absent" }`。不得根据旧的环境根位置猜测 Space 或线程 ID。
旧蓝图 v0.1 无需迁移。蓝图文件未变时保留其原始字节和摘要。

## 步骤与归属

每个蓝图 App 必须恰好有四个步骤。动作词汇固定，资源和操作含义由契约决定。

| action | 对应操作含义 | 配置来源 |
| --- | --- | --- |
| `create_app` | `app.create` | `blueprint_app` 指向蓝图 App |
| `add_fields` | `field.create` | 该 App 的全部蓝图字段 |
| `apply_layout` | `layout.update` | 该 App 的蓝图布局 |
| `deploy_app` | `app.deploy` | 该 App 的未来部署 |

创建后的步骤只接受 `target.created_by`，指向前面的 `create_app` 步骤。
这只是未来创建结果的引用，不包含伪造的返回 ID。任何步骤都不能指定现存 App ID。
字段、布局和验收条件只存在于蓝图，步骤不能重复提供目标配置。

步骤数组有顺序。步骤 ID 唯一，`depends_on` 只能引用前面已声明的步骤。
字段步骤必须依赖自身 App 的创建步骤，布局必须通过依赖祖先包含自身 App 的字段步骤，
部署必须通过依赖祖先包含自身 App 的布局步骤。数组位置正确但依赖链不完整仍然失败。
不同 App 的步骤可以交错，也可以额外依赖其他 App 的步骤，但其他 App 的阶段不能替代
当前 App 的前一阶段。名称相同不能建立归属关系。

## 通过草案校验之后

`future_execution_gates` 必须恰好包含以下唯一值，不能记录完成状态或审批结果。

- `verified-operation-support`
- `fresh-target-and-baseline`
- `resolved-dependencies`
- `permissions-and-creation-scope`
- `fresh-preview`
- `explicit-authorization`
- `verified-recovery`

这些是未来执行的要求。`fresh-target-and-baseline` 还要求执行前的新鲜容量证据，以及
Space 与线程归属、成员访问及权限证据。当前离线结果不满足这些要求。
验证器没有执行就绪判断，也不绑定或评估能力目录。
能力成熟度不能代替当次授权。`known`、`real` 等输入声明不满足任何执行门槛。

`verification.configuration` 固定要求回读并与绑定蓝图比较。
`verification.deployment` 固定要求等待部署完成后回读。
`verification.acceptance` 必须完整、无重复地引用蓝图每个 App 的每条验收条件。
部署请求成功、部署完成、配置回读和业务验收是不同的未来证据。

当前没有写适配器、规划器、执行器或执行证据产物，也不支持存量 App 演进、局部计划、
原生关系字段写入或数据迁移。蓝图 v0.2 的逻辑引用仍只接受离线检查，
现状快照和能力目录契约保持原状。
后续必须补齐支持范围、最新预览、明确授权、恢复验证及结果证据后，才能实现隔离新建闭环。

## 官方依据与后续边界

[官方创建 App API](https://cybozu.dev/ja/kintone/docs/rest-api/apps/add-app/) 支持指定
`space` 和 `thread`，创建后还需另行部署。本单元只表达位置，不实现适配器。
[官方 Space 创建 API](https://cybozu.dev/ja/kintone/docs/rest-api/spaces/add-space-from-template/)
基于模板，自动新建 Space 暂缓。
[标准版配额](https://kintone.cybozu.co.jp/price/) 不是当前租户授权上限的证据，实际容量
按[管理界面的使用量与上限](https://jp.kintone.help/k/ja/trouble_shooting/general/usage_status)
核实。上述官方依据于 2026-11-11 核对。

Space 发现与专属核实、实际配额采集、并发计划容量预留、存量 App 变更、执行器和授权
评估仍待实现。普通 Space 的声明不建立环境隔离，也不保证执行可行。
