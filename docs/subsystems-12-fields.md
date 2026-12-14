# 十二个子系统的字段与人工验收

该目录定义十二个独立 Space 子系统，共五十个 App。字段是可录入的原生配置，不代表自动审批、自动汇总或跨 App 参照校验已经实现。所有示例均为虚构数据。

稳定业务编号必填且唯一，已被其他记录引用后不得随意改号。关联字段保存目标 App 的业务编号，由操作者核对目标存在且编号一致。状态字段只登记事实，不构成权限或审批控制。金额统一使用 CNY，显示两位小数。显示精度不构成输入小数位校验，保存前由操作者核对小数位和跨记录合计。

## 状态流转约定

状态按各 App 中列出的业务顺序由操作者登记。取消、撤回和作废保留记录及原因，不删除已被引用的编号。终态记录的后续纠错应增加说明；本批次没有冻结终态、并发防护或审计授权的业务执行器。

## 字段目录

### Steward · 客户销售

跟踪客户、联系人、商机与报价，保留每次跟进事实。

#### 客户 `customers`

| 字段代码 | 中文名称 | 类型 | 约束或选项 |
| --- | --- | --- | --- |
| `customer_code` | 客户编号 | SINGLE_LINE_TEXT | 必填；唯一 |
| `customer_name` | 客户名称 | SINGLE_LINE_TEXT | 必填 |
| `industry` | 行业 | DROP_DOWN | 必填；制造、服务、零售、其他 |
| `source` | 客户来源 | DROP_DOWN | 必填；展会、转介绍、网络、主动开发、其他 |
| `region` | 所在区域 | SINGLE_LINE_TEXT | 选填 |
| `address` | 联系地址 | SINGLE_LINE_TEXT | 选填 |
| `customer_state` | 客户状态 | DROP_DOWN | 必填；潜在、合作中、暂停、终止 |
| `owner` | 负责人 | USER_SELECT | 选填 |
| `first_contact_date` | 首次联系日 | DATE | 选填 |
| `website` | 网站 | SINGLE_LINE_TEXT | 选填 |
| `notes` | 备注 | MULTI_LINE_TEXT | 选填 |

验收样例：新增虚构客户 C-DEMO-001“样板机械”，状态潜在，保存并按编号找到。

#### 联系人 `contacts`

| 字段代码 | 中文名称 | 类型 | 约束或选项 |
| --- | --- | --- | --- |
| `contact_code` | 联系人编号 | SINGLE_LINE_TEXT | 必填；唯一 |
| `customer_code` | 所属客户编号 | SINGLE_LINE_TEXT | 必填 |
| `contact_name` | 联系人姓名 | SINGLE_LINE_TEXT | 必填 |
| `department` | 部门 | SINGLE_LINE_TEXT | 选填 |
| `position` | 职务 | SINGLE_LINE_TEXT | 选填 |
| `business_phone` | 业务电话 | SINGLE_LINE_TEXT | 选填 |
| `business_email` | 业务邮箱 | SINGLE_LINE_TEXT | 选填 |
| `contact_role` | 联系角色 | DROP_DOWN | 必填；使用者、技术评估、采购、决策、其他 |
| `contact_state` | 联系状态 | DROP_DOWN | 必填；有效、待确认、停用 |
| `owner` | 负责人 | USER_SELECT | 选填 |
| `last_contact_date` | 最近联系日 | DATE | 选填 |
| `notes` | 备注 | MULTI_LINE_TEXT | 选填 |

验收样例：为 C-DEMO-001 建立虚构联系人 CT-DEMO-001，核对客户编号可回查。

#### 商机 `opportunities`

| 字段代码 | 中文名称 | 类型 | 约束或选项 |
| --- | --- | --- | --- |
| `opportunity_no` | 商机编号 | SINGLE_LINE_TEXT | 必填；唯一 |
| `customer_code` | 客户编号 | SINGLE_LINE_TEXT | 必填 |
| `opportunity_name` | 商机名称 | SINGLE_LINE_TEXT | 必填 |
| `contact_code` | 主要联系人编号 | SINGLE_LINE_TEXT | 选填 |
| `stage` | 商机阶段 | DROP_DOWN | 必填；初步接洽、需求确认、方案报价、商务谈判、赢单、输单 |
| `estimated_amount` | 预计金额 | NUMBER | 0–999999999，显示 2 位小数 |
| `currency` | 币种 | DROP_DOWN | 必填；CNY |
| `probability` | 成交概率百分比 | NUMBER | 0–100，显示 0 位小数 |
| `expected_close_date` | 预计结单日 | DATE | 选填 |
| `owner` | 负责人 | USER_SELECT | 选填 |
| `loss_reason` | 输单原因 | SINGLE_LINE_TEXT | 选填 |
| `requirements` | 客户需求 | MULTI_LINE_TEXT | 选填 |

验收样例：登记 OPP-DEMO-001，金额 12000 CNY，阶段需求确认，预计结单日有效。

#### 跟进记录 `activities`

| 字段代码 | 中文名称 | 类型 | 约束或选项 |
| --- | --- | --- | --- |
| `activity_no` | 跟进编号 | SINGLE_LINE_TEXT | 必填；唯一 |
| `customer_code` | 客户编号 | SINGLE_LINE_TEXT | 必填 |
| `opportunity_no` | 关联商机编号 | SINGLE_LINE_TEXT | 选填 |
| `contact_code` | 联系人编号 | SINGLE_LINE_TEXT | 选填 |
| `activity_date` | 跟进日期 | DATE | 必填 |
| `activity_type` | 跟进方式 | DROP_DOWN | 必填；电话、邮件、拜访、线上会议、其他 |
| `subject` | 主题 | SINGLE_LINE_TEXT | 必填 |
| `content` | 沟通内容 | MULTI_LINE_TEXT | 选填 |
| `next_action` | 下一步行动 | MULTI_LINE_TEXT | 选填 |
| `next_action_date` | 下次跟进日 | DATE | 选填 |
| `performed_by` | 跟进人 | USER_SELECT | 选填 |
| `result` | 本次结果 | DROP_DOWN | 必填；继续跟进、等待客户、已达成阶段目标、暂停 |

验收样例：为 OPP-DEMO-001 录入一次需求会议和下次跟进日，按商机编号筛选到记录。

#### 报价单 `quotes`

| 字段代码 | 中文名称 | 类型 | 约束或选项 |
| --- | --- | --- | --- |
| `quote_no` | 报价编号 | SINGLE_LINE_TEXT | 必填；唯一 |
| `opportunity_no` | 商机编号 | SINGLE_LINE_TEXT | 必填 |
| `customer_code` | 客户编号 | SINGLE_LINE_TEXT | 必填 |
| `quote_date` | 报价日期 | DATE | 必填 |
| `valid_until` | 有效期至 | DATE | 选填 |
| `quote_state` | 报价状态 | DROP_DOWN | 必填；草稿、已发送、客户接受、客户拒绝、已失效 |
| `net_amount` | 未税金额 | NUMBER | 0–999999999，显示 2 位小数 |
| `tax_amount` | 税额 | NUMBER | 0–999999999，显示 2 位小数 |
| `total_amount` | 含税总额 | NUMBER | 0–999999999，显示 2 位小数 |
| `currency` | 币种 | DROP_DOWN | 必填；CNY |
| `version_label` | 报价版本 | SINGLE_LINE_TEXT | 选填 |
| `owner` | 负责人 | USER_SELECT | 选填 |
| `scope` | 报价范围及付款条件 | MULTI_LINE_TEXT | 选填 |

验收样例：登记 Q-DEMO-001，未税 10000、税额 600、总额 10600，关联 OPP-DEMO-001。

关联关系由人工核对，原生文本字段不执行参照完整性检查。

- `contacts.customer_code` 引用 `customers.customer_code`。
- `opportunities.customer_code` 引用 `customers.customer_code`。
- `opportunities.contact_code` 引用 `contacts.contact_code`。
- `activities.customer_code` 引用 `customers.customer_code`。
- `activities.opportunity_no` 引用 `opportunities.opportunity_no`。
- `quotes.opportunity_no` 引用 `opportunities.opportunity_no`。
- `quotes.customer_code` 引用 `customers.customer_code`。

系统验收：

1. 创建 C-DEMO-001、CT-DEMO-001、OPP-DEMO-001、跟进记录和 Q-DEMO-001。
2. 分别按客户编号和商机编号筛选，确认五个对象中的关联编号一致。
3. 人工核对报价 10000 + 600 = 10600 CNY；状态变更不触发自动审批。

### Steward · 合同履约

记录合同、履约节点、变更和交付验收，不替代法律审核或签署。

#### 合同台账 `contracts`

