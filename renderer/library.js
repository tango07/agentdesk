// "Plugins & skills" page: skills (included, installed from Anthropic, created by you),
// connectors (MCP servers) and plugins. Uses helpers defined in app.js ($, askText, placeMenu...).

let lib = { skills: [], plugins: [], connectors: [], presets: [] };
let libTab = 'all';
let libQuery = '';

function showLibrary(show) {
  $('library').classList.toggle('hidden', !show);
  if (show) refreshLibrary();
}
async function refreshLibrary() {
  lib = await window.api.library();
  renderLibrary();
  refreshHeader();   // keeps the "N skills loaded" count in the sidebar current
}

// ---------- small popup menu next to a button ----------
function popMenu(anchor, items) {
  const el = $('ctx-menu');
  closeCtxMenu();
  el.innerHTML = '';
  for (const it of items) {
    const b = document.createElement('button');
    b.className = 'ctx-item' + (it.danger ? ' danger' : '');
    b.textContent = it.label;
    b.onclick = (e) => { e.stopPropagation(); closeCtxMenu(); it.run(); };
    el.appendChild(b);
  }
  el.classList.remove('hidden');
  placeMenu(anchor);
}

// ---------- the list ----------
function switchEl(checked, onChange) {
  const l = document.createElement('label');
  l.className = 'switch';
  const i = document.createElement('input');
  i.type = 'checkbox';
  i.checked = checked;
  i.onchange = () => onChange(i.checked);
  const s = document.createElement('span');
  l.append(i, s);
  l.onclick = (e) => e.stopPropagation();
  return l;
}

function libRow({ icon, title, sub, status, statusBad, enabled, onToggle, actions, onOpen }) {
  const row = document.createElement('div');
  row.className = 'lib-row';
  const ic = document.createElement('div');
  ic.className = 'lib-icon';
  ic.textContent = icon;
  const meta = document.createElement('div');
  meta.className = 'lib-meta';
  const t = document.createElement('div');
  t.className = 'lib-name';
  t.textContent = title;
  const s = document.createElement('div');
  s.className = 'lib-sub';
  s.textContent = sub;
  meta.append(t, s);
  if (status) {
    const st = document.createElement('div');
    st.className = 'lib-sub' + (statusBad ? ' bad' : '');
    st.textContent = status;
    meta.appendChild(st);
  }
  const ctrl = document.createElement('div');
  ctrl.className = 'lib-ctrl';
  if (onToggle) ctrl.appendChild(switchEl(enabled, onToggle));
  const more = document.createElement('button');
  more.className = 'icon-btn lib-more';
  more.textContent = '⋯';
  more.title = 'Options';
  more.onclick = (e) => { e.stopPropagation(); popMenu(more.getBoundingClientRect(), actions); };
  ctrl.appendChild(more);
  row.append(ic, meta, ctrl);
  if (onOpen) { row.classList.add('clickable'); row.onclick = onOpen; }
  return row;
}

const originLabel = (k) => (k.origin === 'anthropic' ? 'From Anthropic' : k.origin === 'agentdesk' ? 'Sample from AgentDesk' : 'Created by you');

function skillRow(k) {
  return libRow({
    icon: '📄', title: k.name,
    sub: `Skill · ${originLabel(k)}${k.license ? ' · ' + k.license : ''}`,
    enabled: k.enabled,
    onToggle: async (on) => { await window.api.toggleSkill(k.folder, on); refreshHeader(); },
    onOpen: () => openSkillModal(k.editable ? 'edit' : 'view', k),
    actions: [
      { label: k.editable ? 'Edit' : 'View', run: () => openSkillModal(k.editable ? 'edit' : 'view', k) },
      { label: 'Remove', danger: true, run: async () => {
        if (!confirm(`Remove the skill "${k.name}"? Its folder is deleted.`)) return;
        await window.api.removeSkill(k.folder);
        refreshLibrary();
      } },
    ],
  });
}

