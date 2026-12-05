import assert from 'node:assert/strict';
import test from 'node:test';
import {
  attachDeliveryPreferences, changeDeliveryOption, deliveryPresets, formatDeliveryPreferences,
  resolveDeliveryPreferences, resolveDeliveryPresetChoices,
} from '../customizations/intake-workbench/src/delivery-preferences.js';

test('mobile preferences can differ from desktop without emitting contradictory choices', () => {
  const sameOrder = { presets: ['nativeMobileIntake'], ui: 'page', mobile: 'native' };
  const section = formatDeliveryPreferences(sameOrder);
  assert.match(section, /自定义界面范围：定制部分页面/);
  assert.match(section, /手机端界面：使用原生手机画面/);
  assert.match(section, /交付预设：手机登记，电脑跟进/);

  const mobileOnly = formatDeliveryPreferences({ ui: 'native', mobile: 'dedicated' });
  assert.match(mobileOnly, /手机端界面：定制手机专用页面/);

  const explicitOverride = resolveDeliveryPreferences({ ...sameOrder, mobile: 'enhanced' });
  assert.equal(explicitOverride.mobile, 'enhanced');
  assert.deepEqual(explicitOverride.presets, []);
  assert.equal(resolveDeliveryPreferences({ code: 'native', mobile: 'dedicated' }).mobile, 'auto');
  assert.equal(resolveDeliveryPreferences({ code: 'native', mobile: 'native' }).mobile, 'native');
});

test('cancelling presets restores manual options and removes their defaults from the saved request', () => {
  const explicit = { appStructure: 'single', ui: 'page', library: 'mui' };
  const selected = ['nativeMobileIntake', 'nativeGroupedForm', 'sharedCatalog', 'nativeAppTemplate'];
  const withPresets = resolveDeliveryPresetChoices(explicit, selected);
  assert.equal(withPresets.appStructure, 'multiple');
  assert.equal(withPresets.mobile, 'native');
  assert.equal(withPresets.library, 'auto');
  assert.equal(resolveDeliveryPresetChoices(explicit, ['nativeGroupedForm']).mobile, 'native');
  const cancelled = resolveDeliveryPresetChoices(explicit, []);
  assert.equal(cancelled.mobile, 'auto');
  assert.equal(cancelled.appStructure, 'single');
  assert.equal(cancelled.library, 'mui');
  const request = formatDeliveryPreferences(cancelled);
  assert.doesNotMatch(request, /交付预设|手机端界面|多个 App/);
  assert.match(request, /MUI/);
});

test('a manual change clears conflicting presets while keeping unrelated defaults', () => {
  const selected = ['roleSpecificLists', 'permissionAwareReport', 'nativeMobileIntake'];
  const changed = changeDeliveryOption({}, selected, 'permissions', 'app');
  assert.equal(changed.values.permissions, 'app');
  assert.deepEqual(changed.values.presets, ['nativeMobileIntake']);
  assert.equal(changed.values.mobile, 'native');
  const cancelled = changeDeliveryOption(changed.explicit, changed.values.presets, 'mobile', 'auto');
  assert.deepEqual(cancelled.values.presets, []);
  assert.equal(cancelled.values.mobile, 'auto');
  assert.equal(cancelled.values.permissions, 'app');
});

test('the business CSV preset adds two apps and explicit reconciliation checks', () => {
  const selected = resolveDeliveryPresetChoices({}, ['businessCsvImport', 'csvOnboarding']);
  assert.equal(selected.appStructure, 'multiple');
  assert.equal(selected.code, 'custom');
  const request = formatDeliveryPreferences(selected);
  assert.match(request, /交付预设：从 CSV 批量导入业务记录/);
  assert.match(request, /预览不入账.*另一会话重传原文件.*记录 ID 和数量不变/);
  assert.match(request, /整批不写入.*台账不一致时指出异常行并禁止确认/);
  assert.match(request, /交付预设：按名单批量开户并补录缺项/);
  assert.match(request, /应用结构：多个 App 分工/);
  assert.match(request, /自定义代码：可使用自定义代码/);
});

