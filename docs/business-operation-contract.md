# 六对象库存的离线业务契约

本单元把[已批准的六对象设计](inventory-sample-design.md)表达为蓝图 v0.2 和独立业务契约 v0.1。
验证器检查配置图与有限 profile 的一致性。库存操作、精确数量计算、权限控制、原子提交、
重试和恢复的运行行为均为 `NOT IMPLEMENTED`，执行就绪状态为 `not-assessed`。
契约通过不建立写入能力或写入授权。

## 文件与命令

完整合成文件位于 `tests/fixtures/inventory/`，不包含真实域名、App ID、凭据或业务记录。
六 App 共有 107 个叶字段，分别为商品 6、PO 20、入库 25、出库 23、批次余额 11、流水 22。
计划包含每 App 四个阶段，共 24 步，覆盖全部 App 清单和 12 条配置及业务验收定义。
容量默认缺失，计划验证返回 `3`，表示容量未知。

```sh
npm run validate:blueprint -- tests/fixtures/inventory/blueprint.synthetic.json
npm run validate:operations -- tests/fixtures/inventory/operations.synthetic.json --blueprint tests/fixtures/inventory/blueprint.synthetic.json
npm run validate:plan -- tests/fixtures/inventory/plan.synthetic.json --blueprint tests/fixtures/inventory/blueprint.synthetic.json
node --test tests/inventory-contract.test.mjs
node tools/generate-inventory-fixtures.mjs
```

`validate:operations` 只读取两个明确指定的本地文件及随仓库分发的 Schema/profile，
不跟随引用或访问网络。JSON 必须为 UTF-8，无重复键、注释或不精确整数。
成功输出 `Business contract valid; execution readiness not assessed.`。
退出码 `0` 表示契约有效，`1` 表示 JSON、结构或语义无效，`2` 表示用法、读取或初始化失败。
错误只包含固定约束名称和经过清理的位置，不回显输入值。

## 蓝图 v0.2

[blueprint-v0.2.schema.json](../plugins/kintone-env-steward/skills/kintone-env-steward/references/blueprint-v0.2.schema.json)
定义闭合结构。原 [blueprint.schema.json](../plugins/kintone-env-steward/skills/kintone-env-steward/references/blueprint.schema.json)
保持 v0.1；`validateBlueprint(blueprint)` 按精确版本分派，未知版本失败，不自动迁移。
两版均可绑定现有计划 v0.2，计划结构和公共验证 API 不变。

叶类型为 `text`、`multiline_text`、`number`、`enum`、`date`、`datetime`、`user`。
每个叶字段声明 `code`、`label`、`required` 和 `ownership`。
`ownership` 为 `fixed`、`draft`、`master`、`system` 或 `derived`。
这些是配置与实施要求，尚没有适配器把它们落实为 kintone 权限。
`enum.options` 包含逻辑 `value` 与显示 `label`。
`label` 仅为逻辑展示元数据，不能承诺平台原生选项具有独立存储值与显示标签。
合成样例的选项值与标签相同；后续适配器须明确并验证原生映射。

`required` 只表示无条件配置必填。草稿中的日期、数量和系统快照可以为配置可选，
提交或发布时的业务必填在固定操作描述符中声明。
稳定单据身份、行身份和无条件流水事实仍为配置必填。
入库类流水才需要的 PO 字段在配置中可选，不能迫使出库类流水伪造 PO 关联。

文本格式可声明 `uuid`、`sha256`、`lot_code`、`json_tuple`。文本可声明 `max_length`。
库存 Profile 对指定业务编号及操作键固定该上限为 64，不允许删除、放宽或给其他字段任意添加上限。
数字必须声明 `scale` 为 `0` 或 `3`，以及规范十进制字符串 `minimum` 和 `maximum`。
规范形式不带指数、前导零、尾随小数零或负零。
验证器使用缩放后的整数比较边界，不通过浮点数转换，也不舍入超精度值。
库存量上限为 `999999999.999`，输入及累计量非负，流水增量允许负数。
业务输入严格大于零和累计运算是后续执行器要求，不由静态字段边界证明。

