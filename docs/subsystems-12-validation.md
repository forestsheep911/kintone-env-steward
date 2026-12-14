# 十二个 Space 子系统验收记录

## 来源纠正

2026-11-15 用户澄清，要求从固定备份的五十五个仓库分析业务并倒推系统。本批十二个系统按常见业务场景选择，没有完成逐仓库源码分析和来源对应，不能作为该要求的完成成果。下文的配置、虚构记录及界面验收事实仍成立，但只适用于通用台账原型。后续来源研究与重设计需要独立证据，不能按名称相近就把原型归为仓库反推结果。

本批在现有开发环境中新增十二个独立私有普通 Space、五十个 App，业务字段共五百九十一个。全部原生配置已部署并回读；五十六条虚构记录已完成最终实时复核，四十九项样例编号关系和报价、报销、差旅结算金额检查通过。

这些是人工业务台账基础版。关联使用业务编号，状态由使用者登记；自动审批、跨 App 更新和业务权限流程尚未实现，完整业务流程验收未执行。

## 进入各系统

| Space | App 入口 |
| --- | --- |
| [Steward · 客户销售](https://ndxlpzp2vhiq.cybozu.com/k/#/space/4) | [客户](https://ndxlpzp2vhiq.cybozu.com/k/9/)、[联系人](https://ndxlpzp2vhiq.cybozu.com/k/10/)、[商机](https://ndxlpzp2vhiq.cybozu.com/k/11/)、[跟进记录](https://ndxlpzp2vhiq.cybozu.com/k/12/)、[报价单](https://ndxlpzp2vhiq.cybozu.com/k/13/) |
| [Steward · 合同履约](https://ndxlpzp2vhiq.cybozu.com/k/#/space/5) | [合同台账](https://ndxlpzp2vhiq.cybozu.com/k/14/)、[履约节点](https://ndxlpzp2vhiq.cybozu.com/k/15/)、[合同变更](https://ndxlpzp2vhiq.cybozu.com/k/16/)、[交付验收](https://ndxlpzp2vhiq.cybozu.com/k/17/) |
| [Steward · 项目交付](https://ndxlpzp2vhiq.cybozu.com/k/#/space/6) | [项目](https://ndxlpzp2vhiq.cybozu.com/k/18/)、[任务](https://ndxlpzp2vhiq.cybozu.com/k/19/)、[里程碑](https://ndxlpzp2vhiq.cybozu.com/k/20/)、[工时](https://ndxlpzp2vhiq.cybozu.com/k/21/)、[项目问题](https://ndxlpzp2vhiq.cybozu.com/k/22/) |
| [Steward · 客服工单](https://ndxlpzp2vhiq.cybozu.com/k/#/space/7) | [服务对象](https://ndxlpzp2vhiq.cybozu.com/k/23/)、[服务工单](https://ndxlpzp2vhiq.cybozu.com/k/24/)、[处理记录](https://ndxlpzp2vhiq.cybozu.com/k/25/)、[知识条目](https://ndxlpzp2vhiq.cybozu.com/k/26/) |
| [Steward · 固定资产](https://ndxlpzp2vhiq.cybozu.com/k/#/space/8) | [资产台账](https://ndxlpzp2vhiq.cybozu.com/k/27/)、[领用归还](https://ndxlpzp2vhiq.cybozu.com/k/28/)、[资产维修](https://ndxlpzp2vhiq.cybozu.com/k/29/)、[资产盘点](https://ndxlpzp2vhiq.cybozu.com/k/30/) |
| [Steward · 设备维保](https://ndxlpzp2vhiq.cybozu.com/k/#/space/9) | [设备台账](https://ndxlpzp2vhiq.cybozu.com/k/31/)、[保养计划](https://ndxlpzp2vhiq.cybozu.com/k/32/)、[点检记录](https://ndxlpzp2vhiq.cybozu.com/k/33/)、[维修工单](https://ndxlpzp2vhiq.cybozu.com/k/34/) |
| [Steward · 质量管理](https://ndxlpzp2vhiq.cybozu.com/k/#/space/10) | [检验任务](https://ndxlpzp2vhiq.cybozu.com/k/35/)、[不合格记录](https://ndxlpzp2vhiq.cybozu.com/k/36/)、[纠正措施](https://ndxlpzp2vhiq.cybozu.com/k/37/)、[供应商质量](https://ndxlpzp2vhiq.cybozu.com/k/38/) |
| [Steward · 入离职交接](https://ndxlpzp2vhiq.cybozu.com/k/#/space/11) | [人员档案](https://ndxlpzp2vhiq.cybozu.com/k/39/)、[入职任务](https://ndxlpzp2vhiq.cybozu.com/k/40/)、[人员异动](https://ndxlpzp2vhiq.cybozu.com/k/41/)、[离职交接](https://ndxlpzp2vhiq.cybozu.com/k/42/) |
| [Steward · 费用报销](https://ndxlpzp2vhiq.cybozu.com/k/#/space/12) | [费用申请](https://ndxlpzp2vhiq.cybozu.com/k/43/)、[报销单](https://ndxlpzp2vhiq.cybozu.com/k/44/)、[费用明细](https://ndxlpzp2vhiq.cybozu.com/k/45/)、[支付登记](https://ndxlpzp2vhiq.cybozu.com/k/46/) |
| [Steward · 出差管理](https://ndxlpzp2vhiq.cybozu.com/k/#/space/13) | [出差申请](https://ndxlpzp2vhiq.cybozu.com/k/47/)、[行程安排](https://ndxlpzp2vhiq.cybozu.com/k/48/)、[差旅借款](https://ndxlpzp2vhiq.cybozu.com/k/49/)、[差旅结算](https://ndxlpzp2vhiq.cybozu.com/k/50/) |
| [Steward · 培训管理](https://ndxlpzp2vhiq.cybozu.com/k/#/space/14) | [课程](https://ndxlpzp2vhiq.cybozu.com/k/51/)、[培训计划](https://ndxlpzp2vhiq.cybozu.com/k/52/)、[培训报名](https://ndxlpzp2vhiq.cybozu.com/k/53/)、[出勤考核](https://ndxlpzp2vhiq.cybozu.com/k/54/) |
| [Steward · 文档制度](https://ndxlpzp2vhiq.cybozu.com/k/#/space/15) | [受控文档](https://ndxlpzp2vhiq.cybozu.com/k/55/)、[文档修订](https://ndxlpzp2vhiq.cybozu.com/k/56/)、[发布登记](https://ndxlpzp2vhiq.cybozu.com/k/57/)、[阅读确认](https://ndxlpzp2vhiq.cybozu.com/k/58/) |

## 已验证的范围

- 每个 App 的业务字段、原生约束、字段顺序、布局、发布结果、名称与 Space/thread 归属。
- 十二个 Space 均为普通私有 Space，仅管理员可创建 App。
- 本批配置写入只指向新建 App ID 9–58，未向原 App ID 1–8 发出配置写入。未对原有 App 做逐字段前后相等比较。
- 逐字段读取全部五十六条样例，核对样例编号关系；以整数分核对报价、费用明细与报销/支付登记、差旅结算金额。
- 实际页面确认 Space 应用入口、客户中文字段，以及报销金额两位小数显示。门户展开“更多”后可见全部十二个新 Space。
- 完整离线测试通过八百项，其中包含十五项配置部署测试和十项样例写入及复核测试。

## 证据与重查

真实来源、预览、持久日志和 API 回读保存在工作区忽略目录 `outputs/kintone-env-steward/subsystems-12-2026-11-15/`，不会进入插件发行包。配置证据汇总为 `configuration-summary.json`；样例最终复核见 `completion-audit.json`，代表性页面观察见 `ui-observations.json`。

复核命令和恢复边界见[独立子系统部署器](subsystems-development-deployer.md)，字段及人工操作约定见[字段目录](subsystems-12-fields.md)。