| 字段代码 | 中文名称 | 类型 | 约束或选项 |
| --- | --- | --- | --- |
| `contract_no` | 合同编号 | SINGLE_LINE_TEXT | 必填；唯一 |
| `contract_name` | 合同名称 | SINGLE_LINE_TEXT | 必填 |
| `counterparty` | 相对方名称 | SINGLE_LINE_TEXT | 必填 |
| `contract_type` | 合同类型 | DROP_DOWN | 必填；销售、服务、采购、其他 |
| `signed_date` | 签订日期 | DATE | 选填 |
| `start_date` | 生效日期 | DATE | 选填 |
| `end_date` | 到期日期 | DATE | 选填 |
| `contract_amount` | 合同金额 | NUMBER | 0–999999999，显示 2 位小数 |
| `currency` | 币种 | DROP_DOWN | 必填；CNY |
| `contract_state` | 履约状态 | DROP_DOWN | 必填；拟定、履约中、已完成、已终止 |
| `owner` | 负责人 | USER_SELECT | 选填 |
| `scope` | 合同范围 | MULTI_LINE_TEXT | 选填 |

验收样例：新增虚构合同 CON-DEMO-001，金额 20000 CNY，状态履约中。

#### 履约节点 `milestones`

| 字段代码 | 中文名称 | 类型 | 约束或选项 |
| --- | --- | --- | --- |
| `milestone_no` | 节点编号 | SINGLE_LINE_TEXT | 必填；唯一 |
| `contract_no` | 合同编号 | SINGLE_LINE_TEXT | 必填 |
| `milestone_name` | 节点名称 | SINGLE_LINE_TEXT | 必填 |
| `planned_date` | 计划完成日 | DATE | 选填 |
| `actual_date` | 实际完成日 | DATE | 选填 |
| `planned_amount` | 节点金额 | NUMBER | 0–999999999，显示 2 位小数 |
| `currency` | 币种 | DROP_DOWN | 必填；CNY |
| `milestone_state` | 节点状态 | DROP_DOWN | 必填；未开始、进行中、已完成、逾期、取消 |
| `owner` | 负责人 | USER_SELECT | 选填 |
| `deliverable` | 交付要求 | MULTI_LINE_TEXT | 选填 |
| `acceptance_no` | 验收编号 | SINGLE_LINE_TEXT | 选填 |
| `notes` | 备注 | MULTI_LINE_TEXT | 选填 |

验收样例：为 CON-DEMO-001 建立交付和验收两个节点，各有计划日期。

#### 合同变更 `changes`

| 字段代码 | 中文名称 | 类型 | 约束或选项 |
| --- | --- | --- | --- |
| `change_no` | 变更编号 | SINGLE_LINE_TEXT | 必填；唯一 |
| `contract_no` | 合同编号 | SINGLE_LINE_TEXT | 必填 |
| `request_date` | 提出日期 | DATE | 必填 |
| `change_title` | 变更标题 | SINGLE_LINE_TEXT | 必填 |
| `reason` | 变更原因 | MULTI_LINE_TEXT | 选填 |
| `before_text` | 变更前内容 | MULTI_LINE_TEXT | 选填 |
| `after_text` | 变更后内容 | MULTI_LINE_TEXT | 选填 |
| `amount_delta` | 金额变化 | NUMBER | -999999999–999999999，显示 2 位小数 |
| `currency` | 币种 | DROP_DOWN | 必填；CNY |
| `effective_date` | 变更生效日 | DATE | 选填 |
| `change_state` | 登记状态 | DROP_DOWN | 必填；拟议、双方确认已登记、撤回 |
| `owner` | 负责人 | USER_SELECT | 选填 |

验收样例：记录 CHG-DEMO-001 延期说明，不改变原合同金额，状态拟议。

#### 交付验收 `acceptances`

| 字段代码 | 中文名称 | 类型 | 约束或选项 |
| --- | --- | --- | --- |
| `acceptance_no` | 验收编号 | SINGLE_LINE_TEXT | 必填；唯一 |
| `contract_no` | 合同编号 | SINGLE_LINE_TEXT | 必填 |
| `milestone_no` | 履约节点编号 | SINGLE_LINE_TEXT | 选填 |
| `delivery_date` | 交付日期 | DATE | 选填 |
| `acceptance_date` | 验收日期 | DATE | 选填 |
| `deliverable_name` | 交付物名称 | SINGLE_LINE_TEXT | 必填 |
| `result` | 验收结果 | DROP_DOWN | 必填；待验收、通过、有条件通过、不通过 |
| `counterparty_representative` | 对方验收代表 | SINGLE_LINE_TEXT | 选填 |
| `accepted_by` | 本方经办人 | USER_SELECT | 选填 |
| `criteria` | 验收标准 | MULTI_LINE_TEXT | 选填 |
| `findings` | 验收意见 | MULTI_LINE_TEXT | 选填 |
| `followup_date` | 整改期限 | DATE | 选填 |

验收样例：为交付节点登记 ACC-DEMO-001，验收通过，记录日期及验收意见。

关联关系由人工核对，原生文本字段不执行参照完整性检查。

- `milestones.contract_no` 引用 `contracts.contract_no`。
- `changes.contract_no` 引用 `contracts.contract_no`。
- `acceptances.contract_no` 引用 `contracts.contract_no`。
- `acceptances.milestone_no` 引用 `milestones.milestone_no`。

系统验收：

1. 建立 CON-DEMO-001 及两个履约节点。
2. 登记 CHG-DEMO-001，再建立 ACC-DEMO-001 并填写对应节点编号。
3. 人工核对合同、变更、节点和验收的关联编号。

### Steward · 项目交付

按项目追踪任务、里程碑、工时和问题。

#### 项目 `projects`

| 字段代码 | 中文名称 | 类型 | 约束或选项 |
| --- | --- | --- | --- |
| `project_code` | 项目编号 | SINGLE_LINE_TEXT | 必填；唯一 |
| `project_name` | 项目名称 | SINGLE_LINE_TEXT | 必填 |
| `customer_label` | 客户或委托方 | SINGLE_LINE_TEXT | 选填 |
| `start_date` | 计划开始日 | DATE | 选填 |
| `end_date` | 计划结束日 | DATE | 选填 |
| `actual_end_date` | 实际完成日 | DATE | 选填 |
| `budget` | 项目预算 | NUMBER | 0–999999999，显示 2 位小数 |
| `currency` | 币种 | DROP_DOWN | 必填；CNY |
| `project_state` | 项目状态 | DROP_DOWN | 必填；筹备、执行中、暂停、已完成、已取消 |
| `manager` | 项目经理 | USER_SELECT | 选填 |
| `scope` | 项目范围 | MULTI_LINE_TEXT | 选填 |
| `success_criteria` | 完成标准 | MULTI_LINE_TEXT | 选填 |

验收样例：创建 PRJ-DEMO-001“样板上线”，项目状态执行中。

#### 任务 `tasks`

| 字段代码 | 中文名称 | 类型 | 约束或选项 |
| --- | --- | --- | --- |
| `task_no` | 任务编号 | SINGLE_LINE_TEXT | 必填；唯一 |
| `project_code` | 项目编号 | SINGLE_LINE_TEXT | 必填 |
| `task_title` | 任务标题 | SINGLE_LINE_TEXT | 必填 |
| `milestone_no` | 里程碑编号 | SINGLE_LINE_TEXT | 选填 |
| `task_state` | 任务状态 | DROP_DOWN | 必填；待办、进行中、待验收、已完成、取消 |
| `priority` | 优先级 | DROP_DOWN | 必填；低、中、高、紧急 |
| `start_date` | 开始日 | DATE | 选填 |
| `due_date` | 截止日 | DATE | 选填 |
| `completed_date` | 完成日 | DATE | 选填 |
| `estimated_hours` | 预计工时 | NUMBER | 0–999999999，显示 1 位小数 |
| `assignee` | 任务负责人 | USER_SELECT | 选填 |
| `description` | 任务说明 | MULTI_LINE_TEXT | 选填 |

验收样例：建立 TASK-DEMO-001 并分配负责人，填入截止日和预计工时 8。

#### 里程碑 `milestones`

| 字段代码 | 中文名称 | 类型 | 约束或选项 |
| --- | --- | --- | --- |
| `milestone_no` | 里程碑编号 | SINGLE_LINE_TEXT | 必填；唯一 |
| `project_code` | 项目编号 | SINGLE_LINE_TEXT | 必填 |
| `milestone_name` | 里程碑名称 | SINGLE_LINE_TEXT | 必填 |
| `planned_date` | 计划日期 | DATE | 选填 |
| `actual_date` | 实际日期 | DATE | 选填 |
| `milestone_state` | 里程碑状态 | DROP_DOWN | 必填；未开始、进行中、已达成、延期、取消 |
| `owner` | 负责人 | USER_SELECT | 选填 |
| `deliverable` | 交付物 | MULTI_LINE_TEXT | 选填 |
| `criteria` | 验收标准 | MULTI_LINE_TEXT | 选填 |
| `acceptance_label` | 验收结果说明 | SINGLE_LINE_TEXT | 选填 |
| `notes` | 备注 | MULTI_LINE_TEXT | 选填 |

验收样例：建立 MS-DEMO-001，关联项目，任务完成后人工登记已达成。

#### 工时 `time_entries`

