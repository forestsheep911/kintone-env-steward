# 库存平台约束与修正

此记录区分本地契约修正、真实观察与尚未证实的原因。

## INV-PLATFORM-001 单行文本唯一值上限

状态为契约修正和原生配置部署、回读已通过；记录层唯一性及组成校验尚未实测。
2026-11-11 查阅[官方字段输入限制](https://us.kintone.help/k/ja/app/form/othersettings/field_restriction)，
单行文本开启禁止重复后最多保存 64 个字符。
原 `lot_key` 直接保存 `["main",product_id,lot_code]` 的规范 JSON，允许 40 字符批次号时最长 90 字符。
因此原生唯一键不能完整表达已接受的批次数据，不能通过截断、暗中收窄批次号或省略唯一约束解决。

修正将 lot_key 改为上述 JSON 的 UTF-8 字节的 SHA-256 小写十六进制摘要，固定 64 字符。
批次余额保留已有仓库、商品 UUID、批次号三个独立组成字段。
未来入账与冲销操作按摘要查得余额后，必须逐项比较这三个组成字段。
发现不一致时停止，禁止把散列碰撞或数据损坏当作同一批次合并。
该操作要求名为 `verify_lot_key_components`，目前仍是 `NOT IMPLEMENTED`。

商品编码、PO 编号、入出库单编号和操作键明确声明 `max_length: 64`。
操作键仍保存规范 JSON `[source_type,source_id,action]`，现有固定枚举和 UUID 最长组合为 60 字符。
载荷中的 source_no、po_no_snap、product_code_snap 同样拒绝超过 64 个 Unicode 码点的值。
UUID 和散列文本分别从格式推得 36 与 64 的原生长度上限。

修正时 Profile 与载荷 v0.1、蓝图 v0.2 均尚未发布或部署，因此原位修正并重建精确输入摘要和向量。
没有已有库存记录需要迁移。首轮开发验证只完成商品配置；2026-11-12 续建已完成批次余额 App 7，
lot_key 的唯一值和 64 字符原生配置回读一致，尚未通过重复记录写入验证其运行行为。
旧原始批次元组和不匹配的散列在离线载荷验证时拒绝。

以下固定向量由独立 Python 标准库 hashlib 计算，测试中直接保存期望值，避免只验证同一个帮助函数往返。

```text
["main","11111111-1111-1111-1111-111111111111","L1"]
a37aae2d821b23720f5af16399a2f722160c29cc4586999c0e9aaf31416a3c90
["main","11111111-1111-1111-1111-111111111111","AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"]
29f7e9ed6eb4bb6d4d1b4f5b54363a2fff8581d2a423e550ef683317b389927a
```

`tests/inventory-payload.test.mjs` 检查长批次、不同商品与批次、不匹配组成、旧元组、64 与 65 码点边界。
`tests/inventory-contract.test.mjs` 检查编号上限不能删除或放宽，也不能给其他 Profile 字段任意加长度限制。
未来远程试验仍须验证唯一重复拒绝、组成字段不符时停止，以及三位小数存储精度和普通用户写入边界。

## INV-PLATFORM-002 采购单字段添加返回 HTTP 400

状态为真实失败已复核、根因未确认。商品 App 3 配置部署和回读通过；采购单 App 4 创建成功后，
字段添加在 2026-11-11T13:08:56Z 返回 400。执行器停止，后续只读核对确认采购单仍是初始 revision 2，
字段及布局没有变化。当时四个后续 App 未创建。

候选原因是采购单首次引入的三个 NUMBER 字段：ordered_qty、net_received_qty 和 remaining_qty
均发送 `maxValue: "999999999.999"`。[英文添加字段接口](https://kintone.dev/en/docs/kintone/rest-api/apps/form/add-form-fields/)
将原生 minValue / maxValue 类型列为 Integer or String。
随后从[官方数字字段帮助](https://jp.kintone.help/k/ja/app/form/form_parts/number)取得并实际查看其
[设置截图](https://jp.kintone.help/k/kintone/img-ja/number_03.png)，值的限制明确要求以整数指定。
因此小数边界属于已确认的配置映射缺陷；是否是本次 400 的唯一原因仍未证实。
字符串类型本身并不能证明小数边界合法；商品 App 没有 NUMBER 字段，不能作为反证。

执行器丢弃了这次 HTTP 错误正文，只保存状态码，不能把推测写成确定原因。
后续离线修正已补保密过滤后的平台错误代码和请求中已知字段路径；错误消息、值、响应头和原始正文不保存。
新 journal/outcome v0.2 保持读取旧 v0.1 的能力，但无法恢复这次已经丢失的错误明细。

配置产物和原生映射 v0.2 使用 BigInt 对原生最小值向下、最大值向上取整。
例如业务最大值 `999999999.999` 的原生外边界为 `1000000000`，负数最小值向下取至 `-1000000000`。
精确 minimum、maximum 和 scale 仍完整保存在 `operation_required`，标记 `NOT IMPLEMENTED`。
原生范围不再被表述为精确业务范围已经强制执行。原始蓝图和业务操作契约字节保持不变。
全套回归 469 项通过，最终错误路径细化另通过 8 项测试；独立复核及 Python Decimal 边界核对通过。
该阶段仅生成离线预览，未重新写入 App 4，也未创建剩余 App；随后执行了下述受控恢复配置试验。
不得为了让 API 接受而暗中把业务上限截断，也不得仅依赖 displayScale 来限制精度。

保留本次预览、journal、manifest、initial-4.json 和 stopped-readback.json。
恢复需要单独可审查的既有资源绑定。后续已补受限恢复入口，禁止移除范围锁后重新创建。
2026-11-12 的恢复执行已成功添加并发布采购单字段，原 HTTP 400 未再出现；
原错误正文仍然缺失，因此不能追溯确认小数边界是当时失败的唯一原因。

## INV-PLATFORM-003 未发布 App 的归属与状态证据

2026-11-12 核对官方接口文档。
[Get App](https://kintone.dev/en/docs/kintone/rest-api/apps/get-app/) 只返回已发布 App，
可据其 appId、name、spaceId、threadId 核对已发布对象。
[预发布通用设置](https://kintone.dev/en/docs/kintone/rest-api/apps/settings/get-general-settings/)
可读取名称和设置 revision，但不提供 Space 归属。
[部署状态](https://kintone.dev/en/docs/kintone/rest-api/apps/settings/get-app-deploy-status/)
列出 PROCESSING、SUCCESS、FAIL、CANCEL，未定义“从未发布”的返回状态。

因此不能把查询错误或 Space 列表中缺失当作未发布的证明。
本次恢复采用新鲜的应用管理页观察绑定采购单 ID、名称、Space 和“未启用”状态，
同时要求 API 返回的名称、revision、字段和布局与原始创建证据一致。
浏览器观察单独注明来源和时间；发布后再用 API 核对六个 App 的 Space 和 thread。
这套证据不承诺排除观察之后其他操作者的并发修改，遇到版本或配置不一致即停止。

## INV-PLATFORM-004 日期字段的回读默认属性

2026-11-12 的受控恢复已成功添加采购单字段、布局并发布。
随后校验器因 `unclassified-native-field-property:order_date` 停止，`outcome_unknown` 为 false。
本次三个写请求都有持久化成功结果，停止时尚未发起剩余四个 App 的创建。

保存的真实回读中，DATE 和 DATETIME 均含 `unique: false`，原比较器未把它列为允许的默认属性。
[官方字段读取接口](https://kintone.dev/en/docs/kintone/rest-api/apps/form/get-form-fields/)
将 unique 定义为是否禁止重复值。此处 false 不增加约束，true 则不能等同于当前蓝图。
独立离线比较已核对采购单全部 20 个叶字段和布局，未发现其他差异。
修正已仅接受这两类字段的 false，并保留对 true、未知属性和字段值变化的拒绝。
原停止记录保持不变，后续续建必须重新验证两个已发布 App，并跳过已经成功的三个写步骤。

2026-11-12T00:47:38Z 的续建最终验收已通过六个 App 的全部原生配置回读。
商品和采购单保持原 ID 与 revision 4，剩余四个 App 创建并发布成功；
独立检查器再次核对全部 107 个业务叶字段及布局，无差异。业务执行仍未实现。

## INV-PLATFORM-005 自定义文件的键不等于内容身份

2026-11-14 的首次自定义发布完成商品 App 3 的两个文件上传、配置更新和发布，
随后校验因直接比较已发布与预发布的 FILE.fileKey 而停止。其余五个 App 尚未修改。
只读核对观察到上传响应、预发布配置和已发布配置使用不同文件键，配置 revision 均为 5。
下载 JS/CSS 的 SHA-256 与原预览字节一致，商品工作台也在真实页面加载成功。

修正将文件元数据、顺序、scope 和 revision 与文件内容分开验证。
不同 fileKey 的文件分别下载，要求摘要一致，不能仅凭文件名或大小推断相同。
原始停止日志和范围声明保持不变；独立的新预览绑定该明确停止历史并核对六个 App。
已完成的商品 App 只读复用，其余五个 App 按新预览发布，不再次上传或覆盖商品配置。

## INV-PLATFORM-006 子表字段必须使用显式物理代码

2026-11-14 实际采购草稿的商品带入被拒绝，未保存采购单。
原前端使用逻辑 `line_id`，但部署蓝图中的原生子字段为 `po_lines_line_id`，
其余子字段同样有明确物理代码。逻辑样例测试没有覆盖这一集成边界。
修正从原始摘要绑定的蓝图生成全部 107 个字段映射，不推测名称前缀。
浏览器事件只通过共享原生字段对象的逻辑视图处理，返回记录保持原生代码。
映射缺失或原生字段不匹配时停止表单处理。补充实际命名结构下的新建、复制、加行、
商品带入与保存回归，及整个子表映射缺失时仍安装保存拒绝处理器的用例。