test('native category backfill retains original records and role access in the saved request', () => {
  const selected = resolveDeliveryPresetChoices({}, ['businessCsvImport', 'nativeCategoryBackfill']);
  assert.deepEqual(selected.presets, ['nativeCategoryBackfill']);
  assert.equal(selected.code, 'native');
  assert.equal(selected.permissions, 'role');
  assert.equal(selected.appStructure, 'auto');
  const request = formatDeliveryPreferences(selected);
  assert.match(request, /只映射记录编号和类别/);
  assert.match(request, /同一文件导入两次.*对照记录.*修订保持/);
  assert.match(request, /两个普通岗位打开同一类别.*直达权限.*恢复后再导入/);
});

test('native subtable import checks the upload file and preserves unrelated record contents', () => {
  const request = formatDeliveryPreferences({ presets: ['nativeSubtableCsvUpdate'] });
  assert.match(request, /核对修订和实际待上传文件摘要.*本批暂停编辑/);
  assert.match(request, /只映射记录编号和目标子表全部字段.*保留主字段及其它子表/);
  assert.match(request, /重复导入不新增重复明细.*恢复后再重放/);
});

test('guarded subtable updates require whole-batch conflict rejection and receipt-based recovery', () => {
  const request = formatDeliveryPreferences({ presets: ['guardedSubtableBatch'] });
  assert.match(request, /按预览修订将目标子表与唯一批次回执一次提交/);
  assert.match(request, /平台整批拒绝且没有新回执/);
  assert.match(request, /普通删除被拒、恢复生成失败清除确认/);
  assert.match(request, /Excel 模板.*按原工作表、行列指明错误/);
  assert.match(request, /换文件立即撤销确认，读取过程中改批次号仍能读完/);
  assert.match(request, /改文件名和列顺序，同号同内容返回原回执.*数量 0 以正式回读核对/);
});

test('existing app move verifies original links and membership after recovery', () => {
  const request = formatDeliveryPreferences({ presets: ['nativeSpaceConsolidation'] });
  assert.match(request, /核对现有应用、记录链接、引用关系及两边空间的成员/);
  assert.match(request, /原 App 和记录编号.*普通账号核对同一旧链接/);
  assert.match(request, /实测移回后权限恢复.*交付空间跑一次正式操作/);
});

test('native preview acceptance checks the cross-app write and the live ordinary role', () => {
  const request = formatDeliveryPreferences({ presets: ['nativePreviewRelease'] });
  assert.match(request, /正式版和草稿的修订.*Lookup 使用正式参照数据/);
  assert.match(request, /转单取消后核对无新增.*保存演练样本后回读实际目标/);
  assert.match(request, /发布同一草稿.*普通岗位.*预览源记录未进入正式列表/);
});

test('approval cutover keeps open requests actionable until the legacy queue is empty', () => {
  const request = formatDeliveryPreferences({ presets: ['nativeWorkflowCutover'] });
  assert.match(request, /为新申请启用新入口.*为旧在办保留原状态、办理动作和待办视图/);
  assert.match(request, /用普通岗位分别走完旧件和新件/);
  assert.match(request, /旧待办清零后.*原链接打开旧视图和历史/);
  assert.match(request, /新版各状态的在办数.*保留新版在办的状态、执行者、动作和视图/);
  assert.match(request, /新申请只走旧路线、新版存量仍可逐段办理.*原视图和已归档历史仍可打开/);
});

test('identity presets carry early sign-in and actual role checks into browser acceptance', () => {
  const request = formatDeliveryPreferences({ presets: ['organizationAccess', 'csvOnboarding'] });
  assert.match(request, /需要网页验收时，建号后尽早用这三个账号分别试登录.*各角色的列表和详情/);
  assert.match(request, /至少用一个补录成功的普通账号读取.*需要网页验收时，补录后尽早用该账号试登录/);
  assert.doesNotMatch(request, /下次登录强制改密/);
});

test('descendant access uses record-level permissions and requires a revocation check', () => {
  const preset = 'descendantOrganizationAccess';
  const preferences = resolveDeliveryPresetChoices({}, [preset]);
  assert.equal(preferences.permissions, 'role');
  const request = formatDeliveryPreferences(preferences);
  assert.match(request, /仅为约定的原生记录规则开启「包括下级组织」/);
  assert.match(request, /上级、直属下级、二级下级和旁支.*列表、实时图表和原记录直达/);
  assert.match(request, /开启前、开启后、恢复关闭.*原会话刷新和重新登录/);
  assert.doesNotMatch(formatDeliveryPreferences({ presets: [preset], permissions: 'app' }), /包括下级组织/);
});