| 字段代码 | 中文名称 | 类型 | 约束或选项 |
| --- | --- | --- | --- |
| `time_no` | 工时编号 | SINGLE_LINE_TEXT | 必填；唯一 |
| `project_code` | 项目编号 | SINGLE_LINE_TEXT | 必填 |
| `task_no` | 任务编号 | SINGLE_LINE_TEXT | 必填 |
| `work_date` | 工作日期 | DATE | 必填 |
| `worker` | 工作人 | USER_SELECT | 选填 |
| `hours` | 投入小时 | NUMBER | 0–24，显示 2 位小数 |
| `work_type` | 工作类型 | DROP_DOWN | 必填；分析、设计、开发、测试、部署、沟通、其他 |
| `summary` | 工作摘要 | SINGLE_LINE_TEXT | 必填 |
| `entry_state` | 登记状态 | DROP_DOWN | 必填；草稿、已确认登记、作废 |
| `reviewer_label` | 核对人说明 | SINGLE_LINE_TEXT | 选填 |
| `notes` | 备注 | MULTI_LINE_TEXT | 选填 |

验收样例：为 TASK-DEMO-001 记录 6 小时开发工时，不自动汇总项目成本。

#### 项目问题 `issues`

| 字段代码 | 中文名称 | 类型 | 约束或选项 |
| --- | --- | --- | --- |
| `issue_no` | 问题编号 | SINGLE_LINE_TEXT | 必填；唯一 |
| `project_code` | 项目编号 | SINGLE_LINE_TEXT | 必填 |
| `task_no` | 关联任务编号 | SINGLE_LINE_TEXT | 选填 |
| `issue_title` | 问题标题 | SINGLE_LINE_TEXT | 必填 |
| `severity` | 影响程度 | DROP_DOWN | 必填；低、中、高、阻塞 |
| `issue_state` | 问题状态 | DROP_DOWN | 必填；新建、处理中、待验证、已关闭、取消 |
| `reported_date` | 提出日期 | DATE | 必填 |
| `target_date` | 目标解决日 | DATE | 选填 |
| `closed_date` | 关闭日期 | DATE | 选填 |
| `owner` | 负责人 | USER_SELECT | 选填 |
| `description` | 问题描述 | MULTI_LINE_TEXT | 选填 |
| `resolution` | 解决措施 | MULTI_LINE_TEXT | 选填 |

验收样例：登记 ISSUE-DEMO-001，处理后关闭并填写解决措施。

关联关系由人工核对，原生文本字段不执行参照完整性检查。

- `tasks.project_code` 引用 `projects.project_code`。
- `milestones.project_code` 引用 `projects.project_code`。
- `time_entries.project_code` 引用 `projects.project_code`。
- `time_entries.task_no` 引用 `tasks.task_no`。
- `issues.project_code` 引用 `projects.project_code`。

系统验收：

1. 建立 PRJ-DEMO-001、MS-DEMO-001 和 TASK-DEMO-001。
2. 登记 6 小时工时及 ISSUE-DEMO-001，核对相同项目编号。
3. 关闭问题、完成任务并将里程碑登记为已达成，三类记录均能回查。

### Steward · 客服工单

登记服务对象、受理事项和处理过程，沉淀知识条目。

#### 服务对象 `service_accounts`

| 字段代码 | 中文名称 | 类型 | 约束或选项 |
| --- | --- | --- | --- |
| `service_account_code` | 服务对象编号 | SINGLE_LINE_TEXT | 必填；唯一 |
| `account_name` | 服务对象名称 | SINGLE_LINE_TEXT | 必填 |
| `product_label` | 服务产品 | SINGLE_LINE_TEXT | 选填 |
| `service_contact` | 虚构联系称呼 | SINGLE_LINE_TEXT | 选填 |
| `service_channel` | 联系渠道说明 | SINGLE_LINE_TEXT | 选填 |
| `service_level` | 服务等级 | DROP_DOWN | 必填；标准、优先、专项 |
| `service_start_date` | 服务开始日 | DATE | 选填 |
| `service_end_date` | 服务结束日 | DATE | 选填 |
| `account_state` | 服务状态 | DROP_DOWN | 必填；有效、暂停、已结束 |
| `owner` | 负责人 | USER_SELECT | 选填 |
| `scope` | 服务范围 | MULTI_LINE_TEXT | 选填 |

验收样例：建立 SA-DEMO-001 服务对象，服务等级标准。

#### 服务工单 `tickets`

| 字段代码 | 中文名称 | 类型 | 约束或选项 |
| --- | --- | --- | --- |
| `ticket_no` | 工单编号 | SINGLE_LINE_TEXT | 必填；唯一 |
| `service_account_code` | 服务对象编号 | SINGLE_LINE_TEXT | 必填 |
| `subject` | 问题标题 | SINGLE_LINE_TEXT | 必填 |
| `category` | 工单分类 | DROP_DOWN | 必填；咨询、故障、服务请求、建议、其他 |
| `priority` | 优先级 | DROP_DOWN | 必填；低、普通、高、紧急 |
| `ticket_state` | 工单状态 | DROP_DOWN | 必填；新建、处理中、等待反馈、已解决、已关闭 |
| `opened_date` | 受理日期 | DATE | 必填 |
| `due_date` | 目标处理日 | DATE | 选填 |
| `resolved_date` | 解决日期 | DATE | 选填 |
| `assignee` | 处理人 | USER_SELECT | 选填 |
| `description` | 问题描述 | MULTI_LINE_TEXT | 选填 |
| `knowledge_code` | 知识条目编号 | SINGLE_LINE_TEXT | 选填 |

验收样例：受理 TKT-DEMO-001，关联 SA-DEMO-001，问题为样板账号登录咨询。

#### 处理记录 `responses`

| 字段代码 | 中文名称 | 类型 | 约束或选项 |
| --- | --- | --- | --- |
| `response_no` | 处理记录编号 | SINGLE_LINE_TEXT | 必填；唯一 |
| `ticket_no` | 工单编号 | SINGLE_LINE_TEXT | 必填 |
| `handled_date` | 处理日期 | DATE | 必填 |
| `handler` | 处理人 | USER_SELECT | 选填 |
| `action_type` | 处理类型 | DROP_DOWN | 必填；受理、排查、回复、升级、回访、解决 |
| `subject` | 处理摘要 | SINGLE_LINE_TEXT | 必填 |
| `details` | 处理过程 | MULTI_LINE_TEXT | 选填 |
| `result` | 处理结果 | MULTI_LINE_TEXT | 选填 |
| `next_contact_date` | 下次联系日 | DATE | 选填 |
| `visibility_label` | 记录用途 | DROP_DOWN | 必填；内部处理说明、可对外回复草稿 |
| `knowledge_code` | 引用知识编号 | SINGLE_LINE_TEXT | 选填 |

验收样例：对 TKT-DEMO-001 记录排查及解决结果，保留处理人和日期。

#### 知识条目 `knowledge`

| 字段代码 | 中文名称 | 类型 | 约束或选项 |
| --- | --- | --- | --- |
| `knowledge_code` | 知识编号 | SINGLE_LINE_TEXT | 必填；唯一 |
| `title` | 知识标题 | SINGLE_LINE_TEXT | 必填 |
| `category` | 知识分类 | DROP_DOWN | 必填；操作指引、故障处理、常见问题、产品说明 |
| `product_label` | 适用产品 | SINGLE_LINE_TEXT | 选填 |
| `version_label` | 适用版本 | SINGLE_LINE_TEXT | 选填 |
| `symptoms` | 适用现象 | MULTI_LINE_TEXT | 选填 |
| `solution` | 处理方法 | MULTI_LINE_TEXT | 选填 |
| `knowledge_state` | 维护状态 | DROP_DOWN | 必填；草稿、有效、待复核、停用 |
| `owner` | 负责人 | USER_SELECT | 选填 |
| `review_date` | 最近复核日 | DATE | 选填 |
| `source_ticket_no` | 来源工单编号 | SINGLE_LINE_TEXT | 选填 |

验收样例：建立 KB-DEMO-001 登录排查指引，并将编号填回工单。

关联关系由人工核对，原生文本字段不执行参照完整性检查。

- `tickets.service_account_code` 引用 `service_accounts.service_account_code`。
- `responses.ticket_no` 引用 `tickets.ticket_no`。
- `tickets.knowledge_code` 引用 `knowledge.knowledge_code`。

系统验收：

1. 创建 SA-DEMO-001 和 TKT-DEMO-001。
2. 记录处理过程，建立 KB-DEMO-001，再将工单登记为已解决。
3. 按工单编号查出全部处理记录，核对引用知识。

### Steward · 固定资产

管理资产卡片、领用归还、维修和盘点事实。

#### 资产台账 `assets`

| 字段代码 | 中文名称 | 类型 | 约束或选项 |
| --- | --- | --- | --- |
| `asset_code` | 资产编号 | SINGLE_LINE_TEXT | 必填；唯一 |
| `asset_name` | 资产名称 | SINGLE_LINE_TEXT | 必填 |
| `category` | 资产类别 | DROP_DOWN | 必填；电脑、办公设备、家具、工具、其他 |
| `model` | 型号规格 | SINGLE_LINE_TEXT | 选填 |
| `serial_no` | 序列号 | SINGLE_LINE_TEXT | 选填 |
| `acquired_date` | 购置日期 | DATE | 选填 |
| `purchase_amount` | 购置金额 | NUMBER | 0–999999999，显示 2 位小数 |
| `currency` | 币种 | DROP_DOWN | 必填；CNY |
| `location` | 存放地点 | SINGLE_LINE_TEXT | 选填 |
| `asset_state` | 资产状态 | DROP_DOWN | 必填；闲置、使用中、维修中、报废 |
| `custodian` | 保管人 | USER_SELECT | 选填 |
| `notes` | 备注 | MULTI_LINE_TEXT | 选填 |