function connectorRow(c) {
  const where = c.type === 'remote' ? 'Remote · ' + (() => { try { return new URL(c.url).host; } catch { return c.url; } })() : 'Local · ' + c.command;
  const status = !c.enabled ? 'Off'
    : c.status === 'connected' ? `✓ Connected · ${c.tools} tool(s)`
    : c.status === 'error' ? `✗ ${c.error}`
    : '… Connecting';
  return libRow({
    icon: '🔌', title: c.name, sub: `Connector · ${where}`, status, statusBad: c.enabled && c.status === 'error',
    enabled: c.enabled,
    onToggle: async (on) => { await window.api.toggleConnector(c.name, on); refreshLibrary(); },
    onOpen: () => openConnectorModal(c),
    actions: [
      { label: 'Edit', run: () => openConnectorModal(c) },
      { label: 'Reconnect', run: async () => { await window.api.reloadConnectors(); refreshLibrary(); } },
      { label: 'Remove', danger: true, run: async () => {
        if (!confirm(`Remove the connector "${c.name}"?`)) return;
        await window.api.removeConnector(c.name);
        refreshLibrary();
      } },
    ],
  });
}

function pluginRow(p) {
  const mcp = p.mcp.map((m) => (m.status === 'connected' ? `✓ ${m.name}` : m.status === 'error' ? `✗ ${m.name}: ${m.error}` : `… ${m.name}`)).join('  ');
  return libRow({
    icon: '🧩', title: p.name + (p.version ? ' v' + p.version : ''),
    sub: ['Plugin', p.description, `${p.skills} skill(s)`, `${p.agents} agent(s)`].filter(Boolean).join(' · '),
    status: p.enabled ? mcp : 'Off', statusBad: /✗/.test(mcp),
    enabled: p.enabled,
    onToggle: async (on) => { await window.api.togglePlugin(p.name, on); refreshLibrary(); },
    actions: [{ label: 'Remove', danger: true, run: async () => {
      if (!confirm(`Remove the plugin "${p.name}"? Its files are deleted.`)) return;
      await window.api.removePlugin(p.id);
      refreshLibrary();
    } }],
  });
}

function renderLibrary() {
  const q = libQuery.trim().toLowerCase();
  const match = (...parts) => !q || parts.join(' ').toLowerCase().includes(q);
  const showSkills = libTab === 'all' || libTab === 'skills';
  const showConn = libTab === 'all' || libTab === 'connectors';
  const showPlugins = libTab === 'all';

  const included = showSkills ? lib.skills.filter((k) => k.origin !== 'user' && match(k.name, k.description)) : [];
  const mine = [];
  if (showSkills) lib.skills.filter((k) => k.origin === 'user' && match(k.name, k.description)).forEach((k) => mine.push(skillRow(k)));
  if (showConn) lib.connectors.filter((c) => match(c.name, c.url, c.command)).forEach((c) => mine.push(connectorRow(c)));
  if (showPlugins) lib.plugins.filter((p) => match(p.name, p.description)).forEach((p) => mine.push(pluginRow(p)));

  const el = $('lib-list');
  el.innerHTML = '';
  const section = (label, rows, hint) => {
    const h = document.createElement('div');
    h.className = 'lib-section';
    h.textContent = label;
    el.appendChild(h);
    if (!rows.length && hint) { const e = document.createElement('div'); e.className = 'muted small lib-empty'; e.textContent = hint; el.appendChild(e); }
    rows.forEach((r) => el.appendChild(r));
  };
  if (included.length) section('Included', included.map(skillRow));
  if (mine.length || !q) {
    section('Yours', mine, libTab === 'connectors' ? 'No connectors yet. Use Add → Add connector.' : 'Nothing here yet. Use Add to create a skill, add a connector or install a plugin.');
  }
  if (q && !included.length && !mine.length) {
    const e = document.createElement('div');
    e.className = 'muted lib-empty';
    e.textContent = 'No matches.';
    el.appendChild(e);
  }
}

// ---------- page controls ----------
$('open-library').onclick = () => showLibrary(true);
$('lib-back').onclick = () => showLibrary(false);
$('convo-list').addEventListener('click', () => showLibrary(false));
$('new-chat').addEventListener('click', () => showLibrary(false));
$('lib-search').oninput = (e) => { libQuery = e.target.value; renderLibrary(); };
document.querySelectorAll('#lib-tabs button').forEach((b) => {
  b.onclick = () => {
    libTab = b.dataset.tab;
    document.querySelectorAll('#lib-tabs button').forEach((x) => x.classList.toggle('on', x === b));
    renderLibrary();
  };
});

