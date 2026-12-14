# 库存原生配置预览

配置编译器把蓝图 v0.2 和精确绑定它的业务操作契约 v0.1 转成六 App 的本地原生配置预览。
它不访问 kintone，不解析目标环境或凭据，不执行配置或业务操作。
预览中的原生约束是待配置的意图，没有证明远程环境已经部署或执行这些约束。

## 生成预览

在仓库根目录执行以下命令。输出路径必须尚不存在，父目录必须已存在。

```sh
npm run preview:inventory -- tests/fixtures/inventory/blueprint.synthetic.json --operations tests/fixtures/inventory/operations.synthetic.json --output /tmp/inventory-preview.json
```

成功输出包含 `Configuration preview only` 和 `Business execution NOT IMPLEMENTED`。
输出文件符合插件中的 `inventory-configuration.schema.json` v0.2。
蓝图与业务操作文件均严格解析，重复 JSON 键、无效 UTF-8、错误的精确字节摘要都会拒绝。
重复运行应选择新的输出路径，工具不会覆盖已有文件。

退出码如下。

| 退出码 | 含义 |
| --- | --- |
| 0 | 预览成功写入，或显示帮助 |
| 1 | 输入无效、契约绑定失败或原生映射不支持；不创建输出 |
| 2 | 参数、读取、初始化或独占创建输出失败 |

工具只接受两个显式本地输入和一个新输出文件，不接受 `--execute`。
真实环境产物应放在工作区忽略的 `outputs/kintone-env-steward/<timestamp>/`。
该预览体积很小，属于活动代码验证产物，本单元留在本机工作区，不需要归档到 NAS 或云盘。

## 预览契约

纯函数 `compileInventoryConfiguration(blueprintBytes, operationBytes)` 返回 `{errors, bundle}`。
任何验证或映射错误都返回 `bundle: null`。
成功的预览绑定两个输入的精确 SHA-256 字节摘要、库存 Profile `inventory-six-app/0.1`
和映射 Profile `kintone-inventory-native/0.2`。
同样的输入字节产生同样的结果，不写入时间戳、物理 App ID、目标地址、容量、批准或执行状态。

根标志固定为 `configuration_only: true`、`business_execution_ready: false` 和 `declared_projection_only: true`。
`apps` 保存业务角色与蓝图逻辑 App 的对应关系、名称、原生 `properties`、`layout` 与原始验收期望。
`constraints` 为每个叶字段、子表、键、引用、15 个业务动作提供完整台账。
动作描述与整体要求复用 `inventory-profile.mjs`，不接受输入提供的任意执行体。
`node tools/inventory-configuration-schema.mjs` 从同一个 Profile 重建闭合 Schema；测试检查生成物没有漂移。

### 原生字段与未实现约束

| 蓝图类型 | 原生类型 | 预览中的原生设置 |
| --- | --- | --- |
| text | SINGLE_LINE_TEXT | required、根记录唯一键的 unique、声明或格式推得的 maxLength |
| multiline_text | MULTI_LINE_TEXT | required |
| number | NUMBER | required、向外取整后的整数字符串 minValue 和 maxValue、displayScale |
| enum | DROP_DOWN | required、原顺序 options |
| date | DATE | required |
| datetime | DATETIME | required |
| user | USER_SELECT | required |
| table | SUBTABLE | code、label、平铺子字段 |

`native_configured` 和 `NATIVE_CONFIGURATION` 只表示编译结果准备配置的属性，不表示远程证据。
仅根记录单字段文本键映射 `unique: true`。子表行 UUID 不设置全 App 唯一。
文本 UUID 推得最大 36 字符，SHA-256 推得最大 64 字符，lot_code 推得最大 40 字符。
这类长度上限不能代替格式验证。唯一文本必须有可证明不超过 64 字符的上限，否则拒绝编译。

每个叶字段的 ownership 都记录为 `NOT IMPLEMENTED`。
文本格式与正则、JSON 元组编码、精确 minimum、maximum、scale、用户最多一人也保留为业务处理器要求。
kintone 数值字段的上下界要求整数，见[官方数值字段设置图](https://jp.kintone.help/k/kintone/img-ja/number_03.png)。
映射 v0.2 对 minimum 向下取整，对 maximum 向上取整，使用 BigInt 和小数字符串，不经二进制浮点数。
例如 `999999999.999` 的原生上界是 `1000000000`，`-999999999.999` 的原生下界是 `-1000000000`。
原本为整数的界限保持不变，包括 `9007199254740991`。
这种整数范围包含所有契约允许的值，也允许部分超出精确业务界限的值。
因此每个数值字段的 `operation_required` 同时保留原始精确 minimum、maximum 和 scale，状态为 `NOT IMPLEMENTED`。
蓝图、业务契约、其字节摘要与业务验收标准不变。旧 v0.1 预览不会被就地修改，需重新编译生成 v0.2 产物。
该修正解决原生映射缺陷，不证明它是某次远程 HTTP 400 的唯一原因。

`displayScale` 只控制显示位数，不能验证存储值的小数位，不能代替精确算术或超精度拒绝。
子表最少 1 行、最多 20 行、稳定且不复用的行身份、平台行 ID 保留均不是这里实现的原生限制。
复合键、外键、条件必填、所有动作权限和业务副作用继续标记为 `NOT IMPLEMENTED`。
DROP_DOWN 的选项值与标签必须相同；不匹配时拒绝，不静默改变保存值。

本映射接受蓝图本已收窄的 ASCII 字段代码，最多 64 字符，低于平台 128 字符上限。
字段名最多 128 个 Unicode 码点，App 名最多 64 个码点。
编译器还拒绝无效代理项及名称中的控制字符，以保留可检查的原生名称。
依据见[新增字段](https://kintone.dev/en/docs/kintone/rest-api/apps/form/add-form-fields/)、
[日文参数说明](https://cybozu.dev/ja/kintone/docs/rest-api/apps/form/add-form-fields/)、
[字段输入限制](https://us.kintone.help/k/ja/app/form/othersettings/field_restriction)
和[新增预览 App](https://kintone.dev/en/docs/kintone/rest-api/apps/add-app/)。
日文说明明确 minValue 和 maxValue 是数值界限，minLength 和 maxLength 才是字符数。

### 布局投影与系统字段

编译器保留蓝图行序与行内字段顺序。
根行遇到子表时，在子表前后拆成独立原生行，子表自身占一行。
子表内部的多行布局按原顺序展平成列，分组会改变。
`transformations` 逐项记录根行拆分与子表源行，保留可检查的分组来源。
原生 SUBTABLE 下只有字段列，不嵌套 ROW。
该形状依据[更新布局](https://kintone.dev/en/docs/kintone/rest-api/apps/form/update-form-layout/)。

预览只描述蓝图声明的字段。平台创建 App 时自动生成的系统字段受用户语言影响。
仓库中的[开发环境配置部署器](inventory-development-deployer.md)会读取并保留观察到的系统字段，合并完整布局，再比较声明字段投影。
不得直接把该布局作为完整远程请求提交，也不得猜测系统字段代码或删除它们。

## 后续验证门槛

本地测试通过只证明契约解析、原生映射和预览生成。
仓库已提供受测的串行配置部署器、目标检查和停机保留日志。
完整的远程配置验证仍需满足目标写边界、最新预检与已批准计划，并留存实际执行证据。
字段和布局部署后，必须读取实际配置证明声明投影一致。
业务数量、权限、并发、重试、冲销与散列键组成核对需要后续执行器和独立试验。
详见[开发验证计划](inventory-development-validation.md)和[平台约束修正](inventory-platform-issues.md)。