验收样例：建立 AST-DEMO-001 样板笔记本，状态闲置。

#### 领用归还 `assignments`

| 字段代码 | 中文名称 | 类型 | 约束或选项 |
| --- | --- | --- | --- |
| `assignment_no` | 领用归还编号 | SINGLE_LINE_TEXT | 必填；唯一 |
| `asset_code` | 资产编号 | SINGLE_LINE_TEXT | 必填 |
| `action_type` | 动作类型 | DROP_DOWN | 必填；领用、归还、移交 |
| `action_date` | 发生日期 | DATE | 必填 |
| `user` | 领用或归还人 | USER_SELECT | 选填 |
| `from_location` | 原地点 | SINGLE_LINE_TEXT | 选填 |
| `to_location` | 目标地点 | SINGLE_LINE_TEXT | 选填 |
| `expected_return_date` | 预计归还日 | DATE | 选填 |
| `condition_label` | 资产状况 | DROP_DOWN | 必填；完好、一般、需维修 |
| `record_state` | 登记状态 | DROP_DOWN | 必填；草稿、已完成登记、作废 |
| `handover_note` | 交接说明 | MULTI_LINE_TEXT | 选填 |

验收样例：分别登记 AST-DEMO-001 的领用与归还，使用不同业务编号。

#### 资产维修 `repairs`

| 字段代码 | 中文名称 | 类型 | 约束或选项 |
| --- | --- | --- | --- |
| `repair_no` | 维修编号 | SINGLE_LINE_TEXT | 必填；唯一 |
| `asset_code` | 资产编号 | SINGLE_LINE_TEXT | 必填 |
| `reported_date` | 报修日期 | DATE | 必填 |
| `fault` | 故障描述 | MULTI_LINE_TEXT | 选填 |
| `repair_vendor` | 维修单位 | SINGLE_LINE_TEXT | 选填 |
| `repair_cost` | 维修费用 | NUMBER | 0–999999999，显示 2 位小数 |
| `currency` | 币种 | DROP_DOWN | 必填；CNY |
| `sent_date` | 送修日 | DATE | 选填 |
| `returned_date` | 修复返回日 | DATE | 选填 |
| `repair_state` | 维修状态 | DROP_DOWN | 必填；报修、处理中、待验收、已完成、取消 |
| `owner` | 负责人 | USER_SELECT | 选填 |
| `result` | 维修结果 | MULTI_LINE_TEXT | 选填 |

验收样例：登记 REP-DEMO-001，维修费用 200 CNY，完成后记录返回日。

#### 资产盘点 `stocktakes`

| 字段代码 | 中文名称 | 类型 | 约束或选项 |
| --- | --- | --- | --- |
| `stocktake_no` | 盘点记录编号 | SINGLE_LINE_TEXT | 必填；唯一 |
| `asset_code` | 资产编号 | SINGLE_LINE_TEXT | 必填 |
| `campaign_code` | 盘点批次 | SINGLE_LINE_TEXT | 必填 |
| `stocktake_date` | 盘点日期 | DATE | 必填 |
| `expected_location` | 账面地点 | SINGLE_LINE_TEXT | 选填 |
| `actual_location` | 实物地点 | SINGLE_LINE_TEXT | 选填 |
| `result` | 盘点结果 | DROP_DOWN | 必填；相符、盘盈、盘亏、地点不符、状况异常 |
| `condition_label` | 实物状况 | DROP_DOWN | 必填；完好、一般、损坏、未找到 |
| `checker` | 盘点人 | USER_SELECT | 选填 |
| `difference_reason` | 差异说明 | MULTI_LINE_TEXT | 选填 |
| `followup_state` | 差异处理 | DROP_DOWN | 必填；无需处理、待处理、处理中、已处理 |

验收样例：盘点 AST-DEMO-001，结果相符，保留账面与实物地点。

关联关系由人工核对，原生文本字段不执行参照完整性检查。

- `assignments.asset_code` 引用 `assets.asset_code`。
- `repairs.asset_code` 引用 `assets.asset_code`。
- `stocktakes.asset_code` 引用 `assets.asset_code`。

系统验收：

1. 建立 AST-DEMO-001，登记一次领用和一次归还。
2. 记录 REP-DEMO-001 维修，再建立盘点记录。
3. 核对同一资产的三类历史记录，不自动改写资产状态。

### Steward · 设备维保

跟踪设备保养安排、日常点检与故障维修。

#### 设备台账 `equipment`

| 字段代码 | 中文名称 | 类型 | 约束或选项 |
| --- | --- | --- | --- |
| `equipment_code` | 设备编号 | SINGLE_LINE_TEXT | 必填；唯一 |
| `equipment_name` | 设备名称 | SINGLE_LINE_TEXT | 必填 |
| `model` | 型号 | SINGLE_LINE_TEXT | 选填 |
| `manufacturer` | 制造商 | SINGLE_LINE_TEXT | 选填 |
| `serial_no` | 出厂编号 | SINGLE_LINE_TEXT | 选填 |
| `location` | 安装位置 | SINGLE_LINE_TEXT | 选填 |
| `commissioned_date` | 投用日期 | DATE | 选填 |
| `equipment_state` | 设备状态 | DROP_DOWN | 必填；运行、停机、检修、退役 |
| `owner` | 负责人 | USER_SELECT | 选填 |
| `warranty_until` | 保修截止日 | DATE | 选填 |
| `specification` | 设备参数 | MULTI_LINE_TEXT | 选填 |

验收样例：建立 EQ-DEMO-001 样板包装机，状态运行。

#### 保养计划 `plans`

| 字段代码 | 中文名称 | 类型 | 约束或选项 |
| --- | --- | --- | --- |
| `plan_no` | 保养计划编号 | SINGLE_LINE_TEXT | 必填；唯一 |
| `equipment_code` | 设备编号 | SINGLE_LINE_TEXT | 必填 |
| `plan_title` | 保养项目 | SINGLE_LINE_TEXT | 必填 |
| `cycle_type` | 周期类型 | DROP_DOWN | 必填；每日、每周、每月、每季、每年、一次性 |
| `planned_date` | 计划执行日 | DATE | 选填 |
| `last_done_date` | 最近完成日 | DATE | 选填 |
| `next_due_date` | 下次到期日 | DATE | 选填 |
| `technician` | 执行负责人 | USER_SELECT | 选填 |
| `plan_state` | 计划状态 | DROP_DOWN | 必填；待执行、执行中、已完成、延期、取消 |
| `work_content` | 保养内容 | MULTI_LINE_TEXT | 选填 |
| `safety_note` | 作业注意事项 | MULTI_LINE_TEXT | 选填 |

验收样例：建立 PM-DEMO-001 月度保养，填计划日和下次到期日。

#### 点检记录 `inspections`

| 字段代码 | 中文名称 | 类型 | 约束或选项 |
| --- | --- | --- | --- |
| `inspection_no` | 点检编号 | SINGLE_LINE_TEXT | 必填；唯一 |
| `equipment_code` | 设备编号 | SINGLE_LINE_TEXT | 必填 |
| `inspection_date` | 点检日期 | DATE | 必填 |
| `inspector` | 点检人 | USER_SELECT | 选填 |
| `inspection_item` | 点检项目 | SINGLE_LINE_TEXT | 必填 |
| `measured_value` | 观测值及单位 | SINGLE_LINE_TEXT | 选填 |
| `standard` | 合格标准 | SINGLE_LINE_TEXT | 选填 |
| `result` | 点检结果 | DROP_DOWN | 必填；正常、异常、停机检查 |
| `abnormality` | 异常描述 | MULTI_LINE_TEXT | 选填 |
| `repair_no` | 维修工单编号 | SINGLE_LINE_TEXT | 选填 |
| `followup_state` | 跟进状态 | DROP_DOWN | 必填；无需跟进、待处理、处理中、已完成 |

验收样例：点检发现异常噪音，关联维修工单 MW-DEMO-001。

#### 维修工单 `work_orders`

| 字段代码 | 中文名称 | 类型 | 约束或选项 |
| --- | --- | --- | --- |
| `repair_no` | 维修工单编号 | SINGLE_LINE_TEXT | 必填；唯一 |
| `equipment_code` | 设备编号 | SINGLE_LINE_TEXT | 必填 |
| `source_inspection_no` | 来源点检编号 | SINGLE_LINE_TEXT | 选填 |
| `reported_date` | 报修日期 | DATE | 必填 |
| `severity` | 故障等级 | DROP_DOWN | 必填；一般、影响生产、停机 |
| `fault` | 故障描述 | MULTI_LINE_TEXT | 选填 |
| `repair_work` | 维修内容 | MULTI_LINE_TEXT | 选填 |
| `completed_date` | 维修完成日 | DATE | 选填 |
| `downtime_hours` | 停机小时 | NUMBER | 0–999999999，显示 2 位小数 |
| `repair_cost` | 维修费用 | NUMBER | 0–999999999，显示 2 位小数 |
| `currency` | 币种 | DROP_DOWN | 必填；CNY |
| `repair_state` | 维修状态 | DROP_DOWN | 必填；待处理、维修中、待试机、已完成、取消 |
| `technician` | 维修负责人 | USER_SELECT | 选填 |