test('a preset displaced by a conflicting selection leaves none of its own defaults', () => {
  const explicit = { appStructure: 'single', mobile: 'native' };
  const replaced = resolveDeliveryPresetChoices(explicit, ['businessCsvImport', 'nativeAppTemplate']);
  assert.deepEqual(replaced.presets, ['nativeAppTemplate']);
  assert.equal(replaced.code, 'native');
  assert.equal(replaced.appStructure, 'single');
  assert.equal(replaced.mobile, 'native');
  assert.doesNotMatch(formatDeliveryPreferences(replaced), /从 CSV 批量导入业务记录|多个 App 分工/);

  const chosen = resolveDeliveryPresetChoices(explicit, ['nativeAppTemplate', 'businessCsvImport']);
  assert.deepEqual(chosen.presets, ['businessCsvImport']);
  assert.equal(chosen.code, 'custom');
  assert.equal(chosen.appStructure, 'multiple');
  const manual = changeDeliveryOption(explicit, chosen.presets, 'code', 'native');
  assert.deepEqual(manual.values.presets, []);
  assert.equal(manual.values.appStructure, 'single');
});

test('automatically assesses unspecified choices and commits to a basic workflow check', () => {
  const section = formatDeliveryPreferences();
  assert.match(section, /^【交付偏好 v1】\n/);
  assert.match(section, /优先使用原生配置，至少验证主流程/);
  assert.equal(formatDeliveryPreferences({ testing: 'none', workflow: 'toString' }), section);
});

test('summarizes explicit preferences in delivery language', () => {
  const section = formatDeliveryPreferences({
    workflow: 'multi', permissions: 'role', code: 'custom', ui: 'full',
    library: 'antd', plugin: 'avoid', testing: 'roles', concurrency: 'protect',
  });
  assert.match(section, /流程：多角色审批与退回/);
  assert.match(section, /权限：按角色分权与隔离记录/);
  assert.match(section, /自定义代码：可使用自定义代码/);
  assert.match(section, /自定义界面范围：完整定制业务界面/);
  assert.match(section, /界面组件库：Ant Design/);
  assert.match(section, /插件：优先避免引入插件/);
  assert.match(section, /测试深度：增加角色和例外场景/);
  assert.match(section, /并发与防重复：重点验证重复提交与并发更新/);
});

test('clears hidden preferences when the UI scope or custom-code choice changes', () => {
  const customized = resolveDeliveryPreferences({ ui: 'page', library: 'mui' });
  assert.equal(customized.library, 'mui');
  const resetLibrary = resolveDeliveryPreferences({ ...customized, ui: 'native' });
  assert.equal(resetLibrary.library, 'auto');
  const noCode = resolveDeliveryPreferences({ ...customized, code: 'native' });
  assert.equal(noCode.ui, 'auto');
  assert.equal(noCode.library, 'auto');
  assert.doesNotMatch(formatDeliveryPreferences(noCode), /组件库|界面范围/);
  assert.equal(resolveDeliveryPreferences({ ...noCode, code: 'custom', ui: 'page' }).library, 'auto');
});

test('records authorization to close the force-password-change setting only when explicitly selected', () => {
  const baseline = formatDeliveryPreferences();
  assert.doesNotMatch(baseline, /下次登录强制改密/);
  assert.equal(formatDeliveryPreferences({ forcePasswordChange: true }), baseline);
  const authorized = formatDeliveryPreferences({ forcePasswordChange: 'allowDisable' });
  assert.match(authorized, /下次登录强制改密：允许关闭，执行前确认/);
  const original = '新增普通账号并做浏览器验收';
  const withAuthorization = attachDeliveryPreferences(original, authorized);
  assert.equal(attachDeliveryPreferences(withAuthorization, baseline, authorized), `${original}\n\n${baseline}`);
});