`table` 只允许一层，声明 `min_rows`、`max_rows`、`row_identity`、叶字段映射及独立布局。
行身份必须指向固定、必填的 UUID 文本，在父记录内唯一。
流水 `movements` 直接采用来源 `source_line_id`，不另生成新的移动 UUID。
所有根字段、表及子字段的物理 `code` 在同一 App 内唯一。
根布局与子表布局分别完整放置自己的直接成员一次。

每个 App 另声明 `keys` 与 `references`。键声明唯一性检查要求，不证明真实数据唯一。
记录键只含根叶字段；`platform_unique` 只支持单个文本或数字，其他键使用 `operation`。
行键是某个已声明记录键的完整有序父元组加该表的行身份，使用 `operation`。
引用目标只能是已声明键。来源路径使用 `{field}` 或 `{table,field}`，
范围使用 `{record:true}` 或 `{table}`，可引用当前记录根字段与当前表行叶字段。
验证器检查范围、元组顺序与数量、类型、文本格式和目标键。
同类型 UUID 的语义顺序由库存 profile 进一步检查。

```json
{
  "scope": {"table": "lines"},
  "from": [{"field": "po_id"}, {"table": "lines", "field": "po_line_id"}],
  "to": {"app": "purchase_orders", "key": "line"}
}
```

目标 PO 行键为 `(po_id, po_lines.line_id)`，不能只通过商品或全局行身份关联。
流水可以从同一 `movements` 行提供两个来源分量，无需强制把 PO 身份放在流水表头。
多态引用只允许同范围枚举字段的等值分派，分支必须完整覆盖枚举值。
流水同时声明来源表头与来源行的 receipt、issue 分支。
它们表达可执行的相等性检查要求，不能当作 kintone 原生外键或原生 Lookup 配置。

## 业务契约 v0.1

[business-operation.schema.json](../plugins/kintone-env-steward/skills/kintone-env-steward/references/business-operation.schema.json)
只接受 `inventory-six-app/0.1`，没有用户表达式、API 请求体、脚本或自定义操作。
根属性为 `schema_version`、`contract_id`、`profile`、`blueprint`、`apps`、`slots`、
`keys`、`references`、`limits`，所有结构禁止额外属性。
`blueprint` 绑定逻辑 ID 与完整原始文件字节的 SHA-256，空白变化也使绑定失效。

[tools/inventory-profile.mjs](../tools/inventory-profile.mjs) 是角色与固定语义的唯一维护清单。
Schema 中的角色映射和完整样例由该清单生成，测试阻止生成结果漂移。
`apps` 必须一一对应蓝图恰好六个 App。
`slots` 覆盖每个设计字段，值为 `{app,field}` 或 `{app,table,field}`。
`keys` 的值为 `{app,key}`，`references` 的值为 `{app,reference}`。
同类角色不能绑定同一个目标，不允许遗漏字段、表、键或引用。
所有 App、字段、表、键、引用逻辑 ID 和物理字段代码可以一致重命名。
验证器不依赖名称或显示标签来判断业务意义。

每个角色固定字段类型、范围、所有权、配置必填性、格式、枚举成员和数量界限。
表角色固定 1 至 20 行；操作固定最多 10 个不同批次。
`limits` 固定仓库 `main`、三位小数、数量界限及业务时区 `Asia/Shanghai`。
修改这些规则需要新的受支持 profile 版本。
键与引用角色进一步固定完整端点，拒绝同类型却指向出库行、另一种键或错误来源的关联。

## 精确业务摘要 payload v0.1

[inventory-payload.schema.json](../plugins/kintone-env-steward/skills/kintone-env-steward/references/inventory-payload.schema.json)
定义四种闭合载荷，`source_type` 只能是 `receipt` 或 `issue`，`action` 只能是 `post` 或 `reverse`。
[canonicalizeInventoryPayload(payload)](../tools/inventory-payload.mjs) 返回固定错误数组、规范字符串和 SHA-256。
无效载荷的规范字符串和摘要均为 `null`。
此模块已实现离线规范化与输入检查，不核对真实记录、操作者权限、原始流水或库存数量。

规范字节为没有 BOM、空白或末尾换行的 UTF-8 JSON。根属性按以下顺序输出：

```text
schema_version, source_type, source_id, source_no, action, business_date,
confirmed_at, actor, reason, original_posting_key, source
```