验收样例：维修 MW-DEMO-001，记录停机 2 小时，试机后登记已完成。

关联关系由人工核对，原生文本字段不执行参照完整性检查。

- `plans.equipment_code` 引用 `equipment.equipment_code`。
- `inspections.equipment_code` 引用 `equipment.equipment_code`。
- `work_orders.equipment_code` 引用 `equipment.equipment_code`。
- `inspections.repair_no` 引用 `work_orders.repair_no`。

系统验收：

1. 创建 EQ-DEMO-001 与 PM-DEMO-001。
2. 登记异常点检，并建立 MW-DEMO-001。
3. 完成维修并记录试机结果，再人工更新保养完成情况。

### Steward · 质量管理

保留检验、不合格和纠正验证记录，追溯供应商质量。

#### 检验任务 `inspections`

| 字段代码 | 中文名称 | 类型 | 约束或选项 |
| --- | --- | --- | --- |
| `inspection_no` | 检验编号 | SINGLE_LINE_TEXT | 必填；唯一 |
| `item_code` | 物料或产品编号 | SINGLE_LINE_TEXT | 必填 |
| `item_name` | 物料或产品名称 | SINGLE_LINE_TEXT | 必填 |
| `batch_no` | 批次编号 | SINGLE_LINE_TEXT | 选填 |
| `supplier_code` | 供应商质量编号 | SINGLE_LINE_TEXT | 选填 |
| `inspection_type` | 检验类型 | DROP_DOWN | 必填；来料、过程、成品、复检 |
| `inspection_date` | 检验日期 | DATE | 必填 |
| `sample_qty` | 抽样数量 | NUMBER | 0–999999999，显示 0 位小数 |
| `defect_qty` | 不合格数量 | NUMBER | 0–999999999，显示 0 位小数 |
| `result` | 检验结论 | DROP_DOWN | 必填；待检、合格、不合格、让步接收 |
| `inspector` | 检验人 | USER_SELECT | 选填 |
| `criteria` | 检验依据 | MULTI_LINE_TEXT | 选填 |
| `findings` | 检验发现 | MULTI_LINE_TEXT | 选填 |

验收样例：检验 QI-DEMO-001，抽样 20 件，不合格 2 件，结论不合格。

#### 不合格记录 `nonconformities`

| 字段代码 | 中文名称 | 类型 | 约束或选项 |
| --- | --- | --- | --- |
| `nc_no` | 不合格编号 | SINGLE_LINE_TEXT | 必填；唯一 |
| `inspection_no` | 来源检验编号 | SINGLE_LINE_TEXT | 必填 |
| `supplier_code` | 供应商质量编号 | SINGLE_LINE_TEXT | 选填 |
| `item_code` | 物料或产品编号 | SINGLE_LINE_TEXT | 选填 |
| `batch_no` | 批次编号 | SINGLE_LINE_TEXT | 选填 |
| `severity` | 不合格等级 | DROP_DOWN | 必填；轻微、主要、严重 |
| `description` | 不合格描述 | MULTI_LINE_TEXT | 选填 |
| `affected_qty` | 影响数量 | NUMBER | 0–999999999，显示 0 位小数 |
| `disposition` | 处置方式 | DROP_DOWN | 必填；隔离、返工、退货、报废、让步接收、待定 |
| `nc_state` | 处理状态 | DROP_DOWN | 必填；新建、处置中、待验证、已关闭 |
| `owner` | 负责人 | USER_SELECT | 选填 |
| `target_date` | 目标处理日 | DATE | 选填 |

验收样例：建立 NC-DEMO-001，来源 QI-DEMO-001，隔离 2 件并登记原因。

#### 纠正措施 `corrective_actions`

| 字段代码 | 中文名称 | 类型 | 约束或选项 |
| --- | --- | --- | --- |
| `action_no` | 措施编号 | SINGLE_LINE_TEXT | 必填；唯一 |
| `nc_no` | 不合格编号 | SINGLE_LINE_TEXT | 必填 |
| `root_cause` | 原因分析 | MULTI_LINE_TEXT | 选填 |
| `containment` | 临时措施 | MULTI_LINE_TEXT | 选填 |
| `corrective_action` | 纠正措施 | MULTI_LINE_TEXT | 选填 |
| `owner` | 负责人 | USER_SELECT | 选填 |
| `due_date` | 措施期限 | DATE | 选填 |
| `completed_date` | 完成日期 | DATE | 选填 |
| `verified_date` | 验证日期 | DATE | 选填 |
| `verification_result` | 有效性验证 | DROP_DOWN | 必填；未验证、有效、无效、继续观察 |
| `action_state` | 措施状态 | DROP_DOWN | 必填；拟定、执行中、待验证、已关闭 |
| `evidence` | 验证证据说明 | MULTI_LINE_TEXT | 选填 |

验收样例：登记 CA-DEMO-001，更换治具后复检，验证有效并关闭。

#### 供应商质量 `supplier_quality`

| 字段代码 | 中文名称 | 类型 | 约束或选项 |
| --- | --- | --- | --- |
| `supplier_code` | 供应商质量编号 | SINGLE_LINE_TEXT | 必填；唯一 |
| `supplier_name` | 供应商名称 | SINGLE_LINE_TEXT | 必填 |
| `supplied_items` | 供应物料范围 | SINGLE_LINE_TEXT | 选填 |
| `quality_level` | 质量等级 | DROP_DOWN | 必填；待评估、合格、重点关注、暂停合作 |
| `assessment_date` | 评估日期 | DATE | 选填 |
| `score` | 质量评分 | NUMBER | 0–100，显示 0 位小数 |
| `received_batches` | 期间来料批次 | NUMBER | 0–999999999，显示 0 位小数 |
| `failed_batches` | 期间不合格批次 | NUMBER | 0–999999999，显示 0 位小数 |
| `next_review_date` | 下次复评日 | DATE | 选填 |
| `owner` | 负责人 | USER_SELECT | 选填 |
| `assessment_note` | 评价说明 | MULTI_LINE_TEXT | 选填 |
| `improvement_request` | 改善要求 | MULTI_LINE_TEXT | 选填 |

验收样例：建立 SQ-DEMO-001 虚构供应商，记录评分及复评日期。

关联关系由人工核对，原生文本字段不执行参照完整性检查。

- `inspections.supplier_code` 引用 `supplier_quality.supplier_code`。
- `nonconformities.inspection_no` 引用 `inspections.inspection_no`。
- `nonconformities.supplier_code` 引用 `supplier_quality.supplier_code`。
- `corrective_actions.nc_no` 引用 `nonconformities.nc_no`。

系统验收：

1. 建立 SQ-DEMO-001 和 QI-DEMO-001，抽样 20 件、不合格 2 件。
2. 登记 NC-DEMO-001，再建立 CA-DEMO-001 并验证有效。
3. 按供应商和检验编号追溯记录；不自动更新任何库存。

### Steward · 入离职交接

使用虚构人员演示入职、异动和离职交接任务。

#### 人员档案 `people`

| 字段代码 | 中文名称 | 类型 | 约束或选项 |
| --- | --- | --- | --- |
| `person_code` | 人员编号 | SINGLE_LINE_TEXT | 必填；唯一 |
| `display_name` | 虚构姓名 | SINGLE_LINE_TEXT | 必填 |
| `department` | 部门 | SINGLE_LINE_TEXT | 选填 |
| `position` | 岗位 | SINGLE_LINE_TEXT | 选填 |
| `manager_label` | 直属主管称呼 | SINGLE_LINE_TEXT | 选填 |
| `join_date` | 入职日期 | DATE | 选填 |
| `leave_date` | 离职日期 | DATE | 选填 |
| `employment_type` | 人员类型 | DROP_DOWN | 必填；正式、实习、外包、其他 |
| `person_state` | 人员状态 | DROP_DOWN | 必填；待入职、在职、离职交接中、已离职 |
| `hr_owner` | 人事经办人 | USER_SELECT | 选填 |
| `work_location` | 工作地点 | SINGLE_LINE_TEXT | 选填 |
| `scope_note` | 仅合成样板说明 | MULTI_LINE_TEXT | 选填 |

验收样例：新增 P-DEMO-001“样板员工甲”，不填真实身份和薪酬信息。

#### 入职任务 `onboarding_tasks`