test('only selected verified presets add defaults and acceptance checks to the request', () => {
  const empty = formatDeliveryPreferences();
  assert.equal(formatDeliveryPreferences({ presets: 'organizationAccess' }), empty);
  assert.equal(formatDeliveryPreferences({ presets: ['unverified'] }), empty);

  const choices = ['permissionAwareReport', 'lockAfterReview', 'permissionAwareReport', 'unverified'];
  assert.deepEqual(resolveDeliveryPreferences({ presets: choices }).presets, ['lockAfterReview', 'permissionAwareReport']);
  const section = formatDeliveryPreferences({ presets: choices, testing: 'roles' });
  assert.match(section, /交付预设：复核通过后锁定内容\n默认做法：[^\n]+\n复验标准：[^\n]+/);
  assert.match(section, /归档后更正时，明确授权角色/);
  assert.match(section, /普通角色仍可查阅且没有历史恢复入口/);
  assert.match(section, /只恢复当前角色可编辑的字段，保留流程状态和执行者，并生成新修订/);
  assert.match(section, /交付预设：实时图表按查看权限汇总\n默认做法：[^\n]+\n复验标准：[^\n]+/);
  assert.match(section, /默认做法：发布一张原生实时柱图，关闭定期汇总/);
  assert.match(section, /复验标准：回读正式图表设置，确认定期汇总关闭/);
  assert.match(section, /逐组核对汇总值，并点击每组查看实际记录编号/);
  assert.match(section, /无字段权限的普通账号确认有权记录仍可查阅、图表无汇总值/);
  assert.match(section, /符合报表条件但在默认列表范围外的样本，确认下钻仍能找到它/);
  assert.equal(section.match(/交付预设：/g).length, 2);
  assert.match(section, /测试深度：增加角色和例外场景/);
  assert.doesNotMatch(section, /下次登录强制改密/);

  const description = attachDeliveryPreferences('展区物料汇总', section);
  assert.equal(attachDeliveryPreferences(description, empty, section), `展区物料汇总\n\n${empty}`);
});

test('shows the same preset instructions that are included in the request', () => {
  for (const { key, defaults, acceptance } of deliveryPresets) {
    const section = formatDeliveryPreferences({ presets: [key] });
    for (const texts of [defaults, acceptance]) {
      assert.equal(texts.length, 3, key);
      assert.equal(new Set(texts).size, 3, key);
      assert.ok(texts.every((text) => typeof text === 'string' && text.trim()), key);
    }
    assert.ok(section.includes(`默认做法：${defaults[0]}`), key);
    assert.ok(section.includes(`复验标准：${acceptance[0]}`), key);
  }
});

test('expects independent sign-ins and original ZIP handoff in the corresponding presets', () => {
  const section = formatDeliveryPreferences({ presets: ['roleSpecificLists', 'nativeAppTemplate'] });
  assert.match(section, /分别登录，在列表和详情页核对当前账号/);
  assert.match(section, /从交接路径重新打开 ZIP 并核对 SHA-256/);
  assert.match(section, /分别保存来源基线和导入后的初始读回/);
  assert.match(section, /在任何手工配置前核对双向引用是否已指向新 App ID/);
  assert.match(section, /收尾用原基线核对来源/);
});

test('mobile queue keeps desktop review native and verifies the same record through the chart', () => {
  const key = 'mobileQueueNativeReview';
  const selection = resolveDeliveryPresetChoices({}, [key]);
  assert.equal(selection.ui, 'native');
  assert.equal(selection.mobile, 'dedicated');
  assert.equal(selection.code, 'custom');
  assert.equal(selection.permissions, 'role');
  const section = formatDeliveryPreferences({ presets: [key], ...selection });
  assert.match(section, /只定制手机待办入口.*保留原生录入、详情、电脑复核和图表/);
  assert.match(section, /两个普通岗位.*两个窄屏尺寸.*同一记录 ID/);
  assert.match(section, /先增加 1、复核后恢复原数，实点下钻核对新单和较早记录/);
  assert.doesNotMatch(formatDeliveryPreferences({ presets: [key], mobile: 'native' }), /手机查待办，电脑原生复核/);
  const { acceptance } = deliveryPresets.find(({ key: presetKey }) => presetKey === key);
  assert.match(acceptance[1], /同じレコード番号.*古い対象レコード/);
  assert.match(acceptance[2], /same record ID.*returns to baseline after review/);
});

