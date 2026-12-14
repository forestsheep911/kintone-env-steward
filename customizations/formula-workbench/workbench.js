const phases = ['A', 'B', 'Disperser', 'Pre-mix', 'Kneader'];
const byId = (name) => document.getElementById('fw-' + name);
const form = byId('form');
const stages = byId('stages');
const feedback = byId('feedback');
const preview = byId('preview');
const sections = new Map();
let rows = [];
let sequence = 0;
let result;
let pending;
let edited = false;

function node(tag, { text, className } = {}) {
  const element = document.createElement(tag);
  if (text) element.textContent = text;
  if (className) element.className = className;
  return element;
}

function button(text, run) {
  const control = node('button', { text, className: 'fw-secondary' });
  control.type = 'button';
  control.addEventListener('click', run);
  return control;
}

function field(text, input) {
  const label = node('label', { text });
  label.append(input);
  return label;
}

function makeRow(phase, material = '', role = '普通', dosage = '') {
  return { line_key: 'L' + ++sequence, phase, material, role, dosage };
}

function invalidate() {
  pending?.abort();
  pending = undefined;
  result = undefined;
  preview.disabled = false;
  byId('summary').hidden = true;
  feedback.replaceChildren();
  delete feedback.dataset.kind;
}

function edit() {
  edited = true;
  invalidate();
}

function renderStage(phase, focusKey) {
  const container = sections.get(phase);
  const stageRows = rows.filter((row) => row.phase === phase);
  const controls = new Map();
  container.replaceChildren();
  if (!stageRows.length) container.append(node('div', { text: '暂无组分', className: 'fw-empty' }));
  for (const row of stageRows) {
    const line = node('div', { className: 'fw-row' });
    const material = node('input');
    material.value = row.material;
    material.maxLength = 128;
    material.required = true;
    material.addEventListener('input', () => { row.material = material.value; });
    controls.set(row.line_key, material);
    const role = node('select');
    for (const value of phase === 'A' ? ['普通', '平衡'] : ['普通']) {
      role.add(new Option(value, value));
    }
    role.value = row.role;
    const dosage = node('input');
    dosage.inputMode = 'decimal';
    dosage.value = row.dosage;
    const syncDosage = () => {
      const balancing = row.role === '平衡';
      dosage.readOnly = balancing;
      dosage.required = !balancing;
      dosage.placeholder = balancing ? '校验时计算' : '0.000';
      dosage.value = balancing ? '' : row.dosage;
    };
    syncDosage();
    role.addEventListener('change', () => {
      row.role = role.value;
      syncDosage();
      edit();
    });
    dosage.addEventListener('input', () => { row.dosage = dosage.value; });
    const remove = button('移除', () => {
      const index = stageRows.indexOf(row);
      const next = stageRows[index + 1] ?? stageRows[index - 1];
      rows = rows.filter((entry) => entry !== row);
      edit();
      renderStage(phase, next?.line_key);
      if (!next) container.previousElementSibling.querySelector('button').focus();
    });
    remove.setAttribute('aria-label', '移除 ' + phase + ' 阶段组分 ' + row.line_key);
    line.append(field('材料代号', material), field('组分角色', role), field('比例（%）', dosage), remove);
    container.append(line);
  }
  controls.get(focusKey)?.focus();
}

function report(text, issues = []) {
  feedback.dataset.kind = 'error';
  feedback.replaceChildren(node('p', { text }));
  if (issues.length) {
    const list = node('ul');
    for (const issue of issues) {
      const match = /^\/components\/(\d+)/.exec(issue.path);
      const row = match && rows[Number(match[1])];
      const label = row ? row.phase + ' 阶段组分 ' + row.line_key + '：' : '';
      list.append(node('li', { text: label + issue.message }));
    }
    feedback.append(list);
  }
}

for (const phase of phases) {
  const stage = node('section', { className: 'fw-stage' });
  const header = node('div', { className: 'fw-stage-head' });
  const title = node('h3', { text: '阶段 ' + phase });
  title.id = 'fw-stage-' + phase;
  stage.setAttribute('aria-labelledby', title.id);
  const add = button('添加组分', () => {
    if (rows.length >= 30) {
      report('每份配方最多 30 条组分。');
      return;
    }
    const row = makeRow(phase);
    rows.push(row);
    edit();
    renderStage(phase, row.line_key);
  });
  add.setAttribute('aria-label', '添加 ' + phase + ' 阶段组分');
  header.append(title, add);
  const container = node('div', { className: 'fw-rows' });
  sections.set(phase, container);
  stage.append(header, container);
  stages.append(stage);
}

function renderRows() {
  for (const phase of phases) renderStage(phase);
}

function loadExample() {
  form.elements.family.value = 'DEMO-FORMULA';
  form.elements.version.value = '1';
  form.elements.product.value = '虚构示例配方';
  sequence = 0;
  rows = [
    makeRow('A', '样本材料 A1', '普通', '33.333'),
    makeRow('A', '样本平衡材料', '平衡'),
    makeRow('B', '样本材料 B1', '普通', '33.333'),
  ];
  edited = false;
  invalidate();
  renderRows();
  form.elements.family.focus();
}

const replaceDialog = byId('replace');
byId('example').addEventListener('click', () => {
  if (edited) replaceDialog.showModal();
  else loadExample();
});
byId('keep').addEventListener('click', () => replaceDialog.close());
byId('load').addEventListener('click', () => {
  replaceDialog.close();
  loadExample();
});

function dosageText(value) {
  const trimmed = value.trim();
  const match = /^(-?)(0|[1-9]\d{0,11})(?:\.(\d{1,3}))?$/.exec(trimmed);
  return match ? match[1] + match[2] + '.' + (match[3] ?? '').padEnd(3, '0') : trimmed;
}

function payload() {
  const version = form.elements.version.value.trim();
  return {
    family: form.elements.family.value.trim(),
    version: /^\d{1,6}$/.test(version) ? Number(version) : null,
    product: form.elements.product.value.trim(),
    components: rows.map(({ dosage, ...row }) => ({
      ...row,
      material: row.material.trim(),
      ...(row.role === '普通' ? { dosage: dosageText(dosage) } : {}),
    })),
  };
}

form.addEventListener('input', edit);
form.addEventListener('submit', async (event) => {
  event.preventDefault();
  invalidate();
  const request = new AbortController();
  pending = request;
  preview.disabled = true;
  feedback.textContent = '正在校验配方…';
  try {
    const response = await fetch('/api/preview', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload()),
      signal: request.signal,
    });
    const body = await response.json();
    if (pending !== request) return;
    if (!response.ok || body.kind !== 'previewed') {
      report(body.message ?? '校验失败，请稍后重试。', body.issues);
      return;
    }
    result = body;
    byId('balance').textContent = body.balance + '%';
    byId('total').textContent = body.total + '%';
    byId('summary').hidden = false;
    feedback.textContent = '校验通过，可以下载执行输入。';
  } catch {
    if (pending === request) report('无法完成校验，请确认配方工作台仍在运行后重试。');
  } finally {
    if (pending === request) {
      pending = undefined;
      preview.disabled = false;
    }
  }
});

for (const [key, name] of [['preparation', 'formula-prepare.json'], ['command', 'formula-balance.json']]) {
  byId(key).addEventListener('click', () => {
    if (!result) return;
    const url = URL.createObjectURL(new Blob([JSON.stringify(result[key], null, 2) + '\n'], { type: 'application/json' }));
    const download = node('a');
    download.href = url;
    download.download = name;
    download.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
}

rows = [makeRow('A', '', '普通'), makeRow('A', '', '平衡')];
renderRows();