| 字段代码 | 中文名称 | 类型 | 约束或选项 |
| --- | --- | --- | --- |
| `task_no` | 入职任务编号 | SINGLE_LINE_TEXT | 必填；唯一 |
| `person_code` | 人员编号 | SINGLE_LINE_TEXT | 必填 |
| `task_title` | 任务名称 | SINGLE_LINE_TEXT | 必填 |
| `task_category` | 任务分类 | DROP_DOWN | 必填；资料准备、设备、账号、培训、部门交接、其他 |
| `department` | 责任部门 | SINGLE_LINE_TEXT | 选填 |
| `owner` | 负责人 | USER_SELECT | 选填 |
| `due_date` | 截止日期 | DATE | 选填 |
| `completed_date` | 完成日期 | DATE | 选填 |
| `task_state` | 任务状态 | DROP_DOWN | 必填；待办、进行中、已完成、不适用 |
| `requirements` | 任务要求 | MULTI_LINE_TEXT | 选填 |
| `result` | 完成说明 | MULTI_LINE_TEXT | 选填 |

验收样例：为 P-DEMO-001 建立设备领取和入职培训任务，分别登记完成。

#### 人员异动 `transfers`

| 字段代码 | 中文名称 | 类型 | 约束或选项 |
| --- | --- | --- | --- |
| `transfer_no` | 异动编号 | SINGLE_LINE_TEXT | 必填；唯一 |
| `person_code` | 人员编号 | SINGLE_LINE_TEXT | 必填 |
| `transfer_type` | 异动类型 | DROP_DOWN | 必填；部门调整、岗位调整、工作地点调整、其他 |
| `effective_date` | 生效日期 | DATE | 必填 |
| `from_department` | 原部门 | SINGLE_LINE_TEXT | 选填 |
| `to_department` | 新部门 | SINGLE_LINE_TEXT | 选填 |
| `from_position` | 原岗位 | SINGLE_LINE_TEXT | 选填 |
| `to_position` | 新岗位 | SINGLE_LINE_TEXT | 选填 |
| `record_state` | 登记状态 | DROP_DOWN | 必填；拟定、已确认登记、撤回 |
| `owner` | 负责人 | USER_SELECT | 选填 |
| `reason` | 调整说明 | MULTI_LINE_TEXT | 选填 |
| `handover` | 交接要求 | MULTI_LINE_TEXT | 选填 |

验收样例：登记 TR-DEMO-001，从样板实施组转入样板支持组，仅人工登记。

#### 离职交接 `offboarding`

| 字段代码 | 中文名称 | 类型 | 约束或选项 |
| --- | --- | --- | --- |
| `handover_no` | 交接编号 | SINGLE_LINE_TEXT | 必填；唯一 |
| `person_code` | 人员编号 | SINGLE_LINE_TEXT | 必填 |
| `handover_item` | 交接事项 | SINGLE_LINE_TEXT | 必填 |
| `category` | 事项分类 | DROP_DOWN | 必填；工作、资产、账号、文档、其他 |
| `receiver_label` | 接收人称呼 | SINGLE_LINE_TEXT | 选填 |
| `due_date` | 应完成日期 | DATE | 选填 |
| `completed_date` | 实际完成日期 | DATE | 选填 |
| `handover_state` | 交接状态 | DROP_DOWN | 必填；待交接、交接中、已完成、不适用 |
| `owner` | 负责人 | USER_SELECT | 选填 |
| `content` | 交接内容 | MULTI_LINE_TEXT | 选填 |
| `confirmation` | 接收确认说明 | MULTI_LINE_TEXT | 选填 |

验收样例：登记 P-DEMO-001 的设备和文档交接，核对完成日期，不执行真实账号变更。

关联关系由人工核对，原生文本字段不执行参照完整性检查。

- `onboarding_tasks.person_code` 引用 `people.person_code`。
- `transfers.person_code` 引用 `people.person_code`。
- `offboarding.person_code` 引用 `people.person_code`。

系统验收：

1. 使用虚构人员 P-DEMO-001 建档并完成两项入职任务。
2. 登记 TR-DEMO-001，再记录设备与文档离职交接。
3. 按人员编号查到全部任务；不会修改真实人员账号或权限。

### Steward · 费用报销

登记费用预算、报销明细和支付事实，不执行付款。

#### 费用申请 `requests`

| 字段代码 | 中文名称 | 类型 | 约束或选项 |
| --- | --- | --- | --- |
| `request_no` | 费用申请编号 | SINGLE_LINE_TEXT | 必填；唯一 |
| `subject` | 申请主题 | SINGLE_LINE_TEXT | 必填 |
| `applicant` | 申请人 | USER_SELECT | 选填 |
| `department` | 费用部门 | SINGLE_LINE_TEXT | 选填 |
| `request_date` | 申请日期 | DATE | 必填 |
| `category` | 费用类别 | DROP_DOWN | 必填；办公、业务招待、交通、培训、其他 |
| `requested_amount` | 申请金额 | NUMBER | 0–999999999，显示 2 位小数 |
| `currency` | 币种 | DROP_DOWN | 必填；CNY |
| `expected_date` | 预计发生日 | DATE | 选填 |
| `request_state` | 登记状态 | DROP_DOWN | 必填；草稿、待核对、已确认登记、退回、取消 |
| `purpose` | 费用用途 | MULTI_LINE_TEXT | 选填 |
| `project_label` | 关联项目说明 | SINGLE_LINE_TEXT | 选填 |

验收样例：建立 ER-DEMO-001，申请办公费用预算 1000 CNY。

#### 报销单 `claims`

| 字段代码 | 中文名称 | 类型 | 约束或选项 |
| --- | --- | --- | --- |
| `claim_no` | 报销编号 | SINGLE_LINE_TEXT | 必填；唯一 |
| `request_no` | 费用申请编号 | SINGLE_LINE_TEXT | 必填 |
| `subject` | 报销主题 | SINGLE_LINE_TEXT | 必填 |
| `claimant` | 报销人 | USER_SELECT | 选填 |
| `claim_date` | 报销日期 | DATE | 必填 |
| `claimed_amount` | 报销总额 | NUMBER | 0–999999999，显示 2 位小数 |
| `currency` | 币种 | DROP_DOWN | 必填；CNY |
| `receipt_count` | 凭证张数 | NUMBER | 0–999999999，显示 0 位小数 |
| `claim_state` | 登记状态 | DROP_DOWN | 必填；草稿、待核对、已确认登记、退回、已支付登记 |
| `department` | 费用部门 | SINGLE_LINE_TEXT | 选填 |
| `review_note` | 核对说明 | MULTI_LINE_TEXT | 选填 |
| `notes` | 备注 | MULTI_LINE_TEXT | 选填 |

验收样例：建立 CL-DEMO-001，报销总额 800 CNY，对应两笔明细。

#### 费用明细 `items`

| 字段代码 | 中文名称 | 类型 | 约束或选项 |
| --- | --- | --- | --- |
| `item_no` | 明细编号 | SINGLE_LINE_TEXT | 必填；唯一 |
| `claim_no` | 报销编号 | SINGLE_LINE_TEXT | 必填 |
| `expense_date` | 费用发生日期 | DATE | 必填 |
| `category` | 费用类别 | DROP_DOWN | 必填；办公、业务招待、交通、培训、其他 |
| `merchant_label` | 虚构商户名称 | SINGLE_LINE_TEXT | 选填 |
| `description` | 费用说明 | SINGLE_LINE_TEXT | 必填 |
| `net_amount` | 未税金额 | NUMBER | 0–999999999，显示 2 位小数 |
| `tax_amount` | 税额 | NUMBER | 0–999999999，显示 2 位小数 |
| `gross_amount` | 含税金额 | NUMBER | 0–999999999，显示 2 位小数 |
| `currency` | 币种 | DROP_DOWN | 必填；CNY |
| `receipt_no` | 虚构凭证编号 | SINGLE_LINE_TEXT | 选填 |
| `receipt_state` | 凭证核对 | DROP_DOWN | 必填；待核对、已核对、需补充 |
| `owner` | 负责人 | USER_SELECT | 选填 |

验收样例：建立两笔费用明细，含税金额分别 300 和 500 CNY，合计 800。

#### 支付登记 `payments`

| 字段代码 | 中文名称 | 类型 | 约束或选项 |
| --- | --- | --- | --- |
| `payment_no` | 支付登记编号 | SINGLE_LINE_TEXT | 必填；唯一 |
| `claim_no` | 报销编号 | SINGLE_LINE_TEXT | 必填 |
| `payment_date` | 支付发生日期 | DATE | 选填 |
| `paid_amount` | 已支付金额 | NUMBER | 0–999999999，显示 2 位小数 |
| `currency` | 币种 | DROP_DOWN | 必填；CNY |
| `payment_method` | 支付方式说明 | DROP_DOWN | 必填；银行转账登记、备用金登记、其他登记 |
| `reference_label` | 虚构支付参考号 | SINGLE_LINE_TEXT | 选填 |
| `record_state` | 登记状态 | DROP_DOWN | 必填；待登记、已核对登记、作废 |
| `registrar` | 登记人 | USER_SELECT | 选填 |
| `payee_label` | 虚构收款人称呼 | SINGLE_LINE_TEXT | 选填 |
| `reconciliation` | 对账说明 | MULTI_LINE_TEXT | 选填 |
| `notes` | 备注 | MULTI_LINE_TEXT | 选填 |