test('includes the observed mobile-to-report checks in the selected preset', () => {
  const section = formatDeliveryPreferences({ presets: ['nativeMobileIntake'] });
  assert.match(section, /手机入口、待跟进列表、全部记录和分组计数报表/);
  assert.match(section, /待跟进列表和报表使用相同的状态筛选/);
  assert.match(section, /普通账号从登录页进入 Space/);
  assert.match(section, /同一记录 ID/);
  assert.match(section, /该组增加 1、其他组不变，点击柱条可找到新增记录/);
  assert.match(section, /已完成样本只在全部记录中出现/);
  assert.match(section, /记录实际设备和入口/);
  const { acceptance } = deliveryPresets.find(({ key }) => key === 'nativeMobileIntake');
  assert.match(acceptance[1], /棒をクリックすると追加したレコード/);
  assert.match(acceptance[2], /other groups stay unchanged, and clicking the bar reveals the new record/);
});

test('includes the native handoff, role checks, and an explicit repeat-transfer rule', () => {
  const section = formatDeliveryPreferences({ presets: ['approvedRecordHandoff'] });
  assert.doesNotMatch(formatDeliveryPreferences(), /原生 App Action/);
  assert.match(section, /一张申请可对应几张执行单，以及来源编号能否改写/);
  assert.match(section, /取消后无新增/);
  assert.match(section, /原申请的 ID、修订和内容/);
  assert.match(section, /分别设定动作使用名单和目标 App 的新增权限/);
  assert.match(section, /无目标新增权限的岗位若看得到按钮，实点核对页面反馈，再确认目标拒绝新增、记录数不变/);
  assert.match(section, /若只准转一次，另验第二次提交被拒/);
  assert.doesNotMatch(
    formatDeliveryPreferences({ presets: ['approvedRecordHandoff'], appStructure: 'single' }),
    /放行后从申请带入执行单/,
  );
});

test('carries the repeated-return workflow and two-role acceptance into the request', () => {
  const key = 'freshReasonOnReturn';
  const selection = resolveDeliveryPresetChoices({}, [key]);
  assert.equal(selection.workflow, 'multi');
  assert.equal(selection.code, 'native');
  assert.equal(selection.mobile, 'native');
  const section = formatDeliveryPreferences(selection);
  assert.match(section, /原生移动 Space 和桌面 Space/);
  assert.match(section, /清空当前原因，才能重提原单/);
  assert.match(section, /第二轮空原因时网页和状态接口均拒绝退回，记录修订保持不变/);
  assert.match(section, /原记录历史可查两轮原因和动作/);
  assert.doesNotMatch(formatDeliveryPreferences(), /每次退回都填写本轮原因/);
});

test('requests native mobile photo follow-up with file and coordinator checks', () => {
  const key = 'mobileEvidenceFollowUp';
  const selection = resolveDeliveryPresetChoices({}, [key]);
  assert.equal(selection.workflow, 'multi');
  assert.equal(selection.permissions, 'role');
  assert.equal(selection.mobile, 'native');
  const section = formatDeliveryPreferences(selection);
  assert.match(section, /现场人员在原记录追加照片/);
  assert.match(section, /分别下载原件并核对 SHA-256/);
  assert.match(section, /页面及官方记录接口均不返回附件/);
  assert.doesNotMatch(formatDeliveryPreferences({ presets: [key], mobile: 'none' }), /手机补传照片，电脑复核/);
});

test('equipment repair history saves native mobile, cross-app, and role-specific checks', () => {
  const key = 'equipmentRepairHistory';
  const selection = resolveDeliveryPresetChoices({}, [key]);
  assert.equal(selection.appStructure, 'multiple');
  assert.equal(selection.mobile, 'native');
  assert.equal(selection.permissions, 'role');

  const section = formatDeliveryPreferences(selection);
  assert.match(section, /从设备档案查看报修历史/);
  assert.match(section, /同名不同编号的设备和同设备下无权查看的报修/);
  assert.match(section, /都应显示同一张单已结案/);
  assert.doesNotMatch(formatDeliveryPreferences(), /从设备档案查看报修历史/);
});

test('distinguishes group rotation from reassigning an existing shift task', () => {
  const section = formatDeliveryPreferences({ presets: ['shiftTaskHandoff'] });
  assert.doesNotMatch(formatDeliveryPreferences(), /换班时移交未办任务/);
  assert.match(section, /更新值班组，再核对并逐条改派已有待办/);
  assert.match(section, /换组前已分派和换组后新分派的两条记录/);
  assert.match(section, /接班人能从待办打开原记录并结案，交班人的原待办消失，直达和受限写入被拒/);
});

