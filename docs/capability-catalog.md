# 能力目录契约 v0.1

能力目录描述资源操作的适用范围与成熟度，为后续规划器提供支持边界。
本单元交付版本化 Schema、两份合成样例和开发期离线验证工具。
v0.0.17 的运行能力仍然只读，尚无目录运行时消费者、写执行器或真实可执行目录。

## 资源与操作

契约位于插件的
[`references/capability-catalog.schema.json`](../plugins/kintone-env-steward/skills/kintone-env-steward/references/capability-catalog.schema.json)，
使用 JSON Schema Draft 2020-12。根对象要求 `schema_version` 为 `0.1`，并记录
`catalog_id`、`catalog_kind`、`description` 和 `capabilities`。

`capabilities` 按资源标识、操作名称两级组织，例如
`capabilities.field.update`。资源标识使用小写字母开头的字母、数字或下划线。
操作名称仅允许 `read`、`create`、`update`、`delete`、`deploy`。
这种结构避免重复记录资源和操作身份，也让写操作无法声明为 `read-only`。
缺少某个资源操作不代表已支持，也不代表环境中没有该资源或依赖。

| 成熟度 | 可用操作 | 必需声明 |
| --- | --- | --- |
| `not-covered` | 全部 | 描述与非空限制，不接受适配器或执行证据 |
| `read-only` | `read` | 已实现的 observation 适配器、implementation 证据、生效方式为 `none` |
| `plannable` | 四种写操作 | 已实现的 planning 适配器、implementation 与 planning-test 证据、文档化恢复策略与边界 |
| `verified-executable` | 四种写操作 | 已实现的 execution 适配器、上述两类证据及 isolated-execution、readback、business-acceptance、recovery-test 证据，经过测试的恢复策略，以及已说明的依赖 |

后三种状态还要求限定范围、权限要求、前置条件、依赖知识、影响及生效方式、
验收条件和证据列表。`adapter` 记录 `kind`、`status` 与 `reference`。
`dependencies` 记录 `knowledge` 与 `requirements`；`unknown` 可用于观察或规划，
不能用于 `verified-executable`。已说明且没有依赖时，`requirements` 可以为空数组。
权限和前置条件是能力要求，不是已满足当次任务授权的证明。

`effects` 记录影响描述和限定的生效方式。`recovery` 记录 `support`、`strategy`
和 `boundaries`。`plannable` 的恢复声明是 `documented`；
`verified-executable` 要求 `tested`。读取不接受恢复声明。
每个固定结构都拒绝额外属性，所有文本字段至少包含一个非空白字符。

## 合成样例与证据边界

[`discovery.synthetic.json`](../tests/fixtures/capability-catalog/discovery.synthetic.json)
展示读取与未覆盖操作，其中外部依赖仍未知。
[`future-mutation.synthetic.json`](../tests/fixtures/capability-catalog/future-mutation.synthetic.json)
展示虚构的可规划与已验证执行状态。这些状态仅用于测试契约，不表示插件已经具备写能力。

证据记录 `kind`、`origin` 和 `reference`。`synthetic-example` 目录只接受
`synthetic` 来源；`implementation` 目录只接受 `real` 来源。
适配器和证据引用均为不执行、不访问的字符串。样例使用虚构的 `synthetic://` 引用。

Schema 检查声明的结构与一致性，不能证明证据真实、适配器存在、依赖已经查清，
也不能证明某个域名、App 或用户获得了授权。把 `origin` 改成 `real` 不能产生真实证据。
真实支持声明仍须独立核对实现、隔离环境执行、回读、业务验收和恢复演练。
本单元不建立依赖图、跨引用解析或实时授权判断。

## 开发期验证

在仓库根目录使用 Node.js 与 npm 执行以下命令。
首次安装也可以使用 `npm install --ignore-scripts`；锁文件支持重复安装。

```sh
npm ci --ignore-scripts
npm test
npm run validate:capabilities -- tests/fixtures/capability-catalog/discovery.synthetic.json
npm run validate:capabilities -- tests/fixtures/capability-catalog/future-mutation.synthetic.json
npm run validate:capabilities -- --help
```

CLI 只读取一个本地 JSON 文件，不改写输入，不访问网络、不读取环境凭据。
它先用固定版本 `jsonc-parser` 3.3.1 检查严格 JSON 和所有层级的重复解码键，
拒绝注释、尾逗号及 `a` 与 `\u0061` 这样的重复键。
随后用原生 JSON 解析及固定版本 Ajv 8.20.0 验证实际 Schema。
Ajv 使用 strict 模式，不启用值转换、默认值或属性删除，也不获取远程 Schema。
两个依赖仅安装在仓库根目录用于开发，不进入插件运行链路。
使用维护中的解析器避免另写 JSON 语法与转义逻辑，领域规则全部留在 Schema。

退出码 `0` 表示有效或帮助，`1` 表示 JSON 或契约无效，`2` 表示用法、文件读取或
Schema 初始化失败。错误包含位置、约束关键字和 Schema 定位；缺字段时显示字段名，常量或枚举冲突时显示 Schema 允许值，省略输入值和原始对象。
Schema 错误路径中的非简单键被替换为 `[key]`，解析错误使用字符偏移。

离线测试直接编译同一 Schema，再通过子进程运行真实 CLI。测试覆盖成熟度与
操作不一致、缺证据、缺恢复、未知依赖、额外属性、来源冲突、严格 JSON、重复键、
退出码及输入保留。不需要生产环境或 API 凭据。

这只完成 M1 的首个契约单元。蓝图、变更计划、确定性差异和执行证据仍待实现。