验收样例：登记 PAY-DEMO-001，金额 800 CNY，仅登记虚构付款事实，不发起支付。

关联关系由人工核对，原生文本字段不执行参照完整性检查。

- `claims.request_no` 引用 `requests.request_no`。
- `items.claim_no` 引用 `claims.claim_no`。
- `payments.claim_no` 引用 `claims.claim_no`。

系统验收：

1. 申请 ER-DEMO-001 预算 1000 CNY。
2. 建立 CL-DEMO-001 和 300、500 CNY 两笔费用，人工核对合计 800。
3. 登记 PAY-DEMO-001 为 800 CNY，核对报销余额为零；不执行真实支付。

### Steward · 出差管理

安排出差行程、借款和结算登记，不连接预订或支付渠道。

#### 出差申请 `requests`

| 字段代码 | 中文名称 | 类型 | 约束或选项 |
| --- | --- | --- | --- |
| `trip_no` | 出差编号 | SINGLE_LINE_TEXT | 必填；唯一 |
| `subject` | 出差主题 | SINGLE_LINE_TEXT | 必填 |
| `traveler` | 出差人 | USER_SELECT | 选填 |
| `department` | 所属部门 | SINGLE_LINE_TEXT | 选填 |
| `destination` | 目的地 | SINGLE_LINE_TEXT | 必填 |
| `start_date` | 出发日期 | DATE | 必填 |
| `end_date` | 返回日期 | DATE | 必填 |
| `budget_amount` | 预算金额 | NUMBER | 0–999999999，显示 2 位小数 |
| `currency` | 币种 | DROP_DOWN | 必填；CNY |
| `trip_state` | 登记状态 | DROP_DOWN | 必填；草稿、待核对、已确认登记、出差中、已结束、取消 |
| `purpose` | 出差目的 | MULTI_LINE_TEXT | 选填 |
| `project_label` | 关联项目说明 | SINGLE_LINE_TEXT | 选填 |

验收样例：建立 TRIP-DEMO-001，出差目的地样板城市，预算 2000 CNY。

#### 行程安排 `itineraries`

| 字段代码 | 中文名称 | 类型 | 约束或选项 |
| --- | --- | --- | --- |
| `itinerary_no` | 行程编号 | SINGLE_LINE_TEXT | 必填；唯一 |
| `trip_no` | 出差编号 | SINGLE_LINE_TEXT | 必填 |
| `travel_date` | 行程日期 | DATE | 必填 |
| `segment_type` | 行程类型 | DROP_DOWN | 必填；交通、住宿、拜访、会议、其他 |
| `from_location` | 出发地点 | SINGLE_LINE_TEXT | 选填 |
| `to_location` | 到达地点 | SINGLE_LINE_TEXT | 选填 |
| `schedule_label` | 时间安排 | SINGLE_LINE_TEXT | 选填 |
| `provider_label` | 虚构服务方 | SINGLE_LINE_TEXT | 选填 |
| `planned_cost` | 预计费用 | NUMBER | 0–999999999，显示 2 位小数 |
| `currency` | 币种 | DROP_DOWN | 必填；CNY |
| `itinerary_state` | 行程状态 | DROP_DOWN | 必填；计划、已确认登记、已完成、取消 |
| `owner` | 负责人 | USER_SELECT | 选填 |
| `details` | 行程说明 | MULTI_LINE_TEXT | 选填 |

验收样例：登记往返交通和客户拜访，均关联 TRIP-DEMO-001。

#### 差旅借款 `advances`

| 字段代码 | 中文名称 | 类型 | 约束或选项 |
| --- | --- | --- | --- |
| `advance_no` | 借款编号 | SINGLE_LINE_TEXT | 必填；唯一 |
| `trip_no` | 出差编号 | SINGLE_LINE_TEXT | 必填 |
| `borrower` | 借款人 | USER_SELECT | 选填 |
| `request_date` | 借款申请日期 | DATE | 必填 |
| `advance_amount` | 借款金额 | NUMBER | 0–999999999，显示 2 位小数 |
| `currency` | 币种 | DROP_DOWN | 必填；CNY |
| `paid_date` | 发放登记日 | DATE | 选填 |
| `due_date` | 应结算日 | DATE | 选填 |
| `advance_state` | 登记状态 | DROP_DOWN | 必填；申请、已发放登记、部分结算、已结清、取消 |
| `reference_label` | 虚构发放参考号 | SINGLE_LINE_TEXT | 选填 |
| `purpose` | 借款用途 | MULTI_LINE_TEXT | 选填 |
| `notes` | 备注 | MULTI_LINE_TEXT | 选填 |

验收样例：登记 ADV-DEMO-001，借款 1500 CNY，模拟已发放登记。

#### 差旅结算 `settlements`

| 字段代码 | 中文名称 | 类型 | 约束或选项 |
| --- | --- | --- | --- |
| `settlement_no` | 结算编号 | SINGLE_LINE_TEXT | 必填；唯一 |
| `trip_no` | 出差编号 | SINGLE_LINE_TEXT | 必填 |
| `advance_no` | 借款编号 | SINGLE_LINE_TEXT | 选填 |
| `settlement_date` | 结算日期 | DATE | 必填 |
| `actual_expense` | 实际费用 | NUMBER | 0–999999999，显示 2 位小数 |
| `advance_amount` | 抵扣借款 | NUMBER | 0–999999999，显示 2 位小数 |
| `reimbursement_due` | 应补报销金额 | NUMBER | 0–999999999，显示 2 位小数 |
| `refund_due` | 应退借款金额 | NUMBER | 0–999999999，显示 2 位小数 |
| `currency` | 币种 | DROP_DOWN | 必填；CNY |
| `settlement_state` | 登记状态 | DROP_DOWN | 必填；草稿、待核对、已核对、已结清登记 |
| `owner` | 负责人 | USER_SELECT | 选填 |
| `details` | 费用与差额说明 | MULTI_LINE_TEXT | 选填 |

验收样例：登记 TS-DEMO-001，实际费用 1800，借款 1500，应补报销 300 CNY。

关联关系由人工核对，原生文本字段不执行参照完整性检查。

- `itineraries.trip_no` 引用 `requests.trip_no`。
- `advances.trip_no` 引用 `requests.trip_no`。
- `settlements.trip_no` 引用 `requests.trip_no`。
- `settlements.advance_no` 引用 `advances.advance_no`。

系统验收：

1. 建立 TRIP-DEMO-001 和两条行程。
2. 登记 ADV-DEMO-001 借款 1500 CNY。
3. 结算实际费用 1800 CNY，人工核对应补 300 CNY，不执行预订或付款。

### Steward · 培训管理

管理课程、培训排期、报名和学习结果。

#### 课程 `courses`

| 字段代码 | 中文名称 | 类型 | 约束或选项 |
| --- | --- | --- | --- |
| `course_code` | 课程编号 | SINGLE_LINE_TEXT | 必填；唯一 |
| `course_name` | 课程名称 | SINGLE_LINE_TEXT | 必填 |
| `category` | 课程类别 | DROP_DOWN | 必填；入职、业务、技术、合规、管理、其他 |
| `instructor_label` | 讲师称呼 | SINGLE_LINE_TEXT | 选填 |
| `duration_hours` | 标准学时 | NUMBER | 0–999999999，显示 1 位小数 |
| `delivery_mode` | 授课方式 | DROP_DOWN | 必填；现场、线上、自学、混合 |
| `target_audience` | 适用对象 | SINGLE_LINE_TEXT | 选填 |
| `course_state` | 课程状态 | DROP_DOWN | 必填；筹备、有效、暂停、停用 |
| `owner` | 负责人 | USER_SELECT | 选填 |
| `updated_date` | 内容更新日期 | DATE | 选填 |
| `objectives` | 课程目标 | MULTI_LINE_TEXT | 选填 |
| `outline` | 课程大纲 | MULTI_LINE_TEXT | 选填 |

验收样例：建立 COURSE-DEMO-001“样板操作入门”，标准学时 2。

#### 培训计划 `plans`

| 字段代码 | 中文名称 | 类型 | 约束或选项 |
| --- | --- | --- | --- |
| `plan_no` | 培训计划编号 | SINGLE_LINE_TEXT | 必填；唯一 |
| `course_code` | 课程编号 | SINGLE_LINE_TEXT | 必填 |
| `plan_name` | 培训名称 | SINGLE_LINE_TEXT | 必填 |
| `training_date` | 培训日期 | DATE | 必填 |
| `time_label` | 时间安排 | SINGLE_LINE_TEXT | 选填 |
| `location` | 培训地点或线上说明 | SINGLE_LINE_TEXT | 选填 |
| `capacity` | 计划人数 | NUMBER | 0–999999999，显示 0 位小数 |
| `instructor_label` | 讲师称呼 | SINGLE_LINE_TEXT | 选填 |
| `plan_state` | 计划状态 | DROP_DOWN | 必填；拟定、开放报名、报名结束、已完成、取消 |
| `owner` | 负责人 | USER_SELECT | 选填 |
| `requirements` | 参加要求 | MULTI_LINE_TEXT | 选填 |
| `registration_deadline` | 报名截止日 | DATE | 选填 |