test('carries positive and negative delivery checks for the native owner reminder', () => {
  const key = 'nativeOwnerReminder';
  const section = formatDeliveryPreferences({ presets: [key] });
  assert.doesNotMatch(formatDeliveryPreferences(), /到期只提醒负责人/);
  assert.match(section, /按业务时区和商定的时点触发，筛出待处理记录，收件人取该记录的负责人字段/);
  assert.match(section, /触发前核对两人的通知基线和样本权限/);
  assert.match(section, /只给负责人发一条，点击打开同一记录/);
  assert.match(section, /已完成项、非收件人及无查看权限的负责人均无本轮提醒/);
  assert.match(section, /记录实收时间和发布修订/);
});

test('native app localization includes cross-language workflow and chart checks when in scope', () => {
  const selection = { presets: ['nativeAppLocalization'] };
  const request = formatDeliveryPreferences(selection);
  assert.match(request, /若交付包括流程或图表/);
  assert.match(request, /两个普通角色跨语言办理同一记录/);
  assert.match(request, /实际缺译回落/);
  assert.match(request, /三语待办和图表在办理前后的记录和计数/);
});

test('carries positive and negative checks for native dispatch notifications', () => {
  const selection = resolveDeliveryPresetChoices({}, ['nativeDispatchNotifications']);
  assert.equal(selection.permissions, 'role');

  const section = formatDeliveryPreferences(selection);
  assert.doesNotMatch(formatDeliveryPreferences(), /新单通知调度/);
  assert.match(section, /仅在新增时通知调度员/);
  assert.match(section, /负责人收到可读紧急单和转为紧急的原单/);
  assert.match(section, /越区直达被拒/);
  assert.match(section, /核对全部和与我相关两页、记录 ID、岗位列表与图表计数/);
});

test('native calendar rescheduling ties both day cells and monthly drilldowns to the same record', () => {
  const selection = resolveDeliveryPresetChoices({}, ['nativeCalendarRescheduling']);
  assert.equal(selection.mobile, 'native');
  assert.equal(selection.permissions, 'role');

  const request = formatDeliveryPreferences(selection);
  assert.doesNotMatch(formatDeliveryPreferences(), /按日历调整巡检排期/);
  assert.match(request, /同一个原生日期字段配置日历、月列表和按月实时计数图表/);
  assert.match(request, /旧日期格移出、新日期格打开同一记录 ID/);
  assert.match(request, /两个月列表、图表计数和下钻记录编号/);
  assert.match(request, /受限岗位直达越区记录被拒/);
});

test('native record title checks distinguish existing notifications from new ones', () => {
  const request = formatDeliveryPreferences({ presets: ['nativeRecordTitleChange'] });
  assert.doesNotMatch(formatDeliveryPreferences(), /在通知和搜索中显示好认的业务标题/);
  assert.match(request, /相同搜索词核对改版前后、恢复后的搜索、详情页标题及原记录 ID/);
  assert.match(request, /先观察旧通知和点击结果，再单独触发新通知/);
  assert.match(request, /只切换标题时原记录未变/);
});

test('master reference review checks draft, live, and action dependencies separately', () => {
  const request = formatDeliveryPreferences({ presets: ['nativeAppReferenceReview'] });
  assert.doesNotMatch(formatDeliveryPreferences(), /改主档前，查清哪些应用在用/);
  assert.match(request, /再逐个读正式和草稿的字段设置/);
  assert.match(request, /另查原生应用操作的目标和映射/);
  assert.match(request, /分别验证保存草稿、放弃、发布和恢复/);
  assert.match(request, /从同一记录打开实际关联目标，核对命中记录 ID/);
  assert.match(request, /复核关联字段完整设置、应用操作和固定记录/);
});

test('archived catalog values protect both a stale form and a current-revision update', () => {
  const selection = resolveDeliveryPresetChoices({}, ['archivedCatalogSnapshot']);
  assert.equal(selection.appStructure, 'multiple');
  assert.equal(selection.workflow, 'approval');
  assert.equal(selection.permissions, 'role');

  const request = formatDeliveryPreferences(selection);
  assert.doesNotMatch(formatDeliveryPreferences(), /在办可重取主档，归档保留原值/);
  assert.match(request, /用原生 Lookup 保存本单值，用关联记录显示现行主档/);
  assert.match(request, /由另一普通复核会话归档同一记录，然后实点旧页保存/);
  assert.match(request, /按当前归档修订提交与在办正例等效的有效更新/);
  assert.match(request, /两次拒绝之后原 ID、保存值、状态、归档历史和修订/);
});