`schema_version` 固定 `0.1`。`source_id` 是原单据 UUID，`source_no` 为冻结编号。
`business_date` 为本次动作的实际业务日。post 必须等于来源业务日；reverse 可以使用纠错生效日。
`confirmed_at` 是本次动作第一次确认的 UTC 时间，精确到秒并以 `Z` 结尾，重试保留该值。
`actor` 为第一次确认该动作的真实用户代码。重试不替换为恢复管理员。
post 的 `reason`、`original_posting_key` 必须为 `null`。
reverse 的原因必须含非空白文字，原操作键必须严格等于规范数组 `[source_type,source_id,"post"]`。

`source` 始终来自原入账冻结内容。reverse 复制原 post 的整个 `source`，不从当前商品或当前单据刷新快照。
其属性顺序如下：

```text
receipt: business_date, maker, note, po_id, po_no_snap, lines
issue:   business_date, maker, note, recipient, purpose, lines
```

`source.business_date` 是原实际收发日期，`maker` 为原制单用户代码。
`note` 必须存在，可为 `null` 或精确保留的字符串。
`lines` 包含原始全部来源行，按小写 UUID `line_id` 的 ASCII 字典序排序。
同一载荷行身份不能重复，最多 20 行及 10 个不同批次。
每行按下述属性顺序输出：

```text
line_id, product_id, product_code_snap, product_name_snap, unit_snap,
lot_code, lot_key, qty
```

receipt 行随后增加 `po_line_id`、`supplier_lot_label`。
供应商批号必须存在，可为 `null` 或原始字符串。
所有 UUID 只接受小写十六进制 `8-4-4-4-12` 形式，拒绝大写，不自动改写。
`qty` 只接受规范十进制字符串，严格大于零且不超过 `999999999.999`，最多三位小数。
拒绝数字类型、非有限数、指数、隐式舍入、负数、尾随小数零和超精度输入。
`lot_code` 拒绝不合格式或未修剪的内容。`lot_key` 必须严格等于 `["main",product_id,lot_code]`
无空白 JSON 编码的 UTF-8 字节的 SHA-256 小写十六进制摘要，共 64 字符。旧的原始 JSON 元组不再接受。
未来操作按该键查询余额后，还必须逐项比较仓库、商品和批次组成字段。不一致时停止，不能合并或覆盖。
`source_no`、`po_no_snap`、`product_code_snap` 最多 64 个 Unicode 码点，超长输入整体验证失败。

字符串保留原 Unicode 码点，不做 NFC、大小写或空白归一化，拒绝孤立代理项。
字符串引号、反斜线和控制字符采用 ECMAScript `JSON.stringify` 的转义规则。
其他 Unicode 字符直接按 UTF-8 编码，数组以逗号分隔，键值以冒号分隔。
摘要为这些字节的 SHA-256 小写十六进制。
read revision、余额、读时状态和本次重试时间均不进入载荷；闭合 Schema 拒绝额外注入这些属性。
流水 `source_revision` 仍必须保存真实执行前读取的 revision，但不影响冻结业务摘要。

[四个合成向量](../tests/fixtures/inventory/payload-vectors.synthetic.json)记录完整输入、精确规范字符串及摘要，
覆盖 receipt、issue 的 post 与 reverse，包含 Unicode 快照和乱序行。
`node tools/generate-inventory-fixtures.mjs` 重建这些向量；
`node --test tests/inventory-payload.test.mjs` 检查字节、排序、字段改变、日期、精度与拒绝行为。

## 有限操作和未实现的行为

清单导出 `inventoryOperations`，定义 15 个固定动作。
每个描述符记录来源状态、目标状态、业务角色、制单人分离、来源 revision、阶段必填字段和要求 ID。
这些字段是受控需求描述，不是已经运行的条件表达式或执行器。

| 动作 | 来源状态 | 目标状态 | 角色和分离 |
| --- | --- | --- | --- |
| `po.submit` | draft | pending | purchase_maker |
| `po.return` | pending | draft | purchase_confirmer，与制单人不同 |
| `po.publish` | pending | open | purchase_confirmer，与制单人不同 |
| `po.cancel` | draft、pending | cancelled | purchase_maker |
| `po.close` | open、received | closed | purchase_confirmer，与制单人不同 |
| `receipt.submit`、`issue.submit` | draft | pending | warehouse_maker |
| `receipt.return`、`issue.return` | pending | draft | warehouse_confirmer，与制单人不同 |
| `receipt.cancel`、`issue.cancel` | draft、pending | cancelled | draft 为制单人；pending 为确认人且与制单人不同 |
| `receipt.post`、`issue.post` | pending | posted | warehouse_confirmer，与制单人不同 |
| `receipt.reverse`、`issue.reverse` | posted | reversed | inventory_supervisor，与制单人不同 |