验收样例：建立 TP-DEMO-001，计划 10 人，状态开放报名。

#### 培训报名 `registrations`

| 字段代码 | 中文名称 | 类型 | 约束或选项 |
| --- | --- | --- | --- |
| `registration_no` | 报名编号 | SINGLE_LINE_TEXT | 必填；唯一 |
| `plan_no` | 培训计划编号 | SINGLE_LINE_TEXT | 必填 |
| `participant_code` | 虚构学员编号 | SINGLE_LINE_TEXT | 必填 |
| `participant_name` | 虚构学员姓名 | SINGLE_LINE_TEXT | 必填 |
| `department` | 所属部门 | SINGLE_LINE_TEXT | 选填 |
| `registration_date` | 报名日期 | DATE | 必填 |
| `registration_state` | 报名状态 | DROP_DOWN | 必填；待确认、已确认、候补、取消 |
| `registrar` | 登记人 | USER_SELECT | 选填 |
| `role_label` | 岗位说明 | SINGLE_LINE_TEXT | 选填 |
| `learning_need` | 学习需求 | MULTI_LINE_TEXT | 选填 |
| `notes` | 备注 | MULTI_LINE_TEXT | 选填 |

验收样例：为 TP-DEMO-001 登记虚构学员 LEARNER-DEMO-001。

#### 出勤考核 `assessments`

| 字段代码 | 中文名称 | 类型 | 约束或选项 |
| --- | --- | --- | --- |
| `assessment_no` | 出勤考核编号 | SINGLE_LINE_TEXT | 必填；唯一 |
| `plan_no` | 培训计划编号 | SINGLE_LINE_TEXT | 必填 |
| `registration_no` | 报名编号 | SINGLE_LINE_TEXT | 必填 |
| `participant_code` | 虚构学员编号 | SINGLE_LINE_TEXT | 必填 |
| `attendance` | 出勤情况 | DROP_DOWN | 必填；未记录、出勤、迟到、请假、缺席 |
| `attended_hours` | 实际学时 | NUMBER | 0–999999999，显示 1 位小数 |
| `score` | 考核分数 | NUMBER | 0–100，显示 0 位小数 |
| `assessment_result` | 考核结果 | DROP_DOWN | 必填；待考核、通过、未通过、免考 |
| `assessment_date` | 考核日期 | DATE | 选填 |
| `assessor` | 考核登记人 | USER_SELECT | 选填 |
| `feedback` | 学习反馈 | MULTI_LINE_TEXT | 选填 |
| `certificate_label` | 证书登记说明 | SINGLE_LINE_TEXT | 选填 |

验收样例：登记考核分数 90，出勤 2 小时，结果通过。

关联关系由人工核对，原生文本字段不执行参照完整性检查。

- `plans.course_code` 引用 `courses.course_code`。
- `registrations.plan_no` 引用 `plans.plan_no`。
- `assessments.plan_no` 引用 `plans.plan_no`。
- `assessments.registration_no` 引用 `registrations.registration_no`。

系统验收：

1. 建立 COURSE-DEMO-001 和 TP-DEMO-001。
2. 为虚构学员报名，记录出勤 2 小时及考核 90 分。
3. 按报名编号核对出勤考核记录，人工确认结果通过。

### Steward · 文档制度

登记受控文档、修订、发布和阅读确认，不自动授予文档访问。

#### 受控文档 `documents`

| 字段代码 | 中文名称 | 类型 | 约束或选项 |
| --- | --- | --- | --- |
| `document_code` | 文档编号 | SINGLE_LINE_TEXT | 必填；唯一 |
| `document_title` | 文档标题 | SINGLE_LINE_TEXT | 必填 |
| `category` | 文档类别 | DROP_DOWN | 必填；制度、流程、作业指导、模板、其他 |
| `current_version` | 当前版本 | SINGLE_LINE_TEXT | 选填 |
| `owning_department` | 归属部门 | SINGLE_LINE_TEXT | 选填 |
| `owner` | 负责人 | USER_SELECT | 选填 |
| `document_state` | 文档状态 | DROP_DOWN | 必填；草稿、有效、修订中、废止 |
| `effective_date` | 生效日期 | DATE | 选填 |
| `review_due_date` | 复审日期 | DATE | 选填 |
| `purpose` | 适用范围与目的 | MULTI_LINE_TEXT | 选填 |
| `source_location` | 正文存放位置说明 | SINGLE_LINE_TEXT | 选填 |
| `notes` | 备注 | MULTI_LINE_TEXT | 选填 |

验收样例：建立 DOC-DEMO-001“样板设备借用制度”，当前版本 v1.0。

#### 文档修订 `revisions`

| 字段代码 | 中文名称 | 类型 | 约束或选项 |
| --- | --- | --- | --- |
| `revision_no` | 修订编号 | SINGLE_LINE_TEXT | 必填；唯一 |
| `document_code` | 文档编号 | SINGLE_LINE_TEXT | 必填 |
| `from_version` | 原版本 | SINGLE_LINE_TEXT | 选填 |
| `to_version` | 目标版本 | SINGLE_LINE_TEXT | 必填 |
| `request_date` | 提出日期 | DATE | 必填 |
| `editor` | 修订人 | USER_SELECT | 选填 |
| `reason` | 修订原因 | MULTI_LINE_TEXT | 选填 |
| `change_summary` | 变更摘要 | MULTI_LINE_TEXT | 选填 |
| `revision_state` | 修订状态 | DROP_DOWN | 必填；拟议、编写中、待核对、已完成、撤回 |
| `reviewer_label` | 核对人称呼 | SINGLE_LINE_TEXT | 选填 |
| `completed_date` | 完成日期 | DATE | 选填 |
| `notes` | 备注 | MULTI_LINE_TEXT | 选填 |

验收样例：登记 REV-DEMO-001，将 v1.0 修订为 v1.1，补充归还期限。

#### 发布登记 `publications`

| 字段代码 | 中文名称 | 类型 | 约束或选项 |
| --- | --- | --- | --- |
| `publication_no` | 发布编号 | SINGLE_LINE_TEXT | 必填；唯一 |
| `document_code` | 文档编号 | SINGLE_LINE_TEXT | 必填 |
| `revision_no` | 修订编号 | SINGLE_LINE_TEXT | 必填 |
| `version_label` | 发布版本 | SINGLE_LINE_TEXT | 必填 |
| `publication_date` | 发布日期 | DATE | 必填 |
| `effective_date` | 生效日期 | DATE | 选填 |
| `publisher` | 发布登记人 | USER_SELECT | 选填 |
| `audience` | 适用对象 | SINGLE_LINE_TEXT | 选填 |
| `review_reference` | 审核通过依据说明 | SINGLE_LINE_TEXT | 选填 |
| `publication_state` | 发布状态 | DROP_DOWN | 必填；计划、已发布登记、已撤回 |
| `announcement` | 发布说明 | MULTI_LINE_TEXT | 选填 |
| `location_label` | 发布位置说明 | SINGLE_LINE_TEXT | 选填 |

验收样例：登记 PUB-DEMO-001 发布 v1.1，填入人工审核依据，不实际发送通知。

#### 阅读确认 `acknowledgements`

| 字段代码 | 中文名称 | 类型 | 约束或选项 |
| --- | --- | --- | --- |
| `ack_no` | 阅读确认编号 | SINGLE_LINE_TEXT | 必填；唯一 |
| `publication_no` | 发布编号 | SINGLE_LINE_TEXT | 必填 |
| `document_code` | 文档编号 | SINGLE_LINE_TEXT | 必填 |
| `version_label` | 确认版本 | SINGLE_LINE_TEXT | 必填 |
| `reader_code` | 虚构阅读人编号 | SINGLE_LINE_TEXT | 必填 |
| `reader_label` | 虚构阅读人称呼 | SINGLE_LINE_TEXT | 选填 |
| `required_date` | 要求阅读日 | DATE | 选填 |
| `ack_date` | 确认日期 | DATE | 选填 |
| `ack_state` | 确认状态 | DROP_DOWN | 必填；待阅读、已阅读确认、需解答 |
| `registrar` | 登记人 | USER_SELECT | 选填 |
| `questions` | 疑问和反馈 | MULTI_LINE_TEXT | 选填 |
| `department` | 所属部门 | SINGLE_LINE_TEXT | 选填 |

验收样例：为 PUB-DEMO-001 登记虚构读者的 v1.1 已阅读确认及日期。

关联关系由人工核对，原生文本字段不执行参照完整性检查。

- `revisions.document_code` 引用 `documents.document_code`。
- `publications.document_code` 引用 `documents.document_code`。
- `publications.revision_no` 引用 `revisions.revision_no`。
- `acknowledgements.publication_no` 引用 `publications.publication_no`。
- `acknowledgements.document_code` 引用 `documents.document_code`。

系统验收：

1. 建立 DOC-DEMO-001，登记 REV-DEMO-001 从 v1.0 到 v1.1。
2. 记录 PUB-DEMO-001 已发布登记，并将文档台账当前版本人工更新为 v1.1。
3. 建立阅读确认并核对发布编号和版本一致，不改变外部文件权限。