test('view recovery checks both the native history and the actual filter changes', () => {
  const request = formatDeliveryPreferences({ presets: ['nativeViewChangeRecovery'] });
  assert.doesNotMatch(formatDeliveryPreferences(), /保留列表设置基线/);
  assert.match(request, /保存正式列表的 ID、筛选、列序、排序和应用修订/);
  assert.match(request, /历史核对时间、操作者和设置类别，用正式与草稿设置核定实际筛选差异/);
  assert.match(request, /保存并放弃一个测试筛选草稿，再发布同样的筛选并恢复/);
  assert.match(request, /遗漏项能否通过全部记录打开/);
  assert.match(request, /普通账号直达历史受限/);
});

test('carries token and ordinary account checks into a read-only integration request', () => {
  const section = formatDeliveryPreferences({ presets: ['nativeReadOnlyApiToken'] });
  assert.doesNotMatch(formatDeliveryPreferences(), /给外部系统只读数据入口/);
  assert.match(section, /分别确认令牌和普通账号的读取范围/);
  assert.match(section, /请求被拒且内容和修订保持/);
  assert.match(section, /删除演练令牌并更新 App/);
  assert.match(section, /普通账号仍可查阅获准的样本/);
});

test('existing table row count plug-in checks the desktop save and removal workflow', () => {
  const key = 'existingTableRowCountPlugin';
  const selection = resolveDeliveryPresetChoices({}, [key]);
  assert.equal(selection.plugin, 'consider');
  const request = formatDeliveryPreferences(selection);
  assert.match(request, /系统管理限定使用许可/);
  assert.match(request, /同一记录和保留行 ID/);
  assert.match(request, /计数仍为默认 0/);
  assert.doesNotMatch(formatDeliveryPreferences({ presets: [key], plugin: 'avoid' }), /保存时自动统计明细行数/);
});

test('lets an order opt into duplicate creation and stale-edit checks separately or together', () => {
  const numberOnly = formatDeliveryPreferences({ presets: ['uniqueBusinessNumber'] });
  assert.match(numberOnly, /在途时间重叠的新建请求/);
  assert.match(numberOnly, /提交结果不明时先按原编号查询/);
  assert.doesNotMatch(numberOnly, /旧稿被拒/);
  const editOnly = formatDeliveryPreferences({ presets: ['protectConcurrentEdits'] });
  assert.match(editOnly, /旧稿被拒且第一份改动保留/);
  assert.match(editOnly, /若使用同一 App 的批量更新 API，再验证一条修订过期时整批无写入/);
  assert.doesNotMatch(editOnly, /启用原生禁止重复/);
  const both = formatDeliveryPreferences({ presets: ['uniqueBusinessNumber', 'protectConcurrentEdits'] });
  assert.match(both, /同一业务编号只登记一次/);
  assert.match(both, /多人编辑时保护已保存的改动/);
});

test('offers the verified maintenance workflow and makes API checks explicit', () => {
  const section = formatDeliveryPreferences({ presets: ['nativeMaintenanceWindow'] });
  assert.doesNotMatch(formatDeliveryPreferences(), /原生维护模式/);
  assert.match(section, /交付预设：维护期间仅指定人员可查记录/);
  assert.match(section, /目标租户实测后再承诺停用范围/);
  assert.match(section, /指定普通维护人、未指定普通用户和未指定管理员分别打开列表、详情/);
  assert.match(section, /管理员仍能打开设置入口/);
  assert.match(section, /涉及记录 API 时，用这些身份对同一条记录验证约定的调用/);
  assert.match(section, /关闭后恢复原名单，从原入口核对访问、样本记录和权限/);
});