PO 还有数量驱动的 open、received 状态变化，由入库及入库冲销触发；closed 状态保持关闭。
提交核对日期、正数量和全部快照并冻结内容；发布核对商品启用并冻结采购事实。
退回、取消和关闭同样需要来源 revision、真实角色和动作审计。
进行中或结果未知的尝试先核清，不能通过状态动作绕过它。

清单的 `inventoryRequirements` 记录后续执行必须实现的要求。
验证器只证明这些固定角色和配置图一致，不证明下面的算术或现场行为已成立。

- 操作键为规范 JSON 数组 `[source_type,source_id,action]`，动作只允许 post 或 reverse。
  批次键为 `[warehouse_id,product_id,lot_code]`；批次号修剪后为 1 至 40 位大写 ASCII 字母、数字、短横线或下划线，非法输入必须拒绝。
- 使用精确十进制或千分整数；按批次和 `(po_id,po_line_id)` 先聚合，再检查非负库存、PO 净已收量在零和计划量之间，以及中间和累计界限。
  `remaining = ordered - net_received`，`on_hand = received - receipt_reversed - issued + issue_reversed`。
- 一次整单操作使用一个完整 bulk；所有既有记录携带新读 revision，同一记录只更新一次。
  流水、缺失批次、既有余额、适用的 PO 和来源状态属于同一边界，禁止部分重试或无条件覆盖。
- 首次操作冻结业务内容、行身份、原操作者、原因和确认时间。
  摘要按稳定行身份排序，排除重试时间和重读的余额及 revision。
  规范业务载荷语法和合成 hash 向量已由下述独立离线模块实现；真实执行器尚未接入。
- 同键同内容返回既有结果；同键不同内容冲突。响应未知时按原键、原内容核对流水和来源，查不到一次不证明未提交。
  revision 或新批次唯一键冲突后有界地重读全部受影响对象并重新聚合，禁止省略 revision。
- 整单冲销只引用原 post，复制全部原移动身份和快照，逐行反向增量。
  不允许部分冲销、冲销另一条冲销、二次冲销或重新入账。
  入库冲销要求当前可互换批次库存足够，更新 PO 数量但保留 closed；出库冲销不填 PO 字段。
- 普通用户只能修改授权草稿。系统状态、快照、余额和流水由服务端受控边界保护，必须验证直接 API 拒绝。
  流水不能更新或删除；零余额、历史商品编码和历史快照保留。恢复管理员不能替代原确认人或改写流水。
- 成功后回读流水和来源；当前余额可能已受后续操作影响。
  发现同一 bulk 应有的证据缺失则停止系统入账并保留现场。
  对账先暂停写入并核清在途，完整分页重算流水及四种累计量，另行提出带 revision 和恢复方案的修复计划。

## 后续实施门

离线验收完成后，开发试验仍须绑定真实域名、普通 Space/thread、最新容量和六个创建范围，
取得最新预览与明确写入授权。后续组件先验证字段映射、唯一键、revision 冲突和 bulk 任一子请求失败的整体回滚。
未证明这些前提时停止写入阶段，不能改用逐 App 补写。

随后才实现有界执行器、持久操作日志和服务端角色边界，并接入已有规范 payload 与 hash 向量。
真实验证包括 10 单位分次入库与双批次领用、聚合超收超发、同批次并发、新批次竞争、响应丢失、旧请求迟到、
整单回滚、关闭 PO 冲突、冲销、直接 API 拒绝和暂停后的完整对账。
只读环境观察、Schema 通过或本地单元测试都不能替代这些行为证据。


## 原生配置预览

`npm run preview:inventory` 从精确绑定的两个本地输入生成配置预览，详见[原生配置预览](inventory-configuration-preview.md)。
预览明确区分原生必填、唯一、数值界限与业务操作约束。所有权、文本格式、精确小数位、单人选择、
子表行数和稳定行身份、复合键、引用、15 个业务动作仍标为 `NOT IMPLEMENTED`。
