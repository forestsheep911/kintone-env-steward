# 库存草稿工作台

本轮把六个 App 的原生表单接入统一桌面工作台。它提供草稿准备能力，库存过账、冲销和服务端角色控制仍未实现。

## 界面与草稿行为

共享 JS 和 CSS 位于 `customizations/inventory/`，配置由既有 `inventory-profile.mjs`、已验证运行清单与摘要绑定的蓝图生成。
字段映射显式包含实际根字段、子表与子字段代码；逻辑视图共享原生字段对象，保存载荷保持原生代码。
六个 App 共享导航、用途说明和状态标签。采购单与出库单可按精确商品编码查找启用商品，按稳定行 UUID 带入快照。
新建或复制时生成新单据及明细身份、当前制单人、上海业务日期和草稿状态。
草稿数量按千分整数校验，不舍入超精度输入。采购草稿要求已收量为零，未收量取订购量。
行数、重复行身份、批次格式和有限编号长度也在保存时校验。

单据确认、采购发布、收货入账、出库入账、冲销按钮尚未提供。入库暂未提供采购行选择器。
余额与流水的页面写入被拦截，非草稿编辑、行内编辑与删除也有页面限制。
这些限制可以绕过，不代表服务端权限已落实；移动端保持原配置，尚未适配。

所有样式使用 `st-inv-*` 前缀并限定于 `#steward-inventory`。
禁止 Tailwind、包含 Tailwind 类名的组件库、全局重置和原生 DOM 选择器，以免与 kintone 冲突。
没有第三方 CDN、浏览器服务凭据或记录写入 REST 调用。原生保存仍使用当前登录用户权限。

## 发布与恢复

`tools/deploy-inventory-customization.mjs` 只接受当前开发环境、Space 3 / thread 3 和已验证角色对应的 App 3–8。
预览分别读取已发布和预发布配置；存在未发布设置或既有自定义文件即拒绝合并。
执行绑定 15 分钟内的预览摘要、实现摘要、JS/CSS 字节摘要和最新 revision。
六个 App 分别上传两个文件、应用桌面配置并发布，移动配置保持不变。
每次请求串行限速一秒；未知结果、失败或限流即停止，不自动重试。
返回文件再次下载并核对摘要，保留原配置、意图、结果、范围声明和逐 App 回读。

支持完整成功后的恢复。先运行 `restore-preview`，重新检查六个 App 当前配置与成功记录完全一致，
再在 15 分钟内以恢复预览摘要运行 `restore`。恢复原 scope、桌面和移动配置，逐 App 发布及回读。
部分发布失败不套用完整恢复命令；保留 claim 和 journal，另做现场核对及范围明确的恢复计划。
恢复配置不删除上传文件或业务记录，也不撤销通过原生表单保存的草稿。

命令参数为 `preview <verified-manifest> <new-output-dir> <bound-blueprint>`、
`update-preview <verified-previous-run> <new-output-dir> <verified-manifest> <bound-blueprint>`、
`execute <run-dir> <same-run-dir> <preview-sha256>`、
`restore-preview <run-dir> <same-run-dir> <preview-sha256>`、
`restore <run-dir> <same-run-dir> <restore-preview-sha256>`。
凭据由本机 Key Vault 启动器注入，不能写进参数、代码或产物。

## 验证

运行 `node --test tests/inventory-customization.test.mjs tests/inventory-customization-deployer.test.mjs`。
44 项专项测试通过，分别覆盖浏览器事件行为和发布边界。实现经过独立复核。
实际发布与浏览器验收结果随本次运行补充，不能以单元测试替代。
恢复发布入口尚未做真实恢复演练，不能把离线测试称为已验证恢复能力。

官方接口依据包括 [Get Customization](https://kintone.dev/en/docs/kintone/rest-api/apps/settings/get-customization/)、
[Update Customization](https://kintone.dev/en/docs/kintone/rest-api/apps/settings/update-customization/) 和
[Upload File](https://kintone.dev/en/docs/kintone/rest-api/files/upload-file/)。


## 2026-11-14 实际发布

六个 App 的桌面 JS/CSS 已发布，最终设置 revision 均为 6，移动配置保持空数组。
发布前保存原配置并核对全部目标，发布后逐 App 下载文件并比较预览摘要。
最初商品发布后因平台 FILE.fileKey 的变化停止，通过只读内容核对后复用商品，完成余下五个 App。
真实采购表单随后发现逻辑字段名与原生子字段代码不同，修正为蓝图显式映射后再次更新六个 App。
两轮历史、文件摘要、停止记录与新预览均独立保存，没有删除声明文件后重跑。

浏览器实际完成合成商品 App 3 / record 1 与采购草稿 App 4 / record 1 的保存。
采购草稿经商品带入后，商品 UUID、编码、名称和单位快照正确，数量 10、已收 0、未收 10，状态 draft。
这两条是明确标记的开发验证记录，保留用于下一步，不产生库存余额或流水。
已通过真实列表与采购新建表单的视觉检查；复制与加行场景目前有原生字段结构的事件回归，未逐项真人式演练。

最终证据目录为 `outputs/kintone-env-steward/inventory-customization-final-2026-11-14/`。
其中包含预览、原配置、写入意图和成功结果、逐 App 回读、采购草稿截图和专项核对。
本次 44 项专项测试与独立正确性复核通过；未把此前 660 项测试重复计入本次结果。

2026-11-14T15:09:45Z 独立只读核对再次通过六 App 的 revision 6、归属、桌面文件摘要、
已发布与预发布文件内容一致性、移动配置，以及上述两条合成记录的实际字段值。
结果保存在最终运行目录的 `independent-live-verification.json`。