test('the shared stock preset carries the cross-app concurrency and retry checks only when selected', () => {
  const selected = resolveDeliveryPresetChoices({}, ['protectSharedStock']);
  assert.equal(selected.appStructure, 'multiple');
  assert.equal(selected.code, 'custom');
  assert.equal(selected.concurrency, 'protect');
  const section = formatDeliveryPreferences(selected);
  assert.match(section, /最后一件库存只发给一单/);
  assert.match(section, /两笔请求实际重叠.*另一单提示缺料/);
  assert.match(section, /库存为 0，只有一条流水关联成功单/);
  assert.match(section, /旧页面重提.*刷新后.*缺料单重试/);
  assert.doesNotMatch(formatDeliveryPreferences(), /最后一件库存只发给一单/);
  assert.doesNotMatch(formatDeliveryPreferences({ ...selected, code: 'native' }), /最后一件库存只发给一单/);
  const { acceptance } = deliveryPresets.find(({ key }) => key === 'protectSharedStock');
  assert.match(acceptance[1], /在庫は0.*出庫履歴は1件/);
  assert.match(acceptance[2], /one issue entry linked to the winning request/);
});

test('omits the record-restricted report preset when app-only permissions are selected', () => {
  const presets = ['permissionAwareReport'];
  assert.match(formatDeliveryPreferences({ presets, permissions: 'role' }), /实时图表按查看权限汇总/);
  assert.doesNotMatch(formatDeliveryPreferences({ presets, permissions: 'app' }), /实时图表按查看权限汇总/);
});

test('carries separate export and visibility permissions and actual CSV checks into the request', () => {
  const key = 'roleScopedNativeExport';
  const preferences = resolveDeliveryPresetChoices({}, [key]);
  assert.equal(preferences.permissions, 'role');
  const section = formatDeliveryPreferences(preferences);
  assert.match(section, /应用的文件导出权限、记录查看权限和字段查看权限/);
  assert.match(section, /明细和图表均无法启动导出/);
  assert.match(section, /下载并解析实际 CSV/);
  assert.match(section, /确认样本修订未变/);
  assert.doesNotMatch(formatDeliveryPreferences({ presets: [key], permissions: 'app' }), /指定岗位导出明细和汇总/);
});

test('offers explicit app structure without changing requests that leave it automatic', () => {
  const automatic = formatDeliveryPreferences();
  assert.doesNotMatch(automatic, /应用结构/);
  assert.equal(formatDeliveryPreferences({ appStructure: 'three' }), automatic);
  assert.match(formatDeliveryPreferences({ appStructure: 'single' }), /应用结构：集中在一个 App/);
  assert.match(formatDeliveryPreferences({ appStructure: 'multiple' }), /应用结构：多个 App 分工/);
});

test('keeps the shared catalog preset compatible with the selected app structure', () => {
  const presets = ['sharedCatalog', 'roleSpecificLists'];
  const multiple = formatDeliveryPreferences({ presets, appStructure: 'multiple' });
  assert.match(multiple, /交付预设：共用资料目录，登记时按编号带出/);
  assert.match(multiple, /旧单保留已带出的值/);
  assert.match(multiple, /不存在的编号时保存被拒/);
  assert.match(multiple, /普通登记员从交付 Space 确认目录只读，并实测取值后保存业务单/);
  const catalog = deliveryPresets.find(({ key }) => key === 'sharedCatalog');
  assert.match(catalog.acceptance[1], /マスターが閲覧専用/);
  assert.match(catalog.acceptance[2], /catalog is read-only/);
  const single = formatDeliveryPreferences({ presets, appStructure: 'single' });
  assert.doesNotMatch(single, /共用资料目录|旧单主动重取/);
  assert.match(single, /各岗位从自己的待办列表开始/);
});

test('keeps the original description and replaces an already appended section on retry', () => {
  const original = '审批采购申请\n\n说明正文\n';
  const first = formatDeliveryPreferences();
  const second = formatDeliveryPreferences({ testing: 'regression' });
  const once = attachDeliveryPreferences(original, first);
  assert.equal(once, `${original}\n\n${first}`);
  assert.equal(attachDeliveryPreferences(once, first), once);
  assert.equal(attachDeliveryPreferences(once, second, first), `${original}\n\n${second}`);
  const edit = '\n\n补充：需要区分紧急采购';
  assert.equal(attachDeliveryPreferences(once + edit, second, first), `${original}${edit}\n\n${second}`);
  assert.equal(attachDeliveryPreferences('已重写需求', second, first), `已重写需求\n\n${second}`);
});

test('leaves an empty description empty for native validation', () => {
  const section = formatDeliveryPreferences();
  assert.equal(attachDeliveryPreferences(undefined, section), undefined);
  assert.equal(attachDeliveryPreferences('   ', section), '   ');
  assert.equal(attachDeliveryPreferences(`\n\n${section}`, section), '');
});
