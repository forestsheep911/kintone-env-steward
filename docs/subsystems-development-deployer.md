# 部署独立 Space 子系统的基础配置

仓库内的开发命令按系统新建 App、设置原生字段和布局、发布并回读。它与固定六 App 的库存部署器分开。已发布插件 v0.0.17 的运行时仍只读。

本批次目录是 `data/subsystems-12.catalog.json`，包含十二个系统、五十个 App。`data/subsystems-12.examples.json` 包含五十六条虚构记录。字段和人工关联说明见[字段目录](subsystems-12-fields.md)。

开始扩展部署或复核链路前，查阅[项目实测经验](development-lessons.md)。其中记录历史证据新鲜度、App ID 来源、防重声明、批次来源冻结和未修复边界，原始库存事故仍保留独立记录。

## 准备输入

先在授权开发环境中创建私有普通 Space，并限定仅管理员创建 App。保存真实 Space ID 和默认线程 ID。每个系统的 Space ID 必须不同，名称必须与系统目录一致。

环境契约必须选择同一个精确环境和 HTTPS 域名。写入要求持久 `read-write`，凭据由运行时引用注入，不写入目录、计划或日志。

绑定文件的格式如下，示例 ID 不能直接用于执行。

```json
{
  "schema_version": "0.1",
  "origin": "https://example.cybozu.com",
  "environment_id": "development",
  "systems": {
    "sales": { "space_id": "11", "thread_id": "11" }
  }
}
```

从应用管理页面记录十五分钟内的完整 App 使用量，包含未启用 App。容量证据包含 `schema_version`、`origin`、`captured_at`、`app_limit`、`app_count`、`app_ids`、`coverage` 和 `source_url`。`app_ids` 是完整、去重的实际 ID 列表，长度等于 `app_count`。`coverage` 固定为 `complete-including-undeployed`，`source_url` 必须是目标域名的 `/k/admin/app/index`。

可缓存已核实的原始 ID 清单，再追加本批次持久保存的创建结果，并与新鲜管理页总数核对。计数不一致时停止，不能按预计数字补齐。

## 预览、部署与复核

每次只执行一个系统。以下参数省略具体文件值，使用 `--help` 查看完整格式。

```sh
node tools/deploy-subsystems-development.mjs preview \
  --workspace <workspace> --environment <environment-id> --origin <origin> \
  --catalog <catalog> --bindings <bindings> --capacity-evidence <capacity> \
  --system sales --output <new-run>
```

检查生成的 `preview.json` 和 `configuration.json`。确认域名、Space/thread、名称、字段、布局、已有 App 清单和写入数量。预览绑定来源和实现摘要，不接受任意端点。

使用同一组来源参数，将模式换为 `execute`，并用 `--run <run> --expected-preview-sha256 <reviewed-hash>` 替换 `--output`。成功返回 `configuration-verified`。

模式 `verify` 使用同一组来源和 `--run`，只读回查所有 App，不接受预览摘要参数。原容量文件的摘要必须不变，但历史证据的年龄不阻止只读复核。

## 录入及复核虚构样例

样例工具只接受源码中按字节摘要核准的虚构目录和记录。改变 `synthetic_only` 标志不能开放其他数据导入。

```sh
node tools/deploy-subsystem-examples.mjs seed-preview \
  --workspace <workspace> --environment <environment-id> --origin <origin> \
  --catalog <catalog> --bindings <bindings> --capacity-evidence <original-capacity> \
  --system sales --configuration-run <verified-configuration-run> \
  --examples data/subsystems-12.examples.json --output <new-seed-run>
```

检查样例预览中的每个实际 App ID、业务编号和全部字段值。使用 `seed-execute`、`--run` 和 `--expected-preview-sha256` 执行，成功返回 `synthetic-records-verified`。它只新增记录，不修改或删除已有记录。

使用相同来源及 `seed-verify --run <seed-run>` 可以再次只读核对配置和全部样例值。复核不要求历史预览保持新鲜，但会核对原始配置映射、证据、持久声明、日志和记录 revision。

样例验证证明这些台账可以保存并回查声明的数据，且样例中的关联业务编号一致。它不证明自动审批、跨 App 更新或状态权限控制。状态与合计由使用者登记和核对。

## 停止与证据

读写共用串行队列，API 请求启动间隔至少一秒。响应大小、超时和发布轮询均有上限。凭据与原始 HTTP 错误正文不会写入日志。

写入前保存意图并同步到磁盘，返回后保存实际 ID 和版本，再执行依赖。未知写结果停止，不自动重试。系统和样例各有永久范围声明，改变输出目录不能绕过重复创建保护。

失败时保留全部资源、来源、日志及声明，先按真实 ID 只读核对，再制定限定恢复计划。当前仅支持下述已发布首个 App 的受限续建，不支持未知写入的通用恢复或自动清理。

配置验收读取发布状态、字段、布局、App 元数据和 Space 归属；样例验收再次读取实际记录值。运行证据放在工作区 `outputs/kintone-env-steward/`，不会写入安装插件。

离线验证命令如下，不需要真实租户或凭据。

```sh
node --test tests/subsystem-deployment.test.mjs tests/subsystem-examples.test.mjs
```

## 在已发布首个 App 后续建剩余配置

`recovery-preview` 和 `recovery-execute` 只接受两个 App 的目录，且首个 App 已保存完整创建、字段、布局和发布结果，因 `unexpected-field-property` 停止，`outcome_unknown=false`。其余 App 必须尚未创建。任何未知结果、额外 Space 成员、未匹配写入意图或已有配置漂移都拒绝。

保留原目录、绑定、容量、预览和永久声明。新鲜容量清单必须恰好为原完整清单加上已确认创建的首个 App。命令沿用原 `--capacity-evidence`，另外指定 `--recovery-capacity-evidence` 和原 `--run`。先运行 `recovery-preview`，核对已有发布对象、剩余 App 和四项配置写入，再用同一来源运行 `recovery-execute --expected-preview-sha256 <摘要>`。

工具保存原停止 manifest 和日志的原始字节，追加续建事件，保留原始对象身份，只创建剩余 App。最终完整读取全部 App 和 Space。固定名称的恢复预览当前只能创建一次，过期后尚无刷新流程；保留证据并停止，不删除文件重试。
