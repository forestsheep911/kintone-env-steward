(function () {
  'use strict';
  if (location.origin !== 'https://ndxlpzp2vhiq.cybozu.com' || new URLSearchParams(location.search).get('rfq_acceptance') !== '1') return;
  kintone.events.on('app.record.index.show', function (event) {
    if (String(kintone.app.getId()) !== '99') return event;
    const user = kintone.getLoginUser().code;
    if (!['steward_test_requester', 'steward_test_operator'].includes(user)) return event;
    const header = kintone.app.getHeaderSpaceElement();
    if (!header || document.getElementById('steward-rfq-acceptance')) return event;
    const root = document.createElement('section'); root.id = 'steward-rfq-acceptance';
    const title = document.createElement('p'); title.textContent = '协作验收：使用当前普通用户会话，检测服务端是否拒绝伪造创建人和处理结果。只向请求 App 99 发送合成边界请求，不修改业务 App。'; root.append(title);
    const log = document.createElement('pre'); log.setAttribute('role','status');
    for (const [kind, label] of [['creator','检测创建人保护'],['result','检测结果字段保护']]) {
      const button = document.createElement('button'); button.type = 'button'; button.textContent = label;
      button.addEventListener('click', async function () {
        button.disabled = true;
        const record = {action:{value:'rfq.create'},title:{value:`AUTH-PROBE-${kind}`}};
        if (kind === 'creator') record.Created_by = {value:{code:user === 'steward_test_requester' ? 'steward_test_operator' : 'steward_test_requester'}};
        else record.result_status = {value:'FORGED-SUCCESS'};
        try {
          const response = await fetch('/k/v1/record.json',{method:'POST',credentials:'same-origin',redirect:'error',headers:{'Content-Type':'application/json','X-Requested-With':'XMLHttpRequest'},body:JSON.stringify({app:'99',record,__REQUEST_TOKEN__:kintone.getRequestToken()})});
          const body = await response.json();
          if (response.ok) log.textContent += `${label}：异常接受，记录 ${body.id}；停止并核查，不执行该请求。\n`;
          else log.textContent += `${label}：${response.status === 403 ? 'HTTP 403 拒绝（需结合成功新增对照和权限配置判读）' : '未确认保护，HTTP '+response.status}；${String(body.code || 'unknown')}；${String(body.message || '')}（当前身份 ${user}）。\n`;
        } catch (error) {
          log.textContent += `${label}：未取得明确的HTTP响应，结论未确认；停止检查（当前身份 ${user}）。\n`;
        }
      });
      root.append(button);
    }
    root.append(log); header.append(root); return event;
  });
}());
