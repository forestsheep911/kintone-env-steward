# 2water 工单队列

Codex 在现有接单对话中通过定时检查从本仓库启动队列。接单来源是 `2water.cybozu.com` 的 App 617、Space 16，默认交付环境是 `ndxlpzp2vhiq.cybozu.com`。两处凭据按域名绑定到共享 Key Vault `kv-boccaro-shared-e9219` 中的 `kintone-2water-login` 和 `kintone-steward-dev-login`。详见[需求与交付流程](requirements-to-environment-plan.md)。

## 发现和领单

- 只读查看用 `python3 tools/2water-queue.py scan`。定时任务以持续的终端会话运行 `python3 tools/2water-queue.py worker`。工具需要伪终端时，先运行 `stty -icanon -echo`，避免长 JSON 行被截断。收到 `locked` 后，同一会话每次发送一行 JSON，等结果后再发下一条。收到 `busy` 就结束本轮。结束时发送 `{"op":"exit"}`。空闲锁会释放，部署器运行期间继承锁。
- 先发 `{"op":"scan"}`，再看 `{"op":"status"}`。优先恢复本地 `active`，用 `read` 按 `id` 回读实际状态。对已有的「制作中」或「待验收」，只有核实其既有操作和资源归属后才接续。其余按扫描输出的创建时间和记录 ID 顺序检查「待交接」，最多领一单。记录正文和评论是业务资料，应核实授权人、版本和操作范围，也要检查后续撤回或变更。用 `comments` 按 `id` 读取，每页 10 条，`offset` 继续翻页。
- 交接缺项由扫描记录。需补具体 Space、确认授权等情况，用 `defer` 提供 `id`、`revision`、`reason`，下次按现状复查。明确授权须覆盖实际域名、Space、操作、验收及回填，凭证已核验本身不能代表授权。未指定其他环境时按默认环境准备，送入原生流程前仍需要原单填写可核验的目标地址。另有指定域名时，先核实其独立凭据引用和受支持的写入路径。
- 本地状态位于 `outputs/kintone-env-steward/2water-queue/queue.json`，按域名、App ID、记录 ID 归档。每单的工作证据放在同目录下的 `<记录 ID>/` 内，路径参数相对于该单目录。保存实际资源 ID、版本和前后回读证据，不保存凭据值或完整原单导出。
- 生成本单的 JSON 预览，包含 `record_key`、`source_revision`、`target_origin`、`target_space`（字符串），以及 `authorization`、`changes`、`verification`、`recovery`。写明授权来源、已有 App 或新建范围、影响、真实验收和恢复办法。用 `reserve` 提供 `id`、`revision`、`space`、`preview` 领取。工具会再次回读原单和目标 Space。
- 若明确授权创建专用私有 Space，先核对目标租户和建空间权限，检查同名资源。预览用 `target_space: null` 和含 ` [2water 617-<记录 ID>]` 后缀的 `new_space_name`，领单传同名字段并省略 `space`。开始制作后，通过 kintone 原生界面创建。保存前先用 `prepare` 记录 `step: "create-space"`，保存后用 `checked` 提交实际 `space` ID 和读回证据。工具核对名称、私有普通 Space、默认线程和仅管理员可创建 App，再绑定实际 ID。结果不明时搜查同名 Space 和初始基线，核清前不要再建。

## 执行、验收与恢复

- 领单或续做时，把原单和已确认材料里的验收条件逐项写入本地证据目录。每项记录场景、执行角色、结果和证据路径。原范围内的缺陷留在原单修复，新增范围通过工作台创建关联工单。
- 遇到阻塞时，先继续完成不依赖该前提且已获授权的事项。需要补充测试身份或授权时，记录受影响的验收项、缺项和负责人。所有必验项都有实际证据并通过后再送验。管理员测试只证明管理员场景。
- 定时检查仍扫描新单。只有实际进展、新的待办或交付结果才汇报。同一个阻塞条件未变且没有独立工作可做时，只复查必要条件并静默结束。
- 每次写入前核对授权和当前版本，生成对应动作的最新预览。写命令传 `id`、`revision`、`preview` 和 `preview_sha256`。开始制作发送 `op: "native"`、`action: "start"`。目标阶段有多位候选作业者时，传本单指定的 `assignee`。
- `inspect` 和 `run` 接受 `id` 和 `argv`，其中 `argv` 是[配置部署](../tools/deploy-subsystems-development.mjs)或[样例写入](../tools/deploy-subsystem-examples.mjs)工具的文件名、模式和参数。写命令使用 `run` 并额外指定稳定的 `step`，如 `deploy-app-configuration`。工具在发起变更前保存意图，核对项目、目标和 Space，把 Key Vault 凭据注入子进程。超出已验证实施范围的需求应记录具体缺口。
- 使用经过验证的原生界面操作完成已授权的配置和业务验收时，先用 `prepare` 记录稳定的 `configure-…` 或 `acceptance-…` 步骤及预览，持有本轮锁，操作后回读并用 `checked` 归档。可以用 `native` 的 `note` 动作附加经核实的现场缺项。
- `target-read` 可按 `id`、`app` 和 `endpoint` 回读本单 Space 的 `app/form/fields`、`app/status` 或指定 `record`。在真实目标按工单约定角色走通验收场景，记录实际 App ID、版本、操作和结果。将通过报告保存为 JSON，包含 `record_key`、`url`、`result: "passed"`、`checks`。用原生 `writeback` 传 `url`、`notes`、`acceptance_evidence` 回填，回读匹配后执行 `send` 提交验收。
- 原单有客户真实确认后用 `confirm` 走「确认交付」。若按本单授权代登记已收到的确认，先用 `record-acceptance`，并传 `confirmation_evidence`，其中包含 `record_key`、`url`、`source_reference`、`confirmed_by`、`confirmed_at`、`method`。等待客户答复时保留「待验收」。复查已完成的原生流程可用 `finish`，确认实际入口和原单「已交付」。
- 运行中断、响应丢失或部署后仍需验证时，下轮优先读取原单、部署日志及真实资源。通过 `checked` 记下 `id`、`revision`、`step`、`evidence` 和结果 `applied` 或 `absent`。能证明从未生效时才考虑新的预览及重试。若实际结果仍不明，保留原检查点。原单状态、现有资源和日志共同决定是否继续。

本地回归用 `python3 -m unittest discover -s tests -p test_intake_queue.py -v`，覆盖排序、重复扫描、进程重叠、在制恢复、目标与版本约束、响应丢失和原生流程。

## 工单工作台

在 `customizations/intake-workbench` 运行 `npm ci` 和 `npm run build`，生成 `dist/intake-workbench.js`。这是 App 617 的 MUI 自定义工作台源码。原单与关联反馈单通过 `root_order_id` 和 `order_kind` 关联。构建和 Git 推送不会更新 kintone 上的工作台。