const addMenu = $('lib-add-menu');
$('lib-add').onclick = (e) => { e.stopPropagation(); addMenu.classList.toggle('hidden'); };
document.addEventListener('click', () => addMenu.classList.add('hidden'));
$('add-create-skill').onclick = () => openSkillModal('create');
$('add-anthropic').onclick = () => openCatalog(false);
$('add-import-skill').onclick = async () => {
  const r = await window.api.importSkill();
  if (r && !r.ok) alert(r.error);
  refreshLibrary();
};
$('add-connector').onclick = () => openConnectorModal(null);
$('add-plugin').onclick = async () => {
  const r = await window.api.installPlugin();
  if (r && !r.ok) alert(r.error);
  refreshLibrary();
};

// ---------- skill create / edit / view ----------
function splitSkillText(text) {
  const m = String(text || '').match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!m) return { description: '', body: String(text || '') };
  const d = m[1].match(/^description:\s*(.*)$/m);
  return { description: d ? d[1].replace(/^["']|["']$/g, '').trim() : '', body: m[2].replace(/^\s+/, '') };
}

async function openSkillModal(mode, skill) {
  const m = $('skill-modal');
  const readOnly = mode === 'view';
  $('sk-title').textContent = mode === 'create' ? 'Create skill' : readOnly ? `Skill: ${skill.name}` : `Edit skill: ${skill.name}`;
  $('sk-draft').classList.toggle('hidden', mode !== 'create');
  $('sk-err').textContent = '';
  $('sk-idea').value = '';
  $('sk-name').value = skill ? skill.name : '';
  $('sk-name').disabled = mode !== 'create';
  $('sk-desc').value = skill ? skill.description : '';
  $('sk-body').value = '';
  for (const id of ['sk-desc', 'sk-body']) $(id).readOnly = readOnly;
  $('sk-save').classList.toggle('hidden', readOnly);
  $('sk-cancel').textContent = readOnly ? 'Close' : 'Cancel';
  if (skill) {
    const text = await window.api.readSkill(skill.folder);
    const parts = splitSkillText(text);
    $('sk-desc').value = parts.description || skill.description;
    $('sk-body').value = parts.body;
  }
  m.classList.remove('hidden');
  (mode === 'create' ? $('sk-idea') : $('sk-desc')).focus();

  $('sk-cancel').onclick = () => m.classList.add('hidden');
  $('sk-draft-btn').onclick = async () => {
    const idea = $('sk-idea').value.trim();
    if (!idea) { $('sk-err').textContent = 'Describe what the skill should do first.'; return; }
    $('sk-draft-btn').disabled = true;
    $('sk-draft-btn').textContent = 'Drafting…';
    $('sk-err').textContent = '';
    const r = await window.api.draftSkill(idea);
    $('sk-draft-btn').disabled = false;
    $('sk-draft-btn').textContent = 'Draft';
    if (!r.ok) { $('sk-err').textContent = r.error; return; }
    $('sk-name').value = r.skill.name;
    $('sk-desc').value = r.skill.description;
    $('sk-body').value = r.skill.body;
  };
  $('sk-save').onclick = async () => {
    const r = mode === 'create'
      ? await window.api.createSkill({ name: $('sk-name').value, description: $('sk-desc').value, body: $('sk-body').value })
      : await window.api.updateSkill(skill.folder, $('sk-desc').value, $('sk-body').value);
    if (!r.ok) { $('sk-err').textContent = r.error; return; }
    m.classList.add('hidden');
    refreshLibrary();
  };
}

// ---------- Anthropic catalog ----------
let catalog = [];
function renderCatalog() {
  const q = $('cat-search').value.trim().toLowerCase();
  const el = $('cat-list');
  el.innerHTML = '';
  const rows = catalog.filter((s) => !q || (s.name + ' ' + s.description).toLowerCase().includes(q));
  if (!rows.length) { el.innerHTML = '<div class="muted lib-empty">No matches.</div>'; return; }
  for (const s of rows) {
    const row = document.createElement('div');
    row.className = 'cat-row';
    const meta = document.createElement('div');
    meta.className = 'lib-meta';
    const n = document.createElement('div');
    n.className = 'lib-name';
    n.textContent = s.name;
    const d = document.createElement('div');
    d.className = 'lib-sub clamp';
    d.textContent = s.description || 'No description';
    const badge = document.createElement('span');
    badge.className = 'badge ' + (s.license === 'restricted' ? 'bad' : s.license === 'none' ? '' : 'good');
    badge.textContent = s.license === 'none' ? 'No license file' : s.license === 'restricted' ? 'Restricted license' : s.license;
    n.appendChild(badge);
    meta.append(n, d);
    const btn = document.createElement('button');
    btn.textContent = s.installed ? 'Installed' : 'Install';
    btn.disabled = s.installed || s.license === 'restricted';
    if (s.license === 'restricted') btn.title = 'The license does not allow copying this skill';
    btn.onclick = async () => {
      const extra = s.license === 'none' ? '\n\nThis skill has no license file, so check its terms on GitHub if you plan to share it.' : '';
      if (!confirm(`Install "${s.name}" from Anthropic's public repository?\n\nIt may include scripts; the assistant always asks before running anything.${extra}`)) return;
      btn.disabled = true;
      btn.textContent = 'Installing…';
      const r = await window.api.catalogInstall(s.name);
      if (!r.ok) { alert(r.error); btn.disabled = false; btn.textContent = 'Install'; return; }
      s.installed = true;
      renderCatalog();
      refreshLibrary();
    };
    row.append(meta, btn);
    el.appendChild(row);
  }
}
async function openCatalog(force) {
  $('catalog-modal').classList.remove('hidden');
  $('cat-list').innerHTML = '<div class="muted lib-empty">Loading from GitHub…</div>';
  const r = await window.api.catalogList(force);
  if (!r.ok) { $('cat-list').innerHTML = ''; const e = document.createElement('div'); e.className = 'key-msg bad'; e.textContent = r.error; $('cat-list').appendChild(e); return; }
  catalog = r.skills;
  renderCatalog();
}
$('cat-search').oninput = renderCatalog;
$('cat-refresh').onclick = () => openCatalog(true);
$('cat-close').onclick = () => $('catalog-modal').classList.add('hidden');

// ---------- connector add / edit ----------
let cnType = 'local';
function setConnectorType(t) {
  cnType = t;
  $('cn-local').classList.toggle('hidden', t !== 'local');
  $('cn-remote').classList.toggle('hidden', t !== 'remote');
  document.querySelectorAll('#cn-type button').forEach((b) => b.classList.toggle('on', b.dataset.type === t));
}
document.querySelectorAll('#cn-type button').forEach((b) => { b.onclick = () => setConnectorType(b.dataset.type); });

function fillConnector(c) {
  $('cn-name').value = c.name || '';
  setConnectorType(c.type || 'local');
  $('cn-command').value = c.command || '';
  $('cn-args').value = Array.isArray(c.args) ? c.args.map((a) => (/\s/.test(a) ? JSON.stringify(a) : a)).join(' ') : (c.args || '');
  $('cn-env').value = c.env || '';
  $('cn-url').value = c.url || '';
  $('cn-headers').value = c.headers || '';
}

function openConnectorModal(existing) {
  const m = $('connector-modal');
  $('cn-title').textContent = existing ? `Edit connector: ${existing.name}` : 'Add connector';
  $('cn-err').textContent = '';
  fillConnector(existing || { type: 'local' });
  $('cn-presets-wrap').classList.toggle('hidden', !!existing);
  const pr = $('cn-presets');
  pr.innerHTML = '';
  for (const p of lib.presets) {
    const b = document.createElement('button');
    b.textContent = p.label;
    b.title = p.description;
    b.onclick = async () => {
      let folder;
      if (p.needsFolder) { folder = await window.api.pickFolder(); if (!folder) return; }
      const built = await window.api.connectorPreset(p.id, folder);
      if (built) fillConnector(built);
    };
    pr.appendChild(b);
  }
  m.classList.remove('hidden');
  $('cn-name').focus();
  $('cn-cancel').onclick = () => m.classList.add('hidden');
  $('cn-save').onclick = async () => {
    const input = {
      name: $('cn-name').value, type: cnType,
      command: $('cn-command').value, args: $('cn-args').value, env: $('cn-env').value,
      url: $('cn-url').value, headers: $('cn-headers').value,
    };
    $('cn-save').disabled = true;
    const r = await window.api.saveConnector(input, existing ? existing.name : undefined);
    $('cn-save').disabled = false;
    if (!r.ok) { $('cn-err').textContent = r.error; return; }
    m.classList.add('hidden');
    refreshLibrary();
  };
}
