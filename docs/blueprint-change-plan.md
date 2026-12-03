# 蓝图与变更计划的离线契约

蓝图描述系统需要哪些 App、字段、布局和业务验收条件。变更计划描述在哪个环境、
按什么步骤新建这些 App。开发工具检查两份文件是否一致，也可从蓝图生成离线表单、列表、图表和提醒配置，或用草稿回读生成单步请求预览。工具不访问 kintone，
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
npm run validate:plan -- tests/fixtures/blueprint-plan/exhibition-plan.synthetic.json --blueprint tests/fixtures/blueprint-plan/exhibition-reports.synthetic.json
npm test
```

工具只读取命令中明确提供的本地文件和仓库内置 Schema。它不修改输入，不读取环境
配置或凭据，也不打开文件中的证据引用。文件路径相对于调用时的工作目录；内置
Schema 的定位不依赖工作目录。

蓝图通过时输出 `Valid blueprint; execution readiness not assessed.`。计划通过时输出
`Valid draft change plan; execution readiness not assessed.`。退出码 `0` 表示契约通过，
`1` 表示 JSON、结构或语义不通过，`2` 表示参数、文件读取或内置 Schema 初始化失败。
错误信息包含固定约束名称、位置或步骤索引，不回显输入值和逻辑标识。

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

## 蓝图 v0.2 的原生表单

v0.2 可以表示普通行、原生明细表和字段组。使用 [v0.2 Schema](../plugins/kintone-env-steward/skills/kintone-env-steward/references/blueprint-0.2.schema.json)，旧版文件仍使用原 v0.1 Schema。可参考 [展品包装检查示例](../tests/fixtures/blueprint-plan/packing-inspection.synthetic.json)。

- 布局用有序的 `row`、`table` 和 `group` 三种段。普通行和表格列使用字段逻辑标识。组内可以排普通行。每个字段及容器只能放置一次，字段代码全 App 唯一。
- 文本、数值和多行文本可设必填，单行文本可设唯一。下拉选项按声明顺序生成。字段组可指定是否默认展开。字段可声明宽度，多行文本还可声明内容高度。
- 用 `user_select` 声明原生选择用户字段，例如「负责人」。编译和回读核对字段代码、名称、必填和布局，也可作为原生列表的一列。在目标 App 上单独核对可选用户、默认值和依赖该字段的提醒规则。[选择用户字段的 REST 设置](https://kintone.dev/en/docs/kintone/rest-api/apps/form/add-form-fields/)
- 数值字段可声明 `min_value` 或 `max_value`。两项使用有符号 64 位整数的十进制字符串，如 `"100"`，编译时原样对应到 `minValue`、`maxValue`。小数下限会在本地验证时被拒绝。带计量单位的工单先确认现场能否使用较小单位输入，再分别验收输入下限和换算显示。[原生数值字段设置](https://cybozu.dev/ja/kintone/docs/rest-api/apps/form/get-form/#number) · [工单 #24](https://2water.cybozu.com/k/617/show#record=24) · [工单 #31](https://2water.cybozu.com/k/617/show#record=31)
- 单位换算可用 `calculated` 字段，例如 `"calculation": { "input": "length_cm", "divisor": 100, "display_scale": 2 }`。`input` 引用同一 App 的数值字段逻辑标识。两字段各自在表格外，或同属一张明细表。编译器按输入字段的实际代码生成除法表达式，结果用原生数值格式显示。显示位数独立于存储值和 App 的计算精度。#31 已实测 25、26 厘米在列表和详情上显示为 0.25、0.26 米。[原生计算与显示位数](https://cn.kintone.help/k/ja/app/form/autocalc/function/rounding) · [工单 #31](https://2water.cybozu.com/k/617/show#record=31)
- 跨日时长可用两个必填的 `datetime`，以及 `"calculation": { "kind": "elapsed_minutes", "start": "start_time", "end": "end_time" }`。编译生成 `(结束字段代码-开始字段代码)/60`，显示整分钟。两项时间和计算字段必须同在表格外或同在一张明细表。日期时间可以用 `default_now` 设置新记录默认值。录入时使用完整日期和时间，另行明确报表采用的业务时区。[日期时间计算](https://jp.kintone.help/k/en/app/form/autocalc/function/date_time) · [日期时间的 REST 格式](https://kintone.dev/en/docs/kintone/rest-api/overview/kintone-rest-api-overview/#date-formats)
- 统一业务日时，在单行文本字段声明 `"business_date": { "datetime": "visit", "time_zone": "Asia/Shanghai" }`。引用必填的日期时间字段，且两字段在同一张明细表内或都在表格外。编译为原生 `DATE_FORMAT`，输出 `YYYY-MM-dd`。日期时间原值供查阅和更正，业务日由固定时区计算。使用其他时区时，按目标租户支持的时区 ID 和边界样本验收。[DATE_FORMAT 参数](https://jp.kintone.help/k/zh/app/form/autocalc/function/date_format) · [时区 ID 列表](https://jp.kintone.help/general/ja/admin/list_systemadmin/list_localization/timezone)
- 使用下列命令为指定的逻辑 App 生成原生字段 `properties` 与 `layout`。两种蓝图版本都支持。结果只包含配置，执行方需另外确认环境、App ID 和当前预览修订后再提交。发布后回读正式字段与布局，并从实际用户入口验证行为。[新增表单字段](https://kintone.dev/en/docs/kintone/rest-api/apps/form/add-form-fields/) · [更新表单布局](https://kintone.dev/en/docs/kintone/rest-api/apps/form/update-form-layout/)

```sh
node tools/compile-blueprint-form.mjs tests/fixtures/blueprint-plan/packing-inspection.synthetic.json packing
```

#45 在新的私有 Space 10 / App 10 使用同一份蓝图的编译输出来发布表单。保存蓝图摘要、编译结果，以及绑定 App 和修订的字段及布局请求。发布后从正式 API 回读，对照 #44 核实必填、唯一、列顺序、字段宽度和分组默认收起的状态。普通账号从 390×844 的原生移动网页重跑必填提示、两行录入和从电脑补备注。电脑补写后核对原记录 ID、两条明细 ID、行序和值。这次实测覆盖字段与表单布局的重建，列表、权限和 Space 说明按各自的交付步骤配置。[工单 #44](https://2water.cybozu.com/k/617/show#record=44) · [工单 #45](https://2water.cybozu.com/k/617/show#record=45)

## 蓝图 v0.2 的原生列表

可在 App 中选择声明 `views`，列表按数组顺序排列。每个列表声明名称、有序的列，以及至少一项排序规则。列和排序字段引用蓝图内的字段逻辑标识。排序支持单行文本、数值、日期和日期时间。可选筛选可引用一个下拉字段及选项，也可对表格外的数值或计算字段使用整数比较。数值筛选写作 `{"field":"minutes","operator":">=","value":"0"}`，运算符使用原生列表支持的 `=`、`!=`、`>=` 或 `<=`。[Kintone 列表筛选支持的运算符](https://kintone.dev/en/docs/kintone/overview/query-string/#available-operators-and-functions-for-each-field)

包含列表的蓝图会在编译结果中额外生成 `views`。列表筛选决定用户打开该视图时看到的记录。角色能访问哪些记录由独立的权限配置决定。[原生列表设置](https://cn.kintone.help/k/en/app/view/whatsview)

```sh
node tools/compile-blueprint-form.mjs tests/fixtures/blueprint-plan/handover-views.synthetic.json handover
node tools/compile-blueprint-form.mjs tests/fixtures/blueprint-plan/duty-duration.synthetic.json duty
node tools/compile-blueprint-form.mjs tests/fixtures/blueprint-plan/business-date.synthetic.json patrol
```

#26 验证时长按保存的起止时刻计算。跨日、同日和零时长在「有效时段」，结束早于开始的记录在「待更正」。更正记录 #6 后，原 ID 保留、时长由 -20 变为 30 分钟，视图随之更新。回读时按字段代码对应核对两个日期时间字段、计算式、两份列表的列和筛选。蓝图示例按开始时间倒序，旧 App 按记录编号倒序。[工单 #26](https://2water.cybozu.com/k/617/show#record=26)

#33 的固定业务日可用 `{"field":"day","business_date":"2027-01-01"}` 声明列表筛选。原 App 通过原生临时筛选和只读查询验证上海午夜与跨年，已发布的计算字段和布局与蓝图按字段映射对照一致。示例的两份固定日期列表已本地编译和查询对照，发布到新 App 后仍需从实际用户入口验收。[工单 #33](https://2water.cybozu.com/k/617/show#record=33)

以 #46 的已发布 App 11 为参照，离线编译结果与回读的三个列表逐项一致，涵盖列表顺序、列顺序、筛选和排序。此次对照为只读。更新已有 App 时，发送给 API 的 `views` 是替换集合，遗漏的列表可能被删除。[工单 #46](https://2water.cybozu.com/k/617/show#record=46) · [更新列表 API](https://kintone.dev/en/docs/kintone/rest-api/apps/view/update-views/)

#48 沿用 #46 的七条样本和两个普通角色，在新私有 Space 13 / App 16 把编译的字段、布局和三份列表直接绑定最新预览修订，通过官方 API 写入配置。首次在应用管理页启用。随后在同一 App 原样写入三份列表，通过官方部署 API 发布到修订 9，回读三份列表的 ID、配置、权限和记录修订一致。独立复验中，两个角色各自的入口、切换后的列与行序、共用和本岗记录以及对方的直达拒绝均与 #46 一致。[工单 #48](https://2water.cybozu.com/k/617/show#record=48) · [发布应用设置 API](https://kintone.dev/en/docs/kintone/rest-api/apps/settings/deploy-app-settings/)

## 蓝图 v0.2 的原生图表

可按显示顺序声明 App 的 `reports`，统计记录数或对一个数值字段求和。柱状图按一个下拉字段分组，可按下拉选项筛选，再按分组值或汇总值排序。表格报表声明 `"chart": "table"`，把有序的 `{ "field": "day", "direction": "asc" }` 项放入 `group_by`，可按一到三级下拉字段或派生业务日字段分组。各级方向同时确定报表排序。定期报表处于关闭状态。应用和记录权限由各环境另行配置。

```sh
node tools/compile-blueprint-form.mjs tests/fixtures/blueprint-plan/exhibition-reports.synthetic.json materials
node tools/compile-blueprint-form.mjs tests/fixtures/blueprint-plan/exhibition-reports.synthetic.json inspection
node tools/compile-blueprint-form.mjs tests/fixtures/blueprint-plan/patrol-table-report.synthetic.json patrol
```

#40 的「有效物料按展区」按数量求和，独立复验中管理员的 A、B 区为 102、11，普通查看者为 5、11。#41 的「展区待跟进数量」按条数统计，移动网页保存最终让 B 区从 1 增到 2，A 区保持 2。离线产物与两份已发布图表的官方回读逐项一致，并核对了 #41 的两个业务列表。[工单 #40](https://2water.cybozu.com/k/617/show#record=40) · [工单 #41](https://2water.cybozu.com/k/617/show#record=41)

#49 在独立私有 Space 14 / App 17 复用 #40 的五条虚构记录。编译输出用于官方字段、布局和图表请求，首次部署通过官方 API 到修订 9。空白 App 的创建请求返回 HTTP 400，查无资源后在 Space 内通过原生界面创建。正式图表与编译结果一致，布局回读为未声明宽度的字段补了默认值。管理员和普通查看者从同一入口分别复验汇总、点击柱条下钻，以及「作废但可读」与「有效但无权限」两种排除。计数图表的编译仍以离线生成的配置和 #41 的正式回读对照为证据。[工单 #49](https://2water.cybozu.com/k/617/show#record=49)

#35 的原生表按上海业务日、展区依次分组。编译出的两级分组、排序和计数与正式报表一致，管理员浏览器看到的四组条数与五条样本独立复算一致。存在自定义默认列表时，送验还应从报表的「显示记录列表」实点核对记录 ID，确保明细沿用分组条件。#35 当前默认列表会覆盖该筛选，显式指定原生「全部」并保留筛选条件后，A 区的明细恢复为预期两条。[工单 #35](https://2water.cybozu.com/k/617/show#record=35) · [更新图表设置 API](https://kintone.dev/en/docs/kintone/rest-api/apps/report/update-graph-settings/)

更新已有 App 时，图表 API 会按请求的完整图表集合替换，遗漏的图表会被删除。[更新图表设置 API](https://kintone.dev/en/docs/kintone/rest-api/apps/report/update-graph-settings/)

编译结果是可供变更计划引用的原生配置。变更计划 v0.2 可以纳入列表和图表设置。实际提交时仍需从现场回读绑定具体 Space、已创建 App 和当前预览修订。#48 的列表配置通过工单流程单独完成了这一绑定、提交和发布回读。

## 离线核对发布回读

制作和复验可用同一条命令核对编译产物与正式 API 的回读。回读文件按端点保存完整响应，表单使用 `app/form/fields` 和 `app/form/layout`。蓝图声明列表、图表或提醒时，分别带上 `app/views`、`app/reports` 或 `app/notifications/reminder`。参与核对的回读必须来自同一个已核实的 App，且使用同一正式修订。

```sh
node tools/compare-blueprint-readback.mjs compiled.json published-readback.json
```

命令核对蓝图声明的字段属性、选项、完整布局及已声明的列表和图表集合。读取到 Kintone 系统字段和实际生成的列表或图表 ID 时，应用配置仍按蓝图内容对照。如果蓝图没有声明列宽，回读里的宽度会记在 `unspecified_widths`，明确声明的尺寸仍逐项核对。遗漏或附加的业务字段、列表、图表以及实质差异会在 `differences` 中报告。退出码 0 为吻合，1 为回读缺项或不吻合，2 为输入或调用错误。

已用 #45、#48、#49 留存的正式回读分别核对表单、列表和图表。App 归属、部署状态、权限和业务操作由独立证据确认。需要核对现存列表或图表 ID 是否保持一致时，另存发布前后的 ID 回读。[工单 #45](https://2water.cybozu.com/k/617/show#record=45) · [工单 #48](https://2water.cybozu.com/k/617/show#record=48) · [工单 #49](https://2water.cybozu.com/k/617/show#record=49)

## 变更计划

结构由 [change-plan.schema.json](../plugins/kintone-env-steward/skills/kintone-env-steward/references/change-plan.schema.json)
同时定义 v0.1 和 v0.2。v0.1 可参考[联系人合成计划](../tests/fixtures/blueprint-plan/plan.synthetic.json)。v0.2 可参考[巡场与报表合成计划](../tests/fixtures/blueprint-plan/exhibition-plan.synthetic.json)，其中巡场 App 把移动表单、列表和计数图表连在同一条发布依赖链中。

`status` 固定为 `draft`。`blueprint` 绑定蓝图 ID 和命令中提供的蓝图文件原始字节的
小写 SHA-256 摘要。仅修改空白也会使原摘要失效。工具不规范化、重写或自动更新文件。

`target.environment_origin` 必须是规范的 HTTPS origin。验证器要求 URL 的 `origin`
与原值完全一致，因此拒绝路径、尾部斜杠、账号密码、查询、片段及非规范大小写或端口。
这个检查不证明域名属于 kintone，也不证明用户有访问权限。
v0.1 的 `creation_location` 为 `{ "kind": "environment" }`。v0.2 使用 `{ "kind": "space", "space_id": "12" }` 绑定一个普通 Space，空间 ID 用不含前导零的正整数字符串表示。执行前通过现场回读确认 Space 归属、私有状态和权限。`existing_apps_policy` 固定为 `preserve-all`。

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

## 步骤与归属

每个蓝图 App 各有一个创建、添字段、排布局和发布步骤。v0.2 按蓝图是否声明列表、图表或提醒，分别增加相应步骤。

| action | 对应操作含义 | 配置来源 |
| --- | --- | --- |
| `create_app` | `app.create` | `blueprint_app` 指向蓝图 App |
| `add_fields` | `field.create` | 该 App 的全部蓝图字段 |
| `apply_layout` | `layout.update` | 该 App 的蓝图布局 |
| `apply_views` | 设置原生列表（v0.2） | 该 App 的完整蓝图列表集合 |
| `apply_reports` | 设置原生图表（v0.2） | 该 App 的完整蓝图图表集合 |
| `apply_reminders` | 设置原生到期提醒（v0.2） | 该 App 的蓝图提醒规则与时区 |
| `deploy_app` | `app.deploy` | 该 App 的未来部署 |

创建后的步骤只接受 `target.created_by`，指向前面的 `create_app` 步骤。
这只是未来创建结果的引用，不包含伪造的返回 ID。任何步骤都不能指定现存 App ID。
字段、布局、列表、图表、提醒和验收条件通过蓝图提供。步骤通过创建引用找到各自的 App。

步骤数组有顺序。步骤 ID 唯一，`depends_on` 只能引用前面已声明的步骤。
字段步骤必须依赖自身 App 的创建步骤，布局必须通过依赖祖先包含自身 App 的字段步骤。v0.2 的列表、图表和提醒配置分别依赖同一 App 的布局，允许以任意顺序安排。发布必须依赖该 App 的全部已声明配置。仅配置表单时，发布直接依赖布局。校验同时核对数组顺序和依赖链。
不同 App 的步骤可以交错，也可以额外依赖其他 App 的步骤，但其他 App 的阶段不能替代
当前 App 的前一阶段。名称相同不能建立归属关系。

## 从草稿回读生成配置请求预览

`prepare-blueprint-settings.mjs` 读取 v0.2 计划、蓝图和一个[草稿回读文件](../plugins/kintone-env-steward/skills/kintone-env-steward/references/blueprint-draft-readback.schema.json)，为一个 `apply_views`、`apply_reports` 或 `apply_reminders` 步骤生成请求预览。

```sh
node tools/prepare-blueprint-settings.mjs plan.json blueprint.json lists_inspection draft-readback.json
```

回读包括原计划字节的 SHA-256、采集时间、目标环境、普通私有 Space、实际 App 与创建步骤的对应关系，以及同一 App 的预览字段、布局和本步骤将更新的设置。草稿必须来自 `/k/v1/preview/` 下对应的端点。采集者保存真实来源和 App 归属证据。工具核对提供的文件相互一致。

表单配置一致后，工具把完整的编译集合和实际草稿修订放入请求。若请求会遗漏某项已存在的列表或图表，或将同名非列表视图改成列表，工具拒绝生成预览。实际 API 对未列出的名称会执行删除，因此确认集合完整是本步骤的一部分。[更新列表 API](https://kintone.dev/en/docs/kintone/rest-api/apps/view/update-views/) · [更新图表 API](https://kintone.dev/en/docs/kintone/rest-api/apps/report/update-graph-settings/)

到期提醒在 `reminders` 内声明 `time_zone` 和 `rules`。每条用表外的日期或日期时间字段计算 `days_later`，在 `time` 的 10 分钟刻度触发，按下拉选项筛选并向 `recipient_field` 引用的选择用户字段发通知。提醒预览用于初始化新建 App。草稿已有提醒时，工具只接受规则和时区与蓝图一致的配置。正式发布回读与普通角色实际收到通知分别取证。[更新提醒设置 API](https://kintone.dev/en/docs/kintone/rest-api/apps/settings/update-reminder-notification-settings/) · [通知发送时间与对象](https://cn.kintone.help/k/en/notifications/usage/notification_type)

输出附计划、蓝图、回读的 SHA-256，以及环境、Space、App、步骤和预览请求。退出码 0 表示已生成预览，1 表示输入或配置不吻合，2 表示调用或读取错误。执行方仍须核对其他计划依赖、确认授权，提交前再查当前预览修订。完成一次配置更新后，下一次预览使用更新后的草稿回读。

#50 在专用私有 Space 15 的 App 18 验证了两个步骤的接续。列表请求使用修订 4 并返回 5，图表请求使用新回读的修订 5 并返回 6。混用这两次回读的本地预览被拒。角色及应用设置完成后，一次发布到修订 8，独立回读的字段、布局、列表和图表与蓝图逐项吻合。原生页面复验沿用了 #41 的手机录入和分区计数场景。[工单 #50](https://2water.cybozu.com/k/617/show#record=50) · [手机端交付预设](2water-queue.md#手机端交付预设)

## 通过草案校验之后

`future_execution_gates` 必须恰好包含以下唯一值，不能记录完成状态或审批结果。

- `verified-operation-support`
- `fresh-target-and-baseline`
- `resolved-dependencies`
- `permissions-and-creation-scope`
- `fresh-preview`
- `explicit-authorization`
- `verified-recovery`

这些是未来执行的要求。验证器没有执行就绪判断，也不绑定或评估能力目录。
能力成熟度不能代替当次授权。`known`、`real` 等输入声明不满足任何执行门槛。

`verification.configuration` 固定要求回读并与绑定蓝图比较。
`verification.deployment` 固定要求等待部署完成后回读。
`verification.acceptance` 必须完整、无重复地引用蓝图每个 App 的每条验收条件。
部署请求成功、部署完成、配置回读和业务验收是不同的未来证据。

当前没有写适配器、规划器、执行器或执行证据产物，也不支持存量 App 演进、局部计划、
关系字段或数据迁移。现状快照和能力目录契约保持原状。
后续必须补齐支持范围、最新预览、明确授权、恢复验证及结果证据后，才能实现隔离新建闭环。
