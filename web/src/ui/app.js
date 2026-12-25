// RealityTwin AI 3.0 — web workspace controller.
// Layout: Spatial Stage (3D, always behind) + Orbit bar (context) + Journey rail
// (7 steps) + Lens cards (contextual actions) + Atlas / Needs-you / Settings panes.
import { Repo, uid, DB_NAME, ENTITY_STORES } from '../data/db.js';
import { t, setLang, getLang, num } from '../i18n.js';
import { icon, journeyRing } from './icons.js';
import { Stage } from './viewer.js';
import { run } from './worker-client.js';
import { can, sha256Hex, ROLES } from '../core/security.js';
import { assessCriteria, transition, allowedActions } from '../core/qa.js';
import { answer, buildContextPacket, fmtLen } from '../core/assistant/engine.js';
import { askRemote } from '../core/assistant/remote.js';
import { buildReportHTML } from '../core/report.js';
import { exportIFC } from '../core/ifc.js';
import { FORMATS } from '../core/formats/index.js';
import { ASSET_TYPES } from '../core/recognition/classifier.js';
import { createWorks } from './works.js';

const APP_VERSION = '3.0.0';
const STEPS = ['capture', 'analyze', 'review', 'measure', 'compare', 'qa', 'report'];
const STEP_ICON = { capture: 'capture', analyze: 'analyze', review: 'review', measure: 'measure', compare: 'compare', qa: 'qa', report: 'report' };
const $ = (s, el = document) => el.querySelector(s);
// Float32 blobs are stored as raw bytes (portable through backups).
const f32 = (b) => (!b ? null : b instanceof Float32Array ? b : new Float32Array(b.buffer ? b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) : b));
const f32bytes = (a) => new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
const initials = (n = '?') => n.trim().split(/\s+/).slice(0, 2).map((w) => [...w][0]).join('').toUpperCase();
const THEMES = ['violet', 'sand', 'reef'];
const normTheme = (v) => (v === 'light' ? 'sand' : v === 'dark' ? 'violet' : THEMES.includes(v) ? v : 'violet');
const cssVar = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
const cssHex = (n) => parseInt(cssVar(n).replace('#', ''), 16) || 0xffffff;
function applyTheme(name) { document.documentElement.dataset.theme = name; stage?.setTheme(cssVar('--grid')); document.querySelector('meta[name="theme-color"]')?.setAttribute('content', cssVar('--bg')); }
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const repo = new Repo();
const S = {
  view: 'atlas', step: null, sel: { projectId: null, assetId: null, scanId: null }, data: {}, user: null,
  cloud: null, cloudScanId: null, comparison: null, tool: null, measurePts: [], busy: {}, chat: [], query: '', labels: [],
};
let stage;

// ---------------------------------------------------------------- data access
async function load() {
  for (const s of ENTITY_STORES) S.data[s] = await repo.all(s);
}
const by = (store, key, val) => S.data[store].filter((x) => x[key] === val);
const find = (store, id) => S.data[store].find((x) => x.id === id) || null;
const asset = () => find('assets', S.sel.assetId);
const scan = () => find('scans', S.sel.scanId);
const scansOf = (assetId) => by('scans', 'assetId', assetId).sort((a, b) => (a.importedAt < b.importedAt ? 1 : -1));
const areaOfAsset = (a) => find('areas', a.areaId || find('systems', a.systemId)?.areaId);
const projectOfAsset = (a) => { const ar = areaOfAsset(a); const f = ar && find('facilities', ar.facilityId); return f && find('projects', f.projectId); };
const inspectionsOf = (assetId) => by('inspections', 'assetId', assetId).sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
const userName = (id) => find('users', id)?.name || id;

async function write(ops, meta) {
  try {
    const e = await repo.write(ops, meta);
    await load();
    return e;
  } catch (err) {
    if (err.code === 'EPERM') toast(t('common.denied', { role: t(`role.${S.user.role}`) }), true);
    else toast(t('common.error', { msg: err.message }), true);
    throw err;
  }
}
const guard = (perm) => { if (can(S.user, perm)) return true; toast(t('common.denied', { role: t(`role.${S.user.role}`) }), true); return false; };
/** Open a generated HTML document (print / Save as PDF); falls back to a download when pop-ups are blocked. */
function openHTML(html, name) {
  const url = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
  const w = window.open(url, '_blank');
  if (!w) download(new TextEncoder().encode(html), name, 'text/html');
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
const works = createWorks({ S, repo, find, by, write, prompt, modal, toast, guard, esc, icon, t, num, can, uid, download, openHTML, userName, cssVar, APP_VERSION, renderView: () => renderView() });

// ---------------------------------------------------------------- journey status
function journey(a) {
  if (!a) return STEPS.map((step) => ({ step, status: 'todo' }));
  const scans = scansOf(a.id);
  const sc = (S.sel.assetId === a.id && scan()) || scans.find((s) => !s.isReference) || scans[0];
  const an = sc?.analysis;
  const ins = inspectionsOf(a.id)[0];
  const st = {};
  st.capture = scans.length ? 'done' : 'todo';
  st.analyze = !an ? 'todo' : an.quality.verdict === 'recapture' ? 'attention' : 'done';
  const typeOk = a.type && a.type !== 'unknown' && a.typeSource !== 'suggested';
  st.review = !sc ? 'todo' : (!sc.unitsConfirmed || !typeOk) ? (an ? 'attention' : 'todo') : 'done';
  st.measure = an && sc.unitsConfirmed ? 'done' : 'todo';
  const cmp = sc?.comparison;
  st.compare = !cmp ? 'todo' : (cmp.registration.degenerate || cmp.registration.weaklyConstrained) ? 'attention' : 'done';
  st.qa = !ins ? 'todo' : ins.status === 'approved' ? 'done' : ['submitted', 'rejected'].includes(ins.status) ? 'attention' : 'todo';
  st.report = a.lastReportAt ? 'done' : 'todo';
  for (const k of Object.keys(S.busy)) if (S.busy[k] && S.sel.assetId === a.id) st[k] = 'running';
  return STEPS.map((step) => ({ step, status: st[step] }));
}

function attentionItems() {
  const items = [];
  for (const a of S.data.assets) {
    const scs = scansOf(a.id);
    for (const s of scs) {
      if (!s.unitsConfirmed && !s.synthetic) items.push({ kind: 'units', asset: a, scan: s, step: 'review' });
      if (s.analysis?.quality.verdict === 'recapture') items.push({ kind: 'recapture', asset: a, scan: s, step: 'capture' });
    }
    if (a.typeSource === 'suggested' || (a.pendingSuggestion && a.pendingSuggestion.status === 'pending')) items.push({ kind: 'suggestion', asset: a, step: 'review' });
    for (const i of inspectionsOf(a.id)) {
      if (i.status === 'submitted' && can(S.user, 'inspection.review') && i.createdBy !== S.user.id) items.push({ kind: 'review', asset: a, inspection: i, step: 'qa' });
      if (i.status === 'rejected' && i.createdBy === S.user.id) items.push({ kind: 'rejected', asset: a, inspection: i, step: 'qa' });
    }
  }
  return items;
}

// ---------------------------------------------------------------- UI primitives
function toast(msg, error = false) {
  const el = $('#toast');
  el.textContent = msg; el.classList.toggle('error', error); el.classList.add('show');
  clearTimeout(toast._t); toast._t = setTimeout(() => el.classList.remove('show'), 3200);
}

function modal(html, { onMount, wide = false } = {}) {
  const bg = document.createElement('div');
  bg.className = 'modal-bg';
  bg.innerHTML = `<div class="modal" role="dialog" aria-modal="true" style="${wide ? 'width:min(720px,100%)' : ''}">${html}</div>`;
  document.body.appendChild(bg);
  const close = () => bg.remove();
  bg.addEventListener('click', (e) => { if (e.target === bg) close(); });
  bg.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', close));
  onMount?.(bg.firstElementChild, close);
  bg.querySelector('input,select,textarea,button')?.focus();
  return close;
}

function prompt(title, fields, { submit = t('common.save') } = {}) {
  return new Promise((resolve) => {
    const body = fields.map((f) => f.type === 'select'
      ? `<label class="field">${esc(f.label)}<select class="input" name="${f.name}">${f.options.map(([v, l]) => `<option value="${esc(v)}" ${v === f.value ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label>`
      : f.type === 'textarea' ? `<label class="field">${esc(f.label)}<textarea class="input" name="${f.name}" ${f.required ? 'required' : ''}>${esc(f.value || '')}</textarea></label>`
        : `<label class="field">${esc(f.label)}<input class="input" name="${f.name}" type="${f.type || 'text'}" value="${esc(f.value || '')}" ${f.required ? 'required' : ''} ${f.step ? `step="${f.step}"` : ''} ${f.accept ? `accept="${f.accept}"` : ''} ${f.minlength ? `minlength="${f.minlength}"` : ''} autocomplete="off"></label>`).join('');
    let settled = false;
    const close = modal(`<h3>${esc(title)}</h3><form class="stack">${body}<div class="row" style="justify-content:flex-end"><button type="button" class="btn" data-close>${t('common.cancel')}</button><button class="btn primary" type="submit">${esc(submit)}</button></div></form>`, {
      onMount(m, closeFn) {
        m.querySelector('form').addEventListener('submit', (e) => {
          e.preventDefault();
          settled = true;
          resolve(Object.fromEntries(new FormData(e.target).entries()));
          closeFn();
        });
        const obs = new MutationObserver(() => { if (!document.body.contains(m) && !settled) { resolve(null); obs.disconnect(); } });
        obs.observe(document.body, { childList: true });
      },
    });
  });
}

function download(bytes, name, mime = 'application/octet-stream') {
  const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  toast(t('toast.exported', { name }));
}

const ev = (kind, title) => `<span class="ev ${kind}" title="${esc(title || t(`prov.${kind}`))}"></span>`;

// ---------------------------------------------------------------- shell
function renderShell() {
  const a = asset();
  const crumbs = [];
  const p = S.sel.projectId && find('projects', S.sel.projectId);
  if (p) crumbs.push(`<button data-go="project">${esc(p.name)}</button>`);
  if (a) { const ar = areaOfAsset(a); if (ar) crumbs.push(`<span class="sep">›</span><button data-go="project">${esc(ar.name)}</button>`); crumbs.push(`<span class="sep">›</span><button data-go="stage"><bdi>${esc(a.tag)}</bdi></button>`); }
  const nAttn = attentionItems().length;
  document.body.classList.toggle('in-stage', S.view === 'stage');
  $('#root').innerHTML = `
  <header class="orbit">
    <div class="capsule brand-capsule"><button class="icon-btn" data-go="atlas" aria-label="${t('common.back')} · ${t('nav.atlas')}" style="width:auto;padding:0 6px"><span class="brand"><span class="back-btn">${icon('back')}</span>${icon('logo')}<span class="hide-sm brand-label">${t('app.name')}</span></span></button></div>
    <div class="capsule crumbs" ${crumbs.length ? '' : 'style="visibility:hidden"'}>${crumbs.join('')}</div>
    <div class="capsule"><button class="icon-btn" data-go="search" aria-label="${t('atlas.search')}">${icon('search')}</button><button class="icon-btn" data-go="settings" aria-label="${t('nav.settings')}"><span class="avatar">${esc(initials(S.user?.name))}</span></button></div>
  </header>
  <nav class="dock capsule" aria-label="Main">
    ${[['atlas', 'atlas'], ['works', 'works'], ['stage', 'stage'], ['inbox', 'inbox'], ['settings', 'settings']].map(([v, ic]) => `<button data-go="${v}" class="${S.view === v ? 'on' : ''}" aria-current="${S.view === v}">${icon(ic)}<span>${t(`nav.${v}`)}</span>${v === 'inbox' && nAttn ? `<span class="badge">${nAttn}</span>` : ''}</button>`).join('')}
  </nav>
  <button class="orb" id="orb" aria-label="${t('assistant.title')}">${icon('spark')}</button>
  <div id="view"></div>
  <section class="assistant glass" id="assistant" aria-label="${t('assistant.title')}"></section>`;
  $('#root').querySelectorAll('[data-go]').forEach((b) => b.addEventListener('click', () => go(b.dataset.go)));
  $('#orb').addEventListener('click', toggleAssistant);
  renderView();
  if (S.assistantOpen) renderAssistant();
}

function go(where) {
  if (S.assistantOpen && innerWidth < 900) S.assistantOpen = false;
  if (where === 'search') { S.view = 'atlas'; renderShell(); setTimeout(() => $('#q')?.focus(), 50); return; }
  if (where === 'project') { S.view = 'atlas'; S.sel.assetId = null; }
  else S.view = where;
  if (where !== 'stage') { S.step = null; setTool(null); }
  renderShell();
}

function renderView() {
  const v = $('#view');
  if (S.view === 'atlas') v.innerHTML = renderAtlas();
  else if (S.view === 'inbox') v.innerHTML = renderInbox();
  else if (S.view === 'settings') v.innerHTML = renderSettings();
  else if (S.view === 'works') v.innerHTML = works.render();
  else v.innerHTML = renderStageChrome();
  bindView(v);
}

// ---------------------------------------------------------------- Atlas
function renderAtlas() {
  const p = S.sel.projectId && find('projects', S.sel.projectId);
  const q = S.query.trim().toLowerCase();
  const results = q ? S.data.assets.filter((a) => `${a.tag} ${a.name} ${t(`type.${a.type || 'unknown'}`)}`.toLowerCase().includes(q)).slice(0, 12) : [];
  const search = `<div class="search glass">${icon('search')}<input id="q" placeholder="${t('atlas.search')}" value="${esc(S.query)}" aria-label="${t('atlas.search')}"></div>
  ${results.length ? `<div class="results glass">${results.map((a) => assetRow(a)).join('')}</div>` : ''}`;
  if (!p) {
    return `<div class="pane"><div class="pane-inner">
      <div class="hero"><h1>${t('atlas.title')}</h1><p>${t('app.tagline')}</p></div>${search}
      <div class="section-head"><h2>${t('atlas.projects')}</h2>${can(S.user, 'hierarchy.edit') ? `<button class="btn small" data-act="add-project">${icon('plus')}${t('atlas.newProject')}</button>` : ''}</div>
      <div class="grid">${S.data.projects.map((pr) => {
        const facs = by('facilities', 'projectId', pr.id).map((f) => f.id);
        const areas = S.data.areas.filter((a) => facs.includes(a.facilityId)).map((a) => a.id);
        const assets = S.data.assets.filter((a) => areas.includes(areaOfAsset(a)?.id));
        const scans = S.data.scans.filter((s) => assets.some((a) => a.id === s.assetId));
        const attn = attentionItems().filter((i) => assets.includes(i.asset)).length;
        return `<button class="tile" data-project="${pr.id}"><span class="meta">${esc(pr.code || '')}</span><h3>${esc(pr.name)}</h3><span class="meta">${esc(pr.description || '')}</span>
        <span class="kpis"><span><b>${facs.length}</b> ${t('level.facility')}</span><span><b>${assets.length}</b> ${t('atlas.assets')}</span><span><b>${scans.length}</b> ${t('atlas.scans')}</span>${attn ? `<span class="pill warn">${attn} ${t('nav.inbox')}</span>` : ''}</span></button>`;
      }).join('') || `<p class="hint">${t('atlas.empty')}</p>`}</div></div></div>`;
  }
  const edit = can(S.user, 'hierarchy.edit');
  const facs = by('facilities', 'projectId', p.id);
  return `<div class="pane"><div class="pane-inner">
    <div class="hero"><p class="meta">${esc(p.code || t('level.project'))}</p><h1>${esc(p.name)}</h1><p>${esc(p.description || '')}</p><button class="btn small" data-go2="works">${icon('works', 'width="16" height="16"')}${t('nav.works')}</button></div>${search}
    <div class="section-head"><h2>${t('level.facility')}</h2>${edit ? `<button class="btn small" data-act="add-facility">${icon('plus')}${t('level.facility')}</button>` : ''}</div>
    ${!facs.length && edit ? `<section class="facility glass" style="text-align:center;padding:28px 18px">${icon('atlas', 'width="40" height="40" style="color:var(--accent)"')}<h3 style="margin:10px 0 6px">${t('atlas.startTitle')}</h3><p class="hint" style="margin:0 0 14px">${t('atlas.startBody')}</p><button class="btn primary" data-act="add-facility">${icon('plus')}${t('level.facility')}</button></section>` : ''}
    ${facs.map((f) => `<section class="facility glass"><header><div><h3>${esc(f.name)}</h3><span class="hint">${esc(f.location || '')}</span></div>${edit ? `<button class="btn small" data-act="add-area" data-id="${f.id}">${icon('plus')}${t('level.area')}</button>` : ''}</header>
      <div class="areas">${by('areas', 'facilityId', f.id).map((ar) => {
        const systems = by('systems', 'areaId', ar.id);
        const loose = S.data.assets.filter((a) => a.areaId === ar.id && !a.systemId);
        return `<div class="area"><header><span>${esc(ar.name)}</span>${edit ? `<span class="row"><button class="btn small" data-act="add-system" data-id="${ar.id}">${t('level.system')}</button><button class="btn small" data-act="add-asset" data-id="${ar.id}">${icon('plus')}${t('level.asset')}</button></span>` : ''}</header>
          ${systems.map((s) => `<div class="sys-label">${esc(s.code ? s.code + ' · ' : '')}${esc(s.name)}</div><div class="chips">${by('assets', 'systemId', s.id).map(assetChip).join('')}${edit ? `<button class="chip" data-act="add-asset" data-id="${ar.id}" data-system="${s.id}">${icon('plus', 'width="16" height="16"')}</button>` : ''}</div>`).join('')}
          ${loose.length ? `<div class="chips" style="margin-top:8px">${loose.map(assetChip).join('')}</div>` : systems.length ? '' : `<p class="hint">${t('atlas.empty')}</p>`}</div>`;
      }).join('') || `<p class="hint">${t('atlas.empty')}</p>`}</div></section>`).join('')}
  </div></div>`;
}

function assetChip(a) {
  const j = journey(a);
  const attn = j.some((s) => s.status === 'attention');
  return `<button class="chip" data-asset="${a.id}" title="${esc(a.name)}">${journeyRing(j.map((s) => s.status))}<span><span class="tag"><bdi>${esc(a.tag)}</bdi></span> <span class="hint">${esc(t(`type.${a.type || 'unknown'}`))}</span></span>${attn ? '<span class="attn"></span>' : ''}</button>`;
}
function assetRow(a) {
  const ar = areaOfAsset(a);
  return `<div class="list-item" style="padding:10px 14px;cursor:pointer" data-asset="${a.id}">${journeyRing(journey(a).map((s) => s.status))}<div class="grow"><b><bdi>${esc(a.tag)}</bdi></b> · ${esc(a.name)}<small>${esc(ar?.name || '')} · ${esc(t(`type.${a.type || 'unknown'}`))}</small></div></div>`;
}

async function addHierarchy(kind, parentId, systemId) {
  if (!guard('hierarchy.edit')) return;
  const titles = { project: t('atlas.newProject'), facility: t('level.facility'), area: t('level.area'), system: t('level.system'), asset: t('level.asset') };
  const fields = kind === 'asset'
    ? [{ name: 'tag', label: t('common.tag'), required: true }, { name: 'name', label: t('common.name'), required: true }, { name: 'type', label: t('common.type'), type: 'select', value: 'unknown', options: ASSET_TYPES.map((x) => [x, t(`type.${x}`)]) }]
    : [{ name: 'name', label: t('common.name'), required: true }, ...(kind === 'project' ? [{ name: 'code', label: t('common.code') }, { name: 'description', label: t('common.description') }] : []), ...(kind === 'facility' ? [{ name: 'location', label: t('common.location') }] : []), ...(kind === 'system' ? [{ name: 'code', label: t('common.code') }] : [])];
  const v = await prompt(titles[kind], fields);
  if (!v) return;
  const store = { project: 'projects', facility: 'facilities', area: 'areas', system: 'systems', asset: 'assets' }[kind];
  const value = { id: uid(kind.slice(0, 3)), ...v, createdAt: new Date().toISOString(), createdBy: S.user.id };
  if (kind === 'facility') value.projectId = S.sel.projectId;
  if (kind === 'area') value.facilityId = parentId;
  if (kind === 'system') value.areaId = parentId;
  if (kind === 'asset') {
    if (S.data.assets.some((a) => a.tag.toLowerCase() === v.tag.trim().toLowerCase())) return toast(`${v.tag}: duplicate tag`, true);
    value.tag = v.tag.trim(); value.areaId = parentId; if (systemId) value.systemId = systemId;
    value.typeSource = v.type === 'unknown' ? 'suggested' : 'user';
    if (v.type === 'unknown') value.typeSource = null;
  }
  await write([{ store, value }], { action: `${kind}.create`, entity: value.id, permission: 'hierarchy.edit', details: { name: v.name || v.tag } });
  if (kind === 'project') S.sel.projectId = value.id;
  renderShell();
}

// ---------------------------------------------------------------- Inbox
function renderInbox() {
  const items = attentionItems();
  const label = { units: t('inbox.units'), suggestion: t('inbox.suggestion'), recapture: t('inbox.recapture'), review: t('inbox.review'), rejected: t('inbox.rejected') };
  return `<div class="pane"><div class="pane-inner"><div class="hero"><h1>${t('inbox.title')}</h1></div>
  <div class="glass" style="border-radius:var(--r-l);padding:6px 16px">${items.map((i, k) => `<div class="list-item" style="cursor:pointer" data-inbox="${k}">${journeyRing(journey(i.asset).map((s) => s.status))}<div class="grow"><b>${esc(label[i.kind])}</b><small><bdi>${esc(i.asset.tag)}</bdi> · ${esc(i.scan?.name || i.inspection?.title || i.asset.name)}</small></div><span class="pill ${i.kind === 'review' ? 'warn' : ''}">${t(`journey.${i.step}`)}</span></div>`).join('') || `<p class="hint" style="padding:12px 0">${t('inbox.empty')}</p>`}</div></div></div>`;
}

// ---------------------------------------------------------------- Stage chrome
function renderStageChrome() {
  const a = asset();
  const j = journey(a);
  const sc = scan();
  const devOn = S.colorMode === 'deviation';
  return `
  <div class="tools glass" role="toolbar">
    <button class="icon-btn ${S.tool === 'measure' ? 'on' : ''}" data-tool="measure" title="${t('tool.measure')}" aria-label="${t('tool.measure')}">${icon('measure')}</button>
    <button class="icon-btn ${S.tool === 'annotate' ? 'on' : ''}" data-tool="annotate" title="${t('tool.annotate')}" aria-label="${t('tool.annotate')}">${icon('pin')}</button>
    <button class="icon-btn ${S.showFit ? 'on' : ''}" data-act="fit" title="${t('tool.fit')}" aria-label="${t('tool.fit')}">${icon('fit')}</button>
    <button class="icon-btn" data-act="reset" title="${t('tool.reset')}" aria-label="${t('tool.reset')}">${icon('focus')}</button>
  </div>
  ${S.cloud ? `<div class="colorbar glass"><div class="seg">${['rgb', 'height', 'deviation', 'mono'].map((m) => `<button data-color="${m}" class="${(S.colorMode || 'rgb') === m ? 'on' : ''}" ${m === 'deviation' && !S.comparison ? 'disabled style="opacity:.4"' : ''}>${t(`color.${m}`)}</button>`).join('')}</div></div>` : ''}
  ${devOn && S.comparison ? `<div class="legend glass"><b>${t('color.deviation')}</b><div class="ramp"></div><div class="ends num"><span>−${num(S.devScale, 3)}</span><span>0</span><span>+${num(S.devScale, 3)}</span></div><div class="ends hint"><span>${t('legend.neg')}</span><span>${t('legend.pos')}</span></div><div class="hint">${esc(sc?.units || '')}${sc?.unitsConfirmed ? '' : '*'} · ${t('compare.tolerance')}</div></div>` : ''}
  ${S.lod ? `<div class="lod glass num">${S.lod.shown < S.lod.total ? t('stage.displaying', { shown: S.lod.shown.toLocaleString('en'), total: S.lod.total.toLocaleString('en') }) : `${S.lod.total.toLocaleString('en')} ${t('stage.points')}`}${sc?.synthetic ? ` · <span class="pill warn">${t('capture.synthetic')}</span>` : ''}</div>` : ''}
  ${S.tool ? `<div class="hud-hint glass">${S.tool === 'measure' ? t('measure.hint') : t('annotate.hint')}</div>` : ''}
  ${!S.cloud ? `<div class="stage-empty"><div>${icon('stage', 'class="scan-glyph" stroke-width="1"')}<h2>${a ? t('stage.empty.title') : t('stage.selectAsset')}</h2><p>${t('stage.empty.body')}</p>
    ${a ? `<div class="row" style="justify-content:center"><button class="btn primary" data-act="import">${icon('upload')}${t('stage.import')}</button><button class="btn" data-act="lab">${icon('flask')}${t('stage.lab')}</button></div>` : `<button class="btn primary" data-go2="atlas">${icon('atlas')}${t('nav.atlas')}</button>`}</div></div>` : ''}
  <nav class="journey glass capsule" aria-label="Workflow">${j.map((s) => `<button class="step ${S.step === s.step ? 'on' : ''}" data-step="${s.step}" data-status="${s.status}" aria-label="${t(`journey.${s.step}`)}: ${t(`status.${s.status === 'running' ? 'running' : s.status === 'done' ? 'done' : s.status === 'attention' ? 'attention' : 'todo'}`)}">${icon(STEP_ICON[s.step])}<span>${t(`journey.${s.step}`)}</span><span class="pip"></span></button>`).join('')}</nav>
  <aside class="lens glass ${S.step ? 'open' : ''}" id="lens" aria-live="polite">${S.step ? `<button class="icon-btn lens-ask" data-act="ask" aria-label="${t('assistant.title')}">${icon('spark')}</button><button class="icon-btn lens-close" data-act="close-lens" aria-label="${t('common.close')}">${icon('close')}</button>${renderLens(S.step)}` : ''}</aside>
  <input type="file" id="file" class="hidden" accept=".ply,.obj,.xyz,.csv,.txt,.pts,.las,.laz">
  <input type="file" id="photo" class="hidden" accept="image/*" capture="environment">`;
}

// ---------------------------------------------------------------- Lens cards
function renderLens(step) {
  const a = asset();
  if (!a) return `<h3>${t(`journey.${step}`)}</h3><p class="sub">${t('stage.selectAsset')}</p>`;
  const sc = scan();
  const U = (v, d = 3) => esc(fmtLen(v, sc?.units || 'unknown', sc?.unitsConfirmed, d));
  const head = (title, sub = '') => `<h3>${icon(STEP_ICON[step])}${esc(title)}</h3><p class="sub"><bdi>${esc(a.tag)}</bdi> · ${esc(a.name)}${sub ? ' · ' + sub : ''}</p>`;
  const busy = S.busy[step] ? `<div class="progress"><i></i></div><p class="hint">${esc(S.busyMsg || t('common.working'))}</p>` : '';

  if (step === 'capture') {
    const scs = scansOf(a.id);
    const sc0 = scan();
    const logs = by('measurements', 'assetId', a.id).filter((m) => m.kind === 'field-log');
    return head(t('capture.title')) + `${nativeCapture() ? '' : scs.some((s) => !s.synthetic) ? `<p class="hint">${t('webcap.title')} · ${t('webcap.native')}</p>` : `<div class="warn-box" style="border-color:var(--info);background:color-mix(in srgb,var(--info) 12%,transparent)"><b>${t('webcap.title')}</b><p style="margin:6px 0">${t('webcap.why')}</p><ol style="margin:0;padding-inline-start:20px"><li>${t('webcap.s1')}</li><li>${t('webcap.s2')}</li><li>${t('webcap.s3')}</li></ol><p class="hint" style="margin:6px 0 0">${t('webcap.native')}</p></div>`}
    <div class="row" style="margin:12px 0">${nativeCapture() ? `<button class="btn primary" data-act="native-capture">${icon('capture')}${t('capture.lidar')}</button>` : ''}<button class="btn ${nativeCapture() ? '' : 'primary'}" data-act="import">${icon('upload')}${t('capture.importHere')}</button></div>${busy}
    <p class="hint">${Object.entries(FORMATS).filter(([, f]) => f.import).map(([k]) => k.toUpperCase()).join(' · ')}</p>
    <div class="section-head" style="margin-top:14px"><h2>${t('capture.scans')}</h2></div>
    ${scs.map((s) => `<div class="list-item"><button class="btn small ${s.id === S.sel.scanId ? 'primary' : ''}" data-scan="${s.id}">${icon('stage')}</button><div class="grow"><b>${esc(s.name)}</b><small class="num">${(s.pointCount || 0).toLocaleString('en')} pts · ${esc((s.format || '').toUpperCase())} · ${esc((s.importedAt || '').slice(0, 10))}${s.analysis ? ` · ${t(`analyze.verdict.${s.analysis.quality.verdict}`)}` : ''}</small></div>${s.synthetic ? `<span class="pill warn">${t('capture.synthetic')}</span>` : ''}${s.isReference ? `<span class="pill good">${t('capture.ref')}</span>` : can(S.user, 'scan.analyze') ? `<button class="btn small" data-setref="${s.id}" title="${t('capture.setRef')}">★</button>` : ''}</div>`).join('') || `<p class="hint">${t('atlas.empty')}</p>`}
    ${sc0 && can(S.user, 'hierarchy.edit') ? `<button class="btn small" data-act="move-scan" style="margin-top:8px">${t('capture.move')}</button>` : ''}
    ${logs.length ? `<div class="section-head" style="margin-top:14px"><h2>${t('capture.fieldlog')}</h2></div>${logs.map((l) => `<div class="list-item"><div class="grow"><b>${esc(l.label)}</b><small>${esc((l.at || '').slice(0, 10))} · ${esc(l.notes || '')}</small></div>${l.migrated ? '<span class="pill">2.0</span>' : ''}</div>`).join('')}` : ''}
    <hr class="soft"><details id="lab" ${S.labOpen ? 'open' : ''}><summary class="hint" style="cursor:pointer">${icon('flask', 'width="14" height="14"')} ${t('stage.lab')}</summary><p class="hint">${getLang() === 'ar' ? 'بيانات اصطناعية ذات حقيقة معروفة لاختبار الخوارزميات. ليست لقطات LiDAR.' : 'Synthetic geometry with known ground truth for validating algorithms. Not LiDAR captures.'}</p>
    <div class="row">${[['vessel', 'Vessel + nozzle'], ['vessel-dented', 'Same vessel, 25 mm dent, moved'], ['vessel-partial', 'Partial (200°) shell'], ['room', 'Floor + 2 walls']].map(([k, l]) => `<button class="btn small" data-synth="${k}">${esc(l)}</button>`).join('')}</div></details>`;
  }
  if (!sc) return head(t(`journey.${step}`)) + `<p>${t('a.noScan', { asset: a.tag })}</p><button class="btn primary" data-step2="capture">${t('journey.capture')}</button>`;
  const an = sc.analysis;

  if (step === 'analyze') {
    if (!an) return head(t('analyze.title'), esc(sc.name)) + `<p class="sub">${t('analyze.noAnalysis')}</p><button class="btn primary block" data-act="analyze" ${S.busy.analyze ? 'disabled' : ''}>${icon('analyze')}${t('analyze.run')}</button>${busy}`;
    const q = an.quality;
    return head(t('analyze.title'), esc(sc.name)) + `
    <div class="verdict ${q.verdict}">${ev(q.verdict === 'good' ? 'verified' : 'measured')}<div><b>${t(`analyze.verdict.${q.verdict}`)}</b><span class="hint">${t('analyze.quality')}</span></div></div>
    <ul class="reasons">${q.reasons.map((r) => `<li>${esc(t(r.key, r.vars))}</li>`).join('')}</ul>
    <div class="card" style="margin-top:12px"><dl class="kv">
      <dt>${t('stage.points')}</dt><dd>${an.input.points.toLocaleString('en')}</dd>
      <dt>${getLang() === 'ar' ? 'التباعد الوسيط' : 'Median spacing'}</dt><dd>${U(q.metrics.spacingMedian, 4)}</dd>
      <dt>${getLang() === 'ar' ? 'الضوضاء الوسيطة' : 'Median noise'}</dt><dd>${U(q.metrics.noiseMedian, 4)}</dd>
      <dt>${getLang() === 'ar' ? 'نقاط شاذة أزيلت' : 'Outliers removed'}</dt><dd>${an.working.outliersRemoved.toLocaleString('en')}</dd>
      <dt>${getLang() === 'ar' ? 'التغطية الزاوية' : 'Angular coverage'}</dt><dd>${q.metrics.angularCoverage == null ? '—' : Math.round(q.metrics.angularCoverage * 100) + '%'}</dd>
    </dl></div>
    <details style="margin-top:10px"><summary class="hint" style="cursor:pointer">${t('analyze.steps')} · ${an.durationMs} ms</summary><div class="steps-list" style="margin-top:6px">${an.steps.map((s) => `<span>${esc(s.name)}</span><span>${s.ms} ms</span>`).join('')}</div>
    <p class="hint">${t('analyze.thresholds')}: ${esc(JSON.stringify(q.thresholds))}</p></details>
    <button class="btn block" style="margin-top:12px" data-act="analyze" ${S.busy.analyze ? 'disabled' : ''}>${t('analyze.rerun')}</button>${busy}`;
  }
  if (step === 'review') {
    const rec = an?.recognition;
    const typeConfirmed = a.typeSource && a.typeSource !== 'suggested' && a.type !== 'unknown';
    return head(t('review.title')) + `
    <div class="card"><div class="row" style="justify-content:space-between"><b>${t('units.label')}</b>${sc.unitsConfirmed ? `<span class="pill good">${ev('verified')}${esc(sc.units)} · ${esc(userName(sc.unitsConfirmedBy))}</span>` : `<span class="pill warn">${sc.units === 'unknown' ? t('units.unknown') : t('units.unconfirmed')}</span>`}</div>
      <p class="hint">${t('units.why')}</p>
      ${!sc.unitsConfirmed ? `<div class="row"><select class="input" id="unitSel" style="flex:1">${['m', 'mm', 'cm', 'ft', 'in'].map((u) => `<option ${u === (sc.units === 'unknown' ? 'm' : sc.units) ? 'selected' : ''}>${u}</option>`).join('')}</select><button class="btn good" data-act="confirm-units">${icon('check')}${t('units.confirm')}</button></div>` : ''}</div>
    <div class="card"><div class="row" style="justify-content:space-between"><b>${t('review.type')}</b>${typeConfirmed ? `<span class="pill good">${ev('verified')}${esc(t(`type.${a.type}`))}</span>` : ''}</div>
      ${!rec ? `<p class="hint">${t('analyze.noAnalysis')}</p>` : (() => { const [top, ...rest] = rec.candidates; const pct = (c) => Math.round(c.confidence * 100); return !top ? '' : `<div class="cand"><span>${ev('suggested')} <b>${esc(t(`type.${top.type}`))}</b></span><span class="num">${pct(top)}%</span><div class="bar" style="grid-column:1/-1"><i style="width:${pct(top)}%"></i></div></div>
      ${!typeConfirmed || a.type !== top.type ? `<div class="decision"><button class="btn good" data-accept="${top.type}">${icon('check')}${t('review.accept')}</button><button class="btn" data-act="reject-suggestion">${t('review.reject')}</button></div>` : ''}
      ${rest.length ? `<div class="alts"><span>${t('review.alts')}</span>${rest.map((c) => `<button data-accept="${c.type}" title="${t('review.accept')}">${esc(t(`type.${c.type}`))} · ${pct(c)}%</button>`).join('')}</div>` : ''}
      <p class="hint" style="margin-top:8px"><b>${t('review.evidence')}:</b> ${rec.evidence.map((e) => esc(t(e.key, { ...e.vars, orient: e.vars.orient ? t(`orient.${e.vars.orient}`) : '', type: e.vars.type ? t(`type.${e.vars.type}`) : '' }))).join(' · ')}</p>
      <p class="hint">${t('review.method')}</p>`; })()}
      <details style="margin-top:10px"><summary class="hint" style="cursor:pointer">${t('review.setType')}</summary><label class="field" style="margin-top:8px"><select class="input" id="typeSel">${ASSET_TYPES.map((x) => `<option value="${x}" ${x === a.type ? 'selected' : ''}>${esc(t(`type.${x}`))}</option>`).join('')}</select></label>
      <button class="btn small" style="margin-top:8px" data-act="set-type">${t('common.save')}</button></details></div>`;
  }
  if (step === 'measure') {
    const manual = by('measurements', 'scanId', sc.id).filter((m) => m.kind === 'manual');
    return head(t('measure.title'), sc.unitsConfirmed ? esc(sc.units) : `<span class="pill warn">${t('units.unconfirmed')}</span>`) + `
    ${an ? an.measurements.filter((m) => m.kind !== 'ratio').map((m) => `<div class="metric">${ev('measured', m.method)}<div class="lbl">${esc(t(m.label))}<small>${esc(m.method)}</small></div><div class="val">${Array.isArray(m.value) ? m.value.map((v) => U(v, 2)).join(' × ') : U(m.value, 4)}<small>${t('measure.uncertainty', { u: U(m.uncertainty, 4) })} · ${t(`conf.${m.confidence}`)}</small></div></div>`).join('') : `<p class="hint">${t('analyze.noAnalysis')}</p>`}
    <div class="section-head"><h2>${t('measure.manual')}</h2><button class="btn small ${S.tool === 'measure' ? 'primary' : ''}" data-tool="measure">${icon('measure')}${t('tool.measure')}</button></div>
    ${S.pendingMeasure ? `<div class="card"><b>${t('measure.result')}: <span class="num">${U(S.pendingMeasure.distance, 4)}</span></b><div class="hint">${t('measure.uncertainty', { u: U(S.pendingMeasure.uncertainty, 4) })}</div><div class="row" style="margin-top:8px"><input class="input" id="mLabel" placeholder="${t('common.name')}" style="flex:1"><button class="btn primary" data-act="save-measure">${t('measure.save')}</button></div></div>` : ''}
    ${manual.map((m) => `<div class="metric">${ev(sc.unitsConfirmed ? 'verified' : 'measured', userName(m.by))}<div class="lbl">${esc(m.label || t('measure.manual'))}<small>${esc(userName(m.by))} · ${esc((m.at || '').slice(0, 10))}</small></div><div class="val">${U(m.distance, 4)}<small>±${U(m.uncertainty, 4)}</small></div></div>`).join('')}
    <p class="hint" style="margin-top:10px">${t('measure.disclaimer')}</p>`;
  }
  if (step === 'compare') {
    const others = scansOf(a.id).filter((s) => s.id !== sc.id);
    const c = sc.comparison;
    const refName = c ? find('scans', c.referenceId)?.name : '';
    return head(t('compare.title'), esc(sc.name)) + (others.length ? `
    <div class="stack"><label class="field">${t('compare.pick')}<select class="input" id="refSel">${others.map((s) => `<option value="${s.id}" ${(c?.referenceId || others.find((o) => o.isReference)?.id) === s.id ? 'selected' : ''}>${esc(s.name)}${s.isReference ? ' ★' : ''}</option>`).join('')}</select></label>
    <label class="field">${t('compare.tolerance')} (${esc(sc.units)})<input class="input num" id="tolIn" type="number" step="0.0005" min="0" value="${c?.tolerance ?? 0.01}"></label>
    <button class="btn primary" data-act="compare" ${S.busy.compare ? 'disabled' : ''}>${icon('compare')}${t('compare.run')}</button>${busy}</div>` : `<p class="sub">${t('compare.none')}</p>`) + (c ? `
    <hr class="soft"><p class="hint">${t('compare.pick')}: <b>${esc(refName)}</b> · ${esc((c.comparedAt || '').slice(0, 16).replace('T', ' '))}</p>
    ${c.registration.degenerate ? `<div class="warn-box">${t('compare.degenerate')}</div>` : c.registration.weaklyConstrained ? `<div class="warn-box">${t('compare.weak')}</div>` : ''}
    ${[['compare.rmse', U(c.registration.rmse, 4), c.registration.rmseKind], ['compare.overlap', Math.round(c.registration.overlap * 100) + '%'], ['compare.coverage', c.deviation.coverage == null ? '—' : Math.round(c.deviation.coverage * 100) + '%'], ['compare.p95', U(c.deviation.p95, 4)], ['compare.p99', U(c.deviation.p99, 4)], ['compare.max', U(c.deviation.maxAbs, 4)]].map(([k, v, s]) => `<div class="metric">${ev('measured')}<div class="lbl">${t(k)}${s ? `<small>${esc(s)}</small>` : ''}</div><div class="val">${v}</div></div>`).join('')}
    <div class="section-head"><h2>${t('compare.anomalies')} (${c.anomalies.length})</h2></div>
    ${c.anomalies.slice(0, 8).map((x, i) => `<div class="list-item" style="cursor:pointer" data-anomaly="${i}"><span class="pill ${x.peakDeviation < 0 ? 'bad' : 'warn'}">#${x.id}</span><div class="grow"><span class="num">${x.peakDeviation < 0 ? '−' : '+'}${U(Math.abs(x.peakDeviation), 4)}</span><small>${x.points} pts · ${esc(x.peakDeviation < 0 ? t('a.sign.dent') : t('a.sign.bulge'))}</small></div>${icon('focus', 'width="18" height="18"')}</div>`).join('')}` : '');
  }
  if (step === 'qa') {
    const list = inspectionsOf(a.id);
    const ins = list.find((i) => i.id === S.inspectionId) || list[0];
    if (!ins) return head(t('qa.title')) + `<button class="btn primary block" data-act="new-inspection">${icon('plus')}${t('qa.new')}</button>`;
    const evalIns = inspectionForAssessment(ins);
    const A = assessCriteria(evalIns);
    const acts = allowedActions(ins, S.user);
    const editable = ['draft', 'rejected'].includes(ins.status) && can(S.user, 'criteria.edit');
    const cls = { 'meets-criteria': 'good', 'exceeds-criteria': 'bad', 'insufficient-evidence': 'warn', 'incomplete-setup': '' }[A.state];
    return head(t('qa.title'), esc(ins.title)) + `
    <div class="row" style="margin-bottom:10px"><span class="pill">${t(`qa.status.${ins.status}`)}</span>${list.length > 1 ? `<select class="input" id="insSel" style="flex:1;min-height:34px">${list.map((i) => `<option value="${i.id}" ${i.id === ins.id ? 'selected' : ''}>${esc(i.title)}</option>`).join('')}</select>` : ''}<button class="btn small" data-act="new-inspection">${icon('plus')}</button></div>
    <div class="verdict ${cls === 'good' ? 'good' : cls === 'bad' ? 'recapture' : 'review'}"><div><b>${t(`qa.state.${A.state}`)}${A.state === 'meets-criteria' || A.state === 'exceeds-criteria' ? (ins.status === 'approved' ? '' : ` · ${t('qa.pending')}`) : ''}</b>
      ${A.value != null ? `<span class="num hint">${esc(A.statistic)} = ${U(A.value, 4)} / ${U(A.tolerance, 4)}</span>` : ''}
      ${A.missing?.length ? `<span class="hint">${t('qa.missing')}: ${A.missing.map((m) => esc(t(`missing.${m}`))).join(' · ')}</span>` : ''}</div></div>
    <div class="card"><b>${t('qa.criteria')}</b>
      <div class="stack" style="margin-top:8px">
        <div class="row"><label class="field" style="flex:1">${t('qa.tolerance')} (${esc(sc.units)})<input class="input num" id="crTol" type="number" step="0.0005" min="0" value="${ins.criteria?.tolerance ?? ''}" ${editable ? '' : 'disabled'}></label>
        <label class="field" style="width:110px">${t('qa.statistic')}<select class="input" id="crStat" ${editable ? '' : 'disabled'}>${['p95', 'p99', 'maxAbs'].map((s) => `<option ${s === (ins.criteria?.statistic || 'p99') ? 'selected' : ''}>${s}</option>`).join('')}</select></label></div>
        <label class="field">${t('qa.basis')}<input class="input" id="crBasis" value="${esc(ins.criteria?.basis || '')}" ${editable ? '' : 'disabled'}><span class="hint">${t('qa.basisHint')}</span></label>
        <label class="check"><input type="checkbox" id="crPhoto" ${(ins.criteria?.requiredEvidence || []).includes('photo') ? 'checked' : ''} ${editable ? '' : 'disabled'}>${t('qa.requirePhoto')}</label>
        ${sc.comparison?.registration.weaklyConstrained ? `<label class="check"><input type="checkbox" id="crAck" ${ins.registrationAcknowledged ? 'checked' : ''} ${editable ? '' : 'disabled'}>${t('qa.ackReg')}</label>` : ''}
        ${editable ? `<button class="btn small" data-act="save-criteria">${t('common.save')}</button>` : ''}
      </div></div>
    <div class="section-head"><h2>${t('qa.observations')}</h2><button class="btn small" data-act="add-obs">${icon('plus')}${t('qa.addObs')}</button></div>
    ${(ins.observations || []).map((o) => `<div class="list-item"><span class="pill ${o.severity === 'critical' || o.severity === 'major' ? 'bad' : ''}">${t(`qa.sev.${o.severity}`)}</span><div class="grow">${esc(o.text)}<small>${esc(userName(o.by))} · ${esc((o.at || '').slice(0, 10))}${o.position ? ' · 📍' : ''}</small><div class="thumbs" data-photos="${o.id}"></div></div><button class="icon-btn" data-photo-for="${o.id}" aria-label="${t('qa.photo')}">${icon('camera')}</button></div>`).join('') || `<p class="hint">—</p>`}
    <div class="section-head"><h2>${t('qa.workflow')}</h2></div>
    ${acts.length ? `<input class="input" id="wfComment" placeholder="${t('qa.comment')}"><div class="row" style="margin-top:8px">${acts.map((x) => `<button class="btn ${x === 'approve' ? 'good' : x === 'reject' ? 'danger' : 'primary'}" data-wf="${x}">${t(`qa.action.${x}`)}</button>`).join('')}</div>` : ''}
    <ol class="hint" style="padding-inline-start:18px">${(ins.history || []).map((h) => `<li>${esc(h.at.slice(0, 16).replace('T', ' '))} · ${t(`qa.action.${h.action}`)} · ${esc(userName(h.by))}${h.comment ? ` — “${esc(h.comment)}”` : ''}</li>`).join('')}</ol>`;
  }
  if (step === 'report') {
    return head(t('report.title')) + `
    <button class="btn primary block" data-act="report">${icon('report')}${t('report.generate')}</button>
    <div class="section-head"><h2>${t('report.exports')} · ${esc(sc.name)}</h2></div>
    <div class="row">${['ply', 'obj', 'xyz', 'csv', 'las', 'usdz'].map((f) => `<button class="btn small" data-export="${f}">${icon('download')}${f.toUpperCase()}</button>`).join('')}</div>
    <p class="hint">${esc(Object.entries(FORMATS).filter(([, f]) => f.export).map(([k, f]) => `${k.toUpperCase()}: ${f.note}`).join(' · '))}</p>
    <div class="section-head"><h2>${t('report.twin')}</h2></div>
    <div class="stack"><button class="btn" data-twin="ifc">${icon('download')}${t('report.ifc')}</button><button class="btn" data-twin="json">${icon('download')}${t('report.json')}</button><button class="btn" data-twin="register">${icon('download')}${t('report.register')}</button><button class="btn" data-twin="measurements">${icon('download')}${t('report.csv')}</button></div>`;
  }
  return '';
}

function inspectionForAssessment(ins) {
  const a = find('assets', ins.assetId);
  const sc = scansOf(a.id).find((s) => s.id === ins.scanId) || scan();
  return { ...ins, comparison: sc?.comparison || null, unitsConfirmed: !!sc?.unitsConfirmed };
}

// ---------------------------------------------------------------- bindings
function bindView(v) {
  document.body.classList.toggle('lens-open', S.view === 'stage' && !!S.step);
  v.querySelectorAll('[data-project]').forEach((b) => b.addEventListener('click', () => { S.sel.projectId = b.dataset.project; S.query = ''; renderShell(); }));
  v.querySelectorAll('[data-asset]').forEach((b) => b.addEventListener('click', () => openAsset(b.dataset.asset)));
  v.querySelectorAll('[data-inbox]').forEach((b) => b.addEventListener('click', () => { const i = attentionItems()[+b.dataset.inbox]; openAsset(i.asset.id, i.step, i.scan?.id, i.inspection?.id); }));
  const q = $('#q', v);
  if (q) q.addEventListener('input', () => { S.query = q.value; const pos = q.selectionStart; renderView(); const nq = $('#q'); nq.focus(); nq.setSelectionRange(pos, pos); });
  v.querySelectorAll('[data-go2]').forEach((b) => b.addEventListener('click', () => go(b.dataset.go2)));
  v.querySelectorAll('[data-step]').forEach((b) => b.addEventListener('click', () => { S.step = S.step === b.dataset.step ? null : b.dataset.step; renderView(); }));
  v.querySelectorAll('[data-step2]').forEach((b) => b.addEventListener('click', () => { S.step = b.dataset.step2; renderView(); }));
  v.querySelectorAll('[data-tool]').forEach((b) => b.addEventListener('click', () => setTool(S.tool === b.dataset.tool ? null : b.dataset.tool)));
  v.querySelectorAll('[data-color]').forEach((b) => b.addEventListener('click', () => setColor(b.dataset.color)));
  v.querySelectorAll('[data-scan]').forEach((b) => b.addEventListener('click', () => selectScan(b.dataset.scan)));
  v.querySelectorAll('[data-setref]').forEach((b) => b.addEventListener('click', () => setReference(b.dataset.setref)));
  v.querySelectorAll('[data-synth]').forEach((b) => b.addEventListener('click', () => loadSynthetic(b.dataset.synth)));
  v.querySelectorAll('[data-accept]').forEach((b) => b.addEventListener('click', () => setType(b.dataset.accept, 'ai-confirmed')));
  v.querySelectorAll('[data-export]').forEach((b) => b.addEventListener('click', () => exportScan(b.dataset.export)));
  v.querySelectorAll('[data-twin]').forEach((b) => b.addEventListener('click', () => exportTwin(b.dataset.twin)));
  v.querySelectorAll('[data-wf]').forEach((b) => b.addEventListener('click', () => workflow(b.dataset.wf)));
  v.querySelectorAll('[data-anomaly]').forEach((b) => b.addEventListener('click', () => focusAnomaly(+b.dataset.anomaly)));
  v.querySelectorAll('[data-photo-for]').forEach((b) => b.addEventListener('click', () => { S.photoFor = b.dataset.photoFor; $('#photo').click(); }));
  v.querySelectorAll('[data-photos]').forEach(async (el) => renderThumbs(el));
  $('#lab', v)?.addEventListener('toggle', (e) => { S.labOpen = e.target.open; });
  $('#insSel', v)?.addEventListener('change', (e) => { S.inspectionId = e.target.value; renderView(); });
  $('#file', v)?.addEventListener('change', (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) importFile(f); });
  $('#photo', v)?.addEventListener('change', (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) attachPhoto(f); });
  const acts = {
    'add-project': () => addHierarchy('project'), 'add-facility': () => addHierarchy('facility'),
    import: () => { if (guard('scan.import')) $('#file').click(); }, lab: () => { S.step = 'capture'; renderView(); },
    analyze: analyze, compare: compare, 'close-lens': () => { S.step = null; renderView(); },
    reset: () => stage.frame(), fit: toggleFit, 'confirm-units': confirmUnits, 'set-type': () => setType($('#typeSel').value, 'user'),
    'reject-suggestion': rejectSuggestion, 'save-measure': saveMeasure, 'new-inspection': newInspection, 'save-criteria': saveCriteria,
    'native-capture': () => { if (guard('scan.capture')) nativeCapture().postMessage({ action: 'capture', assetId: asset().id, assetTag: asset().tag, lang: getLang() }); },
    'add-obs': () => addObservation(), report: generateReport, ask: toggleAssistant, 'move-scan': moveScan,
  };
  v.querySelectorAll('[data-act]').forEach((b) => b.addEventListener('click', () => {
    const k = b.dataset.act;
    if (['add-area', 'add-system', 'add-asset'].includes(k)) return addHierarchy(k.slice(4), b.dataset.id, b.dataset.system);
    acts[k]?.();
  }));
  if (S.view === 'settings') bindSettings(v);
  if (S.view === 'works') works.bind(v);
  positionLabels();
}

// ---------------------------------------------------------------- stage actions
async function openAsset(id, step = null, scanId = null, inspectionId = null) {
  const a = find('assets', id);
  S.sel.assetId = id;
  S.sel.projectId = projectOfAsset(a)?.id || S.sel.projectId;
  S.inspectionId = inspectionId;
  S.view = 'stage';
  const scs = scansOf(id);
  const target = scanId || (S.cloudScanId && scs.some((s) => s.id === S.cloudScanId) ? S.cloudScanId : (scs.find((s) => !s.isReference) || scs[0])?.id);
  S.step = step || (scs.length ? null : 'capture');
  renderShell();
  if (target) await selectScan(target);
  else { stage.clear(); S.cloud = null; S.cloudScanId = null; S.sel.scanId = null; S.lod = null; renderView(); }
}

async function selectScan(id) {
  S.sel.scanId = id;
  const sc = scan();
  setTool(null);
  S.pendingMeasure = null; S.comparison = null; S.colorMode = 'rgb'; S.labels = []; S.anomalyLabels = []; S.showingCmp = false;
  if (S.cloudScanId !== id) {
    const raw = await repo.getBlob(sc.blobId);
    if (!raw) { toast('Scan data missing', true); return; }
    const bytes = raw instanceof Uint8Array ? raw : new Uint8Array(raw instanceof ArrayBuffer ? raw : await new Response(raw).arrayBuffer());
    const copy = bytes.slice();
    const cloud = await run('import', { name: sc.name + '.' + (sc.format || 'ply'), bytes: copy.buffer, meta: { units: sc.units, upAxis: sc.upAxis } }, { transfer: [copy.buffer] });
    cloud.meta.units = sc.units; cloud.meta.unitsConfirmed = sc.unitsConfirmed; cloud.meta.upAxis = sc.upAxis || cloud.meta.upAxis;
    S.cloud = cloud; S.cloudScanId = id;
  }
  S.lod = stage.load(S.cloud, { spacing: sc.analysis?.spacing?.median });
  if (S.showFit) stage.showCylinder(sc.analysis?.cylinder);
  if (sc.comparison) {
    const dist = f32(await repo.getBlob(`cmp:${sc.id}`)), pos = f32(await repo.getBlob(`cmpPos:${sc.id}`));
    if (dist && pos) { S.comparison = { distances: dist, positions: pos }; S.devScale = sc.comparison.tolerance || sc.comparison.deviation.p99; drawAnomalies(sc.comparison.anomalies, false); }
  }
  drawAnnotations();
  renderView();
}

function setTool(tool) {
  S.tool = tool; S.measurePts = [];
  stage?.setTool(tool);
  if (S.view === 'stage') renderView();
}

function setColor(mode) {
  S.colorMode = mode;
  // Deviation values belong to the aligned working cloud used for the comparison,
  // so the heatmap shows exactly those points (no interpolation onto other points).
  if (mode === 'deviation' && S.comparison) {
    if (!S.showingCmp) { S.lod = stage.load({ positions: S.comparison.positions, count: S.comparison.positions.length / 3, colors: null, faces: null, meta: S.cloud.meta }); S.showingCmp = true; redrawOverlays(); }
    stage.setMode('deviation', { values: S.comparison.distances, scale: S.devScale || 0.01 });
  } else {
    if (S.showingCmp) { S.lod = stage.load(S.cloud, { spacing: scan()?.analysis?.spacing?.median }); S.showingCmp = false; redrawOverlays(); }
    stage.setMode(mode);
  }
  renderView();
}

function redrawOverlays() {
  if (S.showFit && !S.showingCmp) stage.showCylinder(scan()?.analysis?.cylinder);
  if (S.showingCmp) for (const l of S.anomalyLabels || []) stage.addMarker(l.p, cssHex('--danger'));
  drawAnnotations();
}

function toggleFit() {
  S.showFit = !S.showFit;
  stage.showCylinder(S.showFit ? scan()?.analysis?.cylinder : null);
  renderView();
}

async function importFile(file, { synthetic = false, name = null, captureMeta = null } = {}) {
  const a = asset();
  if (!a || !guard('scan.import')) return;
  S.busy.capture = true; S.busyMsg = file.name || name; renderView();
  try {
    const bytes = file instanceof Uint8Array ? file : new Uint8Array(await file.arrayBuffer());
    const hash = await sha256Hex(bytes);
    const dup = S.data.scans.find((s) => s.sha256 === hash);
    if (dup && !confirm(t('capture.duplicate', { name: dup.name }))) return;
    const fname = name || file.name;
    const copy = bytes.slice();
    const cloud = await run('import', { name: fname, bytes: copy.buffer }, { transfer: [copy.buffer] });
    const n = scansOf(a.id).length + 1;
    const sc = {
      id: uid('scn'), assetId: a.id, name: synthetic ? fname : `${a.tag} · ${fname.replace(/\.[^.]+$/, '')}`, synthetic,
      format: fname.split('.').pop().toLowerCase(), size: bytes.length, sha256: hash, pointCount: cloud.count, hasFaces: !!cloud.faces,
      units: cloud.meta.units || 'unknown', unitsConfirmed: false, upAxis: cloud.meta.upAxis || 'y', importedAt: new Date().toISOString(),
      importedBy: S.user.id, seq: n, blobId: uid('blob'), isReference: false, origin: cloud.meta.origin || null,
      capture: captureMeta, source: synthetic ? 'synthetic' : captureMeta ? 'native-lidar' : 'import',
    };
    await write([{ blob: sc.blobId, bytes }, { store: 'scans', value: sc }], { action: 'scan.import', entity: sc.id, permission: 'scan.import', details: { asset: a.tag, file: fname, sha256: hash, points: cloud.count, synthetic } });
    S.cloud = { ...cloud, meta: { ...cloud.meta, units: sc.units, upAxis: sc.upAxis } }; S.cloudScanId = sc.id;
    toast(t('toast.imported', { name: fname, n: cloud.count.toLocaleString('en') }));
    S.busy.capture = false;
    await selectScan(sc.id);
    S.step = 'analyze'; renderView();
    if (can(S.user, 'scan.analyze')) analyze();
  } catch (err) {
    toast(t('common.error', { msg: err.message }), true);
  } finally { S.busy.capture = false; renderView(); }
}

/** Re-link the selected scan (and its inspections) to another asset — e.g. migrated 2.0 files. */
async function moveScan() {
  if (!guard('hierarchy.edit')) return;
  const sc = scan();
  const options = S.data.assets.filter((x) => x.id !== sc.assetId && !x.container).map((x) => [x.id, `${x.tag} · ${x.name}`]);
  if (!options.length) return toast(t('atlas.empty'), true);
  const v = await prompt(t('capture.move'), [{ name: 'assetId', label: t('level.asset'), type: 'select', value: options[0][0], options }]);
  if (!v) return;
  const ops = [{ store: 'scans', value: { ...sc, assetId: v.assetId, isReference: false } }];
  for (const i of S.data.inspections.filter((x) => x.scanId === sc.id)) ops.push({ store: 'inspections', value: { ...i, assetId: v.assetId } });
  await write(ops, { action: 'scan.relink', entity: sc.id, permission: 'hierarchy.edit', details: { from: sc.assetId, to: v.assetId } });
  openAsset(v.assetId, 'capture', sc.id);
}

/** One reference per asset: the baseline used by Compare (and for completeness). */
async function setReference(id) {
  if (!guard('scan.analyze')) return;
  const target = find('scans', id);
  const ops = scansOf(target.assetId).filter((s) => s.isReference && s.id !== id).map((s) => ({ store: 'scans', value: { ...s, isReference: false } }));
  ops.push({ store: 'scans', value: { ...target, isReference: true } });
  await write(ops, { action: 'scan.setReference', entity: id, permission: 'scan.analyze', details: { asset: asset()?.tag } });
  renderView();
}

async function loadSynthetic(kind) {
  const c = await run('synthetic', { kind });
  const { writePLY } = await import('../core/formats/ply.js');
  const bytes = writePLY({ ...c, meta: { ...c.meta, units: 'm' } });
  const labels = { vessel: 'SYNTHETIC vessel+nozzle', 'vessel-dented': 'SYNTHETIC vessel, 25 mm dent', 'vessel-partial': 'SYNTHETIC partial shell 200°', room: 'SYNTHETIC floor+walls' };
  await importFile(bytes, { synthetic: true, name: `${labels[kind]}.ply` });
}

async function analyze() {
  const sc = scan(), a = asset();
  if (!sc || !guard('scan.analyze')) return;
  S.busy.analyze = true; S.busyMsg = t('common.working'); renderView();
  try {
    const result = await run('analyze', { cloud: S.cloud, tag: a.tag }, { onProgress: (p) => { S.busyMsg = p; const h = $('#lens .hint'); if (h) h.textContent = p; } });
    const updated = { ...sc, analysis: result };
    const ops = [{ store: 'scans', value: updated }];
    const top = result.recognition.candidates[0];
    if (top && top.type !== 'unknown' && (!a.type || a.type === 'unknown' || a.typeSource === 'suggested')) ops.push({ store: 'assets', value: { ...a, type: top.type, typeSource: 'suggested', suggestion: { ...result.recognition, at: result.analyzedAt } } });
    await write(ops, { action: 'scan.analyze', entity: sc.id, permission: 'scan.analyze', details: { verdict: result.quality.verdict, suggestion: top?.type, confidence: top?.confidence, ms: result.durationMs } });
    toast(t('toast.analyzed'));
    if (S.showFit) stage.showCylinder(result.cylinder);
  } catch (err) { toast(t('common.error', { msg: err.message }), true); }
  finally { S.busy.analyze = false; renderShell(); }
}

async function confirmUnits() {
  const sc = scan();
  if (!guard('units.confirm')) return;
  const units = $('#unitSel').value;
  await write([{ store: 'scans', value: { ...sc, units, unitsConfirmed: true, unitsConfirmedBy: S.user.id, unitsConfirmedAt: new Date().toISOString() } }], { action: 'units.confirm', entity: sc.id, permission: 'units.confirm', details: { units, previous: sc.units } });
  S.cloud.meta.units = units; S.cloud.meta.unitsConfirmed = true;
  renderShell();
}

async function setType(type, source) {
  const a = asset();
  if (!guard('suggestion.decide')) return;
  await write([{ store: 'assets', value: { ...a, type, typeSource: source, typeConfirmedBy: S.user.id, typeConfirmedAt: new Date().toISOString() } }], {
    action: source === 'ai-confirmed' ? 'suggestion.accept' : 'asset.type.set', entity: a.id, permission: 'suggestion.decide',
    details: { type, previous: a.type, suggested: a.suggestion?.candidates?.[0]?.type, confidence: a.suggestion?.candidates?.[0]?.confidence },
  });
  toast(t('review.confirmed', { type: t(`type.${type}`) }));
  renderShell();
}

async function rejectSuggestion() {
  const a = asset();
  if (!guard('suggestion.decide')) return;
  await write([{ store: 'assets', value: { ...a, type: 'unknown', typeSource: null, rejectedSuggestion: a.suggestion?.candidates?.[0]?.type } }], { action: 'suggestion.reject', entity: a.id, permission: 'suggestion.decide', details: { rejected: a.type } });
  renderShell();
}

async function compare() {
  const sc = scan();
  if (!guard('comparison.run')) return;
  const refId = $('#refSel').value, tol = parseFloat($('#tolIn').value) || null;
  const ref = find('scans', refId);
  S.busy.compare = true; renderView();
  try {
    const raw = await repo.getBlob(ref.blobId);
    const rb = (raw instanceof Uint8Array ? raw : new Uint8Array(raw)).slice();
    const refCloud = await run('import', { name: ref.name + '.' + ref.format, bytes: rb.buffer }, { transfer: [rb.buffer] });
    const r = await run('compare', { scan: S.cloud, reference: refCloud, tolerance: tol }, { onProgress: (p) => { const h = $('#lens .hint'); if (h) h.textContent = p; } });
    const summary = {
      referenceId: ref.id, tolerance: tol, comparedAt: r.comparedAt, durationMs: r.durationMs, working: r.working,
      registration: (({ transform, rmse, rmseKind, fullRmse, overlap, iterations, converged, rotationDeg, translation, degenerate, weaklyConstrained, conditioning, method }) => ({ transform, rmse, rmseKind, fullRmse, overlap, iterations, converged, rotationDeg, translation, degenerate, weaklyConstrained, conditioning, method }))(r.registration),
      deviation: (({ mean, rms, std, maxAbs, p50, p95, p99, withinTolerance, histogram, coverage, signed }) => ({ mean, rms, std, maxAbs, p50, p95, p99, withinTolerance, histogram, coverage, signed }))(r.deviation),
      anomalies: r.anomalies, anomalyThreshold: r.anomalyThreshold, steps: r.steps,
    };
    await write([{ store: 'scans', value: { ...sc, comparison: summary } }, { blob: `cmp:${sc.id}`, bytes: f32bytes(r.deviation.distances).slice() }, { blob: `cmpPos:${sc.id}`, bytes: f32bytes(r.alignedPositions).slice() }],
      { action: 'comparison.run', entity: sc.id, permission: 'comparison.run', details: { reference: ref.id, rmse: summary.registration.rmse, p95: summary.deviation.p95, anomalies: r.anomalies.length, degenerate: summary.registration.degenerate } });
    S.comparison = { distances: r.deviation.distances, positions: r.alignedPositions };
    S.devScale = tol || summary.deviation.p99;
    S.showingCmp = false;
    drawAnomalies(summary.anomalies, false);
    setColor('deviation');
  } catch (err) { toast(t('common.error', { msg: err.message }), true); }
  finally { S.busy.compare = false; renderShell(); }
}

function drawAnomalies(list, draw = true) {
  S.anomalyLabels = (list || []).slice(0, 8).map((x) => ({ p: x.centroid, text: `#${x.id} ${x.peakDeviation < 0 ? '−' : '+'}${Math.abs(x.peakDeviation).toFixed(4)}` }));
  S.labels = S.anomalyLabels;
  if (draw) for (const l of S.labels) stage.addMarker(l.p, cssHex('--danger'));
  positionLabels();
}

function focusAnomaly(i) {
  const x = scan()?.comparison?.anomalies[i];
  if (!x) return;
  stage.controls.target.set(...x.centroid);
  stage.controls.update();
}

function positionLabels() {
  document.querySelectorAll('.label3d').forEach((e) => e.remove());
  if (S.view !== 'stage' || !stage?.object) return;
  const labels = S.showingCmp ? S.labels : (S.labels || []).filter((l) => !S.anomalyLabels?.includes(l));
  for (const l of labels) {
    const p = stage.project(l.p);
    if (!p.visible) continue;
    const el = document.createElement('div');
    el.className = 'label3d'; el.textContent = l.text;
    el.style.left = `${stage.container.getBoundingClientRect().left + p.x}px`; el.style.top = `${p.y}px`;
    document.body.appendChild(el);
  }
}

async function onPick({ tool, point }) {
  const sc = scan();
  if (tool === 'measure') {
    S.measurePts.push(point);
    stage.addMarker(point);
    if (S.measurePts.length === 2) {
      const [p, q] = S.measurePts;
      stage.addLine(p, q);
      const distance = Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
      const m = sc?.analysis?.quality.metrics;
      const uncertainty = m ? Math.SQRT2 * ((m.noiseMedian || 0) + (m.spacingMedian || 0) / 2) : null;
      S.pendingMeasure = { a: p, b: q, distance, uncertainty };
      S.labels = [...(S.labels || []), { p: [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2, (p[2] + q[2]) / 2], text: fmtLen(distance, sc.units, sc.unitsConfirmed, 3) }];
      S.measurePts = [];
      S.step = 'measure';
      S.tool = null; stage.setTool(null);
      renderView();
    }
  } else if (tool === 'annotate') {
    setTool(null);
    await addObservation(point);
  }
}

async function saveMeasure() {
  const sc = scan();
  if (!guard('measure.create')) return;
  const m = { id: uid('msr'), kind: 'manual', scanId: sc.id, assetId: sc.assetId, label: $('#mLabel').value.trim(), ...S.pendingMeasure, units: sc.units, unitsConfirmed: sc.unitsConfirmed, by: S.user.id, at: new Date().toISOString() };
  await write([{ store: 'measurements', value: m }], { action: 'measure.create', entity: m.id, permission: 'measure.create', details: { distance: m.distance, units: m.units } });
  S.pendingMeasure = null;
  renderView();
}

async function newInspection() {
  const a = asset(), sc = scan();
  if (!guard('inspection.create')) return;
  const v = await prompt(t('qa.new'), [{ name: 'title', label: t('common.name'), value: `${a.tag} · ${new Date().toISOString().slice(0, 10)}`, required: true }]);
  if (!v) return;
  const ins = { id: uid('ins'), assetId: a.id, scanId: sc?.id || null, title: v.title, status: 'draft', createdBy: S.user.id, createdAt: new Date().toISOString(), criteria: {}, observations: [], history: [] };
  await write([{ store: 'inspections', value: ins }], { action: 'inspection.create', entity: ins.id, permission: 'inspection.create', details: { asset: a.tag } });
  S.inspectionId = ins.id; S.step = 'qa';
  renderView();
}

const currentInspection = () => { const l = inspectionsOf(S.sel.assetId); return l.find((i) => i.id === S.inspectionId) || l[0]; };

async function saveCriteria() {
  const ins = currentInspection();
  if (!guard('criteria.edit')) return;
  const tol = parseFloat($('#crTol').value);
  const criteria = { tolerance: Number.isFinite(tol) ? tol : null, statistic: $('#crStat').value, basis: $('#crBasis').value.trim(), requiredEvidence: $('#crPhoto').checked ? ['photo'] : [], units: scan()?.units };
  await write([{ store: 'inspections', value: { ...ins, scanId: scan()?.id, criteria, registrationAcknowledged: $('#crAck') ? $('#crAck').checked : ins.registrationAcknowledged } }], { action: 'criteria.edit', entity: ins.id, permission: 'criteria.edit', details: criteria });
  toast(t('toast.saved')); renderView();
}

async function addObservation(position = null) {
  const a = asset();
  if (!guard('observation.create')) return;
  let ins = currentInspection();
  const v = await prompt(t('qa.addObs'), [{ name: 'text', label: t('common.description'), type: 'textarea', required: true }, { name: 'severity', label: t('qa.severity'), type: 'select', value: 'minor', options: ['info', 'minor', 'major', 'critical'].map((s) => [s, t(`qa.sev.${s}`)]) }]);
  if (!v) return;
  const ops = [];
  if (!ins) { ins = { id: uid('ins'), assetId: a.id, scanId: scan()?.id, title: `${a.tag} · ${new Date().toISOString().slice(0, 10)}`, status: 'draft', createdBy: S.user.id, createdAt: new Date().toISOString(), criteria: {}, observations: [], history: [] }; }
  const obs = { id: uid('obs'), text: v.text, severity: v.severity, position, scanId: scan()?.id, photos: [], by: S.user.id, at: new Date().toISOString() };
  ops.push({ store: 'inspections', value: { ...ins, observations: [...(ins.observations || []), obs] } });
  await write(ops, { action: 'observation.create', entity: obs.id, permission: 'observation.create', details: { inspection: ins.id, severity: obs.severity, hasPosition: !!position } });
  if (position) stage.addMarker(position, cssHex('--accent'));
  S.inspectionId = ins.id; S.step = 'qa'; renderView();
}

function drawAnnotations() {
  for (const ins of inspectionsOf(S.sel.assetId)) for (const o of ins.observations || []) if (o.position && o.scanId === S.sel.scanId) stage.addMarker(o.position, cssHex('--accent'));
}

async function attachPhoto(file) {
  const ins = currentInspection();
  const bytes = new Uint8Array(await file.arrayBuffer());
  const blobId = uid('photo');
  const hash = await sha256Hex(bytes);
  const observations = ins.observations.map((o) => (o.id === S.photoFor ? { ...o, photos: [...(o.photos || []), { blobId, name: file.name, type: file.type, sha256: hash }] } : o));
  await write([{ blob: blobId, bytes }, { store: 'inspections', value: { ...ins, observations } }], { action: 'evidence.photo', entity: S.photoFor, permission: 'observation.create', details: { sha256: hash, size: bytes.length } });
  renderView();
}

async function renderThumbs(el) {
  const ins = currentInspection();
  const o = ins?.observations.find((x) => x.id === el.dataset.photos);
  for (const p of o?.photos || []) {
    const b = await repo.getBlob(p.blobId);
    if (!b) continue;
    const img = document.createElement('img');
    img.src = URL.createObjectURL(new Blob([b], { type: p.type || 'image/jpeg' })); img.alt = p.name || 'photo';
    el.appendChild(img);
  }
}

async function workflow(action) {
  const ins = currentInspection();
  try {
    const next = transition(inspectionForAssessment(ins), action, S.user, { comment: $('#wfComment')?.value || '' });
    const { comparison, unitsConfirmed, ...persist } = next;
    persist.history = persist.history.map((h) => ({ ...h, byName: h.byName || userName(h.by) }));
    const A = assessCriteria(next);
    await write([{ store: 'inspections', value: { ...persist, lastAssessment: A } }], { action: `inspection.${action}`, entity: ins.id, permission: action === 'approve' || action === 'reject' ? 'inspection.review' : 'inspection.submit', details: { from: ins.status, to: next.status, assessment: A.state } });
    renderShell();
  } catch (err) { toast(err.message, true); }
}

async function exportScan(fmt) {
  if (!guard('export.data')) return;
  const sc = scan();
  const cloud = { ...S.cloud, meta: { ...S.cloud.meta, units: sc.units, unitsConfirmed: sc.unitsConfirmed, origin: sc.origin } };
  const r = await run('export', { cloud, fmt, opts: { name: sc.name } });
  const name = `${sc.name.replace(/[^\w.-]+/g, '_')}.${fmt}`;
  download(r.bytes, name, r.mime);
  await write([], { action: 'export.scan', entity: sc.id, permission: 'export.data', details: { format: fmt } });
}

function twinData() {
  const p = find('projects', S.sel.projectId);
  const facilities = by('facilities', 'projectId', p.id);
  const areas = S.data.areas.filter((a) => facilities.some((f) => f.id === a.facilityId));
  const systems = S.data.systems.filter((s) => areas.some((a) => a.id === s.areaId));
  const assets = S.data.assets.filter((a) => areas.some((ar) => ar.id === areaOfAsset(a)?.id)).map((a) => {
    const sc = scansOf(a.id).find((s) => s.analysis && !s.synthetic) || scansOf(a.id).find((s) => s.analysis);
    const an = sc?.analysis;
    const geometry = an ? { units: sc.unitsConfirmed ? sc.units : 'unknown', cylinder: an.cylinder && an.cylinder.inlierRatio > 0.6 ? an.cylinder : null, obb: an.obb } : null;
    const evidence = an ? { ScanName: sc.name, ScanSHA256: sc.sha256, QualityVerdict: an.quality.verdict, FitRMS: an.cylinder?.rms ?? null, AngularCoverage: an.cylinder?.angularCoverage ?? null, UnitsConfirmed: sc.unitsConfirmed ? 'yes' : 'no', Synthetic: sc.synthetic ? 'yes' : 'no' } : null;
    return { ...a, geometry, evidence, typeSource: a.typeSource || 'unknown', suggestion: undefined };
  });
  return { project: p, facilities, areas, systems, assets };
}

async function exportTwin(kind) {
  if (!guard('export.data')) return;
  const p = find('projects', S.sel.projectId);
  const safe = p.name.replace(/[^\w.-]+/g, '_');
  if (kind === 'ifc') {
    const { text, skipped } = exportIFC(twinData(), { author: S.user.name, organization: (await repo.kvGet('org')) || 'RealityTwin' });
    download(new TextEncoder().encode(text), `${safe}.ifc`, 'application/x-step');
    if (skipped.length) toast(`${skipped.length} asset(s) without area were skipped`, true);
  } else if (kind === 'json') {
    const twin = twinData();
    twin.scans = S.data.scans.filter((s) => twin.assets.some((a) => a.id === s.assetId)).map(({ comparison, ...s }) => ({ ...s, comparison: comparison && { ...comparison, deviation: { ...comparison.deviation, histogram: undefined } } }));
    twin.inspections = S.data.inspections.filter((i) => twin.assets.some((a) => a.id === i.assetId));
    twin.measurements = S.data.measurements.filter((m) => twin.assets.some((a) => a.id === m.assetId));
    download(new TextEncoder().encode(JSON.stringify({ schema: 'realitytwin.twin/1', exportedAt: new Date().toISOString(), ...twin }, null, 2)), `${safe}_twin.json`, 'application/json');
  } else {
    const rows = [];
    const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    if (kind === 'register') {
      rows.push(['Tag', 'Name', 'Type', 'Type source', 'Area', 'System', 'Scans', 'Latest quality', 'Units confirmed'].map(q).join(','));
      for (const a of twinData().assets) { const s = scansOf(a.id)[0]; rows.push([a.tag, a.name, a.type, a.typeSource, areaOfAsset(a)?.name, find('systems', a.systemId)?.name, scansOf(a.id).length, s?.analysis?.quality.verdict, s?.unitsConfirmed ? 'yes' : 'no'].map(q).join(',')); }
    } else {
      rows.push(['Tag', 'Scan', 'Measurement', 'Value', 'Uncertainty (indicative)', 'Units', 'Units confirmed', 'Confidence', 'Method / by'].map(q).join(','));
      for (const a of twinData().assets) for (const s of scansOf(a.id)) {
        for (const m of s.analysis?.measurements || []) if (m.kind === 'scalar') rows.push([a.tag, s.name, m.id, m.value, m.uncertainty, s.units, s.unitsConfirmed, m.confidence, m.method].map(q).join(','));
        for (const m of by('measurements', 'scanId', s.id).filter((x) => x.kind === 'manual')) rows.push([a.tag, s.name, m.label || 'manual', m.distance, m.uncertainty, m.units, m.unitsConfirmed, 'manual', userName(m.by)].map(q).join(','));
      }
    }
    download(new TextEncoder().encode('\ufeff' + rows.join('\r\n')), `${safe}_${kind}.csv`, 'text/csv');
  }
  await write([], { action: `export.${kind}`, entity: p.id, permission: 'export.data', details: {} });
}

async function generateReport() {
  const a = asset(), sc = scan();
  const ins = currentInspection();
  const audit = (await repo.auditLog()).filter((e) => [a.id, sc?.id, ins?.id].includes(e.entity)).slice(-25);
  const html = buildReportHTML({
    org: (await repo.kvGet('org')) || '', project: projectOfAsset(a), facility: find('facilities', areaOfAsset(a)?.facilityId), area: areaOfAsset(a),
    asset: a, scan: sc, reference: sc?.comparison && find('scans', sc.comparison.referenceId), comparison: sc?.comparison,
    inspection: ins, assessment: ins ? assessCriteria(inspectionForAssessment(ins)) : null,
    measurements: sc ? by('measurements', 'scanId', sc.id).filter((m) => m.kind === 'manual').map((m) => ({ ...m, by: userName(m.by) })) : [],
    author: `${S.user.name} (${t(`role.${S.user.role}`)})`, generatedAt: new Date().toISOString(), audit, appVersion: APP_VERSION,
  });
  S.lastReport = html;
  const name = `${a.tag}_report_${new Date().toISOString().slice(0, 10)}.html`;
  const url = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
  const w = window.open(url, '_blank');
  if (!w) download(new TextEncoder().encode(html), name, 'text/html');
  await write([{ store: 'assets', value: { ...a, lastReportAt: new Date().toISOString() } }], { action: 'report.generate', entity: a.id, details: { inspection: ins?.id, sha256: await sha256Hex(html) } });
  renderShell();
}

// ---------------------------------------------------------------- assistant
function assistantContext() {
  const a = asset(), sc = scan();
  const ins = a && currentInspection();
  return {
    asset: a, scan: sc, journey: journey(a),
    comparison: sc?.comparison ? { ...sc.comparison, referenceName: find('scans', sc.comparison.referenceId)?.name } : null,
    inspection: ins ? { ...ins, assessment: assessCriteria(inspectionForAssessment(ins)) } : null,
    photosCount: (ins?.observations || []).reduce((s, o) => s + (o.photos?.length || 0), 0),
  };
}

function toggleAssistant() { S.assistantOpen = !S.assistantOpen; renderAssistant(); }

async function renderAssistant() {
  const el = $('#assistant');
  if (!el) return;
  el.classList.toggle('open', !!S.assistantOpen);
  if (!S.assistantOpen) return;
  const p = S.sel.projectId && find('projects', S.sel.projectId);
  const consent = p?.aiConsent;
  const qs = ['identify', 'incomplete', 'measurable', 'diff', 'capture', 'anomaly', 'summary', 'report'];
  el.innerHTML = `<header>${icon('spark', 'width="22" height="22" style="color:var(--accent)"')}<b>${t('assistant.title')}<span class="mode">${consent?.enabled ? t('assistant.remote') : t('assistant.local')}</span></b><button class="icon-btn" id="asClose" aria-label="${t('common.close')}">${icon('close')}</button></header>
  <div class="msgs" id="msgs">${S.chat.map((m) => `<div class="msg ${m.role}${m.external ? ' external' : ''}">${esc(m.text)}${m.sources?.length ? `<div class="src">${m.sources.map((s) => `<span>${esc(s.label)}${s.ref ? ': ' + esc(s.ref) : ''}</span>`).join('')}</div>` : ''}${m.external ? `<div class="src"><span>${esc(m.model || 'external')}</span></div>` : ''}</div>`).join('') || `<div class="msg bot">${esc(t('a.fallback'))}</div>`}</div>
  <div class="quick">${qs.map((q) => `<button data-q="${q}">${t(`assistant.q.${q}`)}</button>`).join('')}</div>
  <form class="composer" id="asForm"><input class="input" id="asIn" placeholder="${t('assistant.placeholder')}" autocomplete="off"><button class="btn primary" aria-label="send">${icon('send')}</button>${consent?.enabled ? `<button type="button" class="btn" id="asRemote" title="${t('assistant.sendRemote')}">${icon('spark')}</button>` : ''}</form>`;
  $('#asClose').addEventListener('click', toggleAssistant);
  el.querySelectorAll('[data-q]').forEach((b) => b.addEventListener('click', () => ask(t(`assistant.q.${b.dataset.q}`))));
  $('#asForm').addEventListener('submit', (e) => { e.preventDefault(); const v = $('#asIn').value.trim(); if (v) ask(v); });
  $('#asRemote')?.addEventListener('click', () => askExternal($('#asIn').value.trim() || S.chat.filter((m) => m.role === 'user').pop()?.text));
  const msgs = $('#msgs'); msgs.scrollTop = msgs.scrollHeight;
}

function ask(q) {
  S.chat.push({ role: 'user', text: q });
  const r = answer(q, assistantContext());
  S.chat.push({ role: 'bot', text: r.text, sources: r.sources });
  if (r.action === 'report' && asset()) { S.view = 'stage'; S.step = 'report'; renderShell(); }
  renderAssistant();
}

async function askExternal(q) {
  if (!q) return;
  const p = find('projects', S.sel.projectId);
  const packet = buildContextPacket(assistantContext(), { redact: p.aiConsent.redact !== false });
  modal(`<h3>${t('assistant.sendRemote')}</h3><p class="hint">${t('assistant.preview')}</p><pre>${esc(JSON.stringify({ question: q, context: packet }, null, 2))}</pre><div class="row" style="justify-content:flex-end"><button class="btn" data-close>${t('common.cancel')}</button><button class="btn primary" id="doSend">${t('assistant.sendRemote')}</button></div>`, {
    wide: true,
    onMount(m, close) {
      m.querySelector('#doSend').addEventListener('click', async () => {
        close();
        S.chat.push({ role: 'user', text: q }); renderAssistant();
        await repo.write([], { action: 'ai.external.send', entity: p.id, details: { bytes: JSON.stringify(packet).length, redacted: p.aiConsent.redact !== false } });
        try {
          const r = await askRemote({ endpoint: p.aiConsent.endpoint, question: q, packet, lang: getLang(), consent: p.aiConsent });
          S.chat.push({ role: 'bot', text: r.text, external: true, model: r.model });
        } catch (err) { S.chat.push({ role: 'bot', text: err.message }); }
        renderAssistant();
      });
    },
  });
}

// ---------------------------------------------------------------- settings
function renderSettings() {
  const p = S.sel.projectId && find('projects', S.sel.projectId);
  const admin = can(S.user, 'users.manage');
  return `<div class="pane"><div class="pane-inner" style="max-width:760px"><div class="hero"><h1>${t('settings.title')}</h1></div>
  <section class="facility glass"><header><h3>${t('settings.profile')}</h3></header>
    <div class="row"><span class="avatar">${esc(initials(S.user.name))}</span><div class="grow"><b>${esc(S.user.name)}</b><div class="hint">${t(`role.${S.user.role}`)}</div></div></div>
    <div class="row" style="margin-top:12px"><span class="hint" style="width:90px">${t('settings.language')}</span><div class="seg"><button data-lang="en" class="${getLang() === 'en' ? 'on' : ''}">English</button><button data-lang="ar" class="${getLang() === 'ar' ? 'on' : ''}">العربية</button></div></div>
    <div style="margin-top:12px"><span class="hint">${t('settings.theme')}</span><div class="swatches" style="margin-top:6px">${[['violet', '#110c1d', '#c8f53c', '#4fe3c1'], ['sand', '#f2eadc', '#5b3cf5', '#ff7a59'], ['reef', '#04201f', '#ff7a59', '#8ff0c9']].map(([k, a, b, c]) => `<button class="swatch ${document.documentElement.dataset.theme === k ? 'on' : ''}" data-theme="${k}"><i style="background:linear-gradient(135deg, ${a} 0 52%, ${b} 52% 78%, ${c} 78%)"></i>${t(`settings.theme.${k}`)}</button>`).join('')}</div></div>
  </section>
  <section class="facility glass"><header><h3>${t('settings.users')}</h3>${admin ? `<button class="btn small" data-set="add-user">${icon('plus')}${t('settings.addUser')}</button>` : ''}</header>
    ${S.data.users.map((u) => `<div class="list-item"><span class="avatar">${esc(initials(u.name))}</span><div class="grow">${esc(u.name)}<small>${t(`role.${u.role}`)}</small></div>${u.id === S.user.id ? `<span class="pill good">●</span>` : `<button class="btn small" data-switch="${u.id}">↺</button>`}</div>`).join('')}
    <p class="hint">${t('settings.rbacNote')}</p></section>
  ${S.v2 ? `<section class="facility glass"><header><h3>${t('settings.migrate')}</h3></header><p class="hint">${t('settings.migrateBody')}</p><button class="btn primary" data-set="migrate">${t('settings.migrate')}</button></section>` : ''}
  ${p ? `<section class="facility glass"><header><h3>${t('settings.ai')} · ${esc(p.name)}</h3></header><p class="hint">${t('settings.aiBody')}</p>
    <div class="stack"><label class="field">${t('settings.aiEndpoint')}<input class="input" id="aiEp" value="${esc(p.aiConsent?.endpoint || 'http://127.0.0.1:8787')}" ${admin ? '' : 'disabled'}></label>
    <label class="check"><input type="checkbox" id="aiRedact" ${p.aiConsent?.redact === false ? '' : 'checked'} ${admin ? '' : 'disabled'}>${t('settings.aiRedact')}</label>
    <label class="check"><input type="checkbox" id="aiOn" ${p.aiConsent?.enabled ? 'checked' : ''} ${admin ? '' : 'disabled'}>${t('settings.aiEnable')}</label>
    ${admin ? `<button class="btn small" data-set="save-ai">${t('common.save')}</button>` : ''}</div></section>` : ''}
  <section class="facility glass"><header><h3>${t('settings.backup')}</h3></header>
    <div class="stack"><label class="check"><input type="checkbox" id="bkEnc" checked>${t('settings.encrypt')}</label><input class="input" id="bkPass" type="password" placeholder="passphrase (≥ 10)" autocomplete="new-password">
    <div class="row"><button class="btn primary" data-set="backup">${icon('download')}${t('settings.backupNow')}</button><label class="btn">${icon('upload')}${t('settings.restore')}<input type="file" id="restoreIn" class="hidden" accept=".zip,.rtbackup"></label></div>
    <label class="check"><input type="checkbox" id="persist">${t('settings.persist')}</label><span class="hint" id="storageInfo"></span></div></section>
  <section class="facility glass"><header><h3>${t('settings.audit')}</h3><button class="btn small" data-set="verify">${icon('shield')}${t('settings.verify')}</button></header><div id="auditOut" class="hint"></div><div id="auditList"></div></section>
  <section class="facility glass"><header><h3>${t('settings.status')}</h3></header><p class="hint">docs/04_CAPABILITY_STATUS.md · RealityTwin ${APP_VERSION}</p>
    <div class="steps-list">${Object.entries(FORMATS).map(([k, f]) => `<span>${k.toUpperCase()} ${f.import ? '↓' : ''}${f.export ? '↑' : ''}</span><span>${esc(f.note)}</span>`).join('')}</div></section>
  </div></div>`;
}

function bindSettings(v) {
  v.querySelectorAll('[data-lang]').forEach((b) => b.addEventListener('click', async () => { setLang(b.dataset.lang); await repo.kvSet('lang', b.dataset.lang); renderShell(); }));
  v.querySelectorAll('[data-theme]').forEach((b) => b.addEventListener('click', async () => { applyTheme(b.dataset.theme); await repo.kvSet('theme', b.dataset.theme); renderShell(); }));
  v.querySelectorAll('[data-switch]').forEach((b) => b.addEventListener('click', async () => { S.user = find('users', b.dataset.switch); repo.setUser(S.user); await repo.kvSet('currentUser', S.user.id); await repo.write([], { action: 'session.switch', entity: S.user.id, details: {} }); renderShell(); }));
  const acts = {
    'add-user': async () => {
      const r = await prompt(t('settings.addUser'), [{ name: 'name', label: t('common.name'), required: true }, { name: 'role', label: t('settings.role'), type: 'select', value: 'technician', options: ROLES.map((x) => [x, t(`role.${x}`)]) }]);
      if (r) { await write([{ store: 'users', value: { id: uid('usr'), name: r.name, role: r.role, createdAt: new Date().toISOString() } }], { action: 'users.add', entity: r.name, permission: 'users.manage', details: { role: r.role } }); renderView(); }
    },
    migrate: async () => {
      const r = await repo.migrateV2(); await load(); S.v2 = null;
      toast(t('settings.migrated', { a: r.assets, s: r.sessions, f: r.files, q: r.qa })); S.sel.projectId = r.project.id; go('atlas');
    },
    'save-ai': async () => {
      const p = find('projects', S.sel.projectId);
      const aiConsent = { enabled: $('#aiOn').checked, endpoint: $('#aiEp').value.trim(), redact: $('#aiRedact').checked, by: S.user.id, at: new Date().toISOString() };
      await write([{ store: 'projects', value: { ...p, aiConsent } }], { action: 'ai.external.configure', entity: p.id, permission: 'ai.external.configure', details: aiConsent });
      toast(t('toast.saved')); renderView();
    },
    backup: async () => {
      const enc = $('#bkEnc').checked, pass = $('#bkPass').value;
      try {
        const bytes = await repo.exportBackup({ passphrase: enc ? pass : null });
        download(bytes, `RealityTwin_backup_${new Date().toISOString().slice(0, 10)}.${enc ? 'rtbackup' : 'zip'}`);
        await repo.write([], { action: 'backup.export', entity: 'workspace', details: { encrypted: enc, bytes: bytes.length } });
      } catch (err) { toast(err.message, true); }
    },
    verify: async () => {
      const r = await repo.verifyAudit();
      $('#auditOut').innerHTML = r.ok ? `<span class="pill good">${t('settings.auditOk', { n: r.entries })}</span>` : `<span class="pill bad">${t('settings.auditBroken', { n: r.brokenAt })}</span>`;
      const log = (await repo.auditLog()).slice(-15).reverse();
      $('#auditList').innerHTML = `<div class="steps-list" style="margin-top:8px">${log.map((e) => `<span>#${e.seq} ${esc(e.action)} · ${esc(userName(e.actor))}</span><span>${esc(e.at.slice(5, 16).replace('T', ' '))} ${esc(e.hash.slice(0, 8))}</span>`).join('')}</div>`;
    },
  };
  v.querySelectorAll('[data-set]').forEach((b) => b.addEventListener('click', () => acts[b.dataset.set]?.()));
  $('#restoreIn', v)?.addEventListener('change', async (e) => {
    const f = e.target.files[0]; if (!f) return;
    try {
      const r = await repo.restoreBackup(new Uint8Array(await f.arrayBuffer()), { passphrase: $('#bkPass').value || null });
      await load(); toast(`${t('toast.saved')} · audit ${r.auditIntact ? 'OK' : 'BROKEN'}`); renderShell();
    } catch (err) { toast(err.message, true); }
  });
  const persist = $('#persist', v);
  navigator.storage?.persisted?.().then((p) => { persist.checked = p; });
  persist?.addEventListener('change', async () => { if (persist.checked) persist.checked = await navigator.storage.persist(); });
  navigator.storage?.estimate?.().then((e) => { const el = $('#storageInfo'); if (el) el.textContent = `${(e.usage / 1048576).toFixed(1)} MB / ${(e.quota / 1073741824).toFixed(1)} GB`; });
}

// ---------------------------------------------------------------- native bridge (iOS app)
// Present only inside the RealityTwin iOS app (WKWebView). The native side runs the ARKit/LiDAR
// capture, writes a PLY + JSON sidecar, and calls window.rtNativeImport with a URL served by
// its own scheme handler. In a normal browser nativeCapture() is null and nothing here runs.
function nativeCapture() { return window.webkit?.messageHandlers?.rtCapture || null; }
window.rtNativeImport = async ({ url, name, assetId, sidecar }) => {
  if (assetId && assetId !== S.sel.assetId) await openAsset(assetId, 'capture');
  const bytes = new Uint8Array(await (await fetch(url)).arrayBuffer());
  await importFile(bytes, { name, captureMeta: sidecar || null });
};

// ---------------------------------------------------------------- onboarding & boot
async function onboard() {
  return new Promise((resolve) => {
    modal(`<div style="text-align:center">${icon('logo', 'width="56" height="56" style="color:var(--accent)"')}</div><h3 style="text-align:center">${t('onboard.title')}</h3><p class="hint" style="text-align:center">${t('onboard.body')}</p>
      <form class="stack" id="ob"><label class="field">${t('onboard.name')}<input class="input" name="name" required autocomplete="name"></label>
      <label class="field">${t('settings.role')}<select class="input" name="role">${ROLES.map((r) => `<option value="${r}" ${r === 'admin' ? 'selected' : ''}>${t(`role.${r}`)}</option>`).join('')}</select></label>
      <div class="seg" style="justify-self:center"><button type="button" data-l="en">English</button><button type="button" data-l="ar">العربية</button></div>
      <button class="btn primary block">${t('onboard.start')}</button></form>`, {
      onMount(m, close) {
        m.querySelectorAll('[data-l]').forEach((b) => b.addEventListener('click', async () => { setLang(b.dataset.l); await repo.kvSet('lang', b.dataset.l); close(); resolve(onboard()); }));
        m.querySelector('#ob').addEventListener('submit', async (e) => {
          e.preventDefault();
          const f = Object.fromEntries(new FormData(e.target));
          const user = { id: uid('usr'), name: f.name.trim(), role: f.role, createdAt: new Date().toISOString() };
          await repo.write([{ store: 'users', value: user }], { action: 'users.bootstrap', entity: user.id, actor: user, details: { role: user.role } });
          await repo.kvSet('currentUser', user.id);
          close(); resolve(user);
        });
      },
    });
  });
}

async function boot() {
  await repo.open(DB_NAME);
  setLang((await repo.kvGet('lang')) || (navigator.language?.startsWith('ar') ? 'ar' : 'en'));
  document.documentElement.dataset.theme = normTheme((await repo.kvGet('theme')) || (matchMedia('(prefers-color-scheme: light)').matches ? 'sand' : 'violet'));
  stage = new Stage($('#stage'), { onPick });
  applyTheme(document.documentElement.dataset.theme);
  stage.controls.addEventListener('change', () => { cancelAnimationFrame(boot._r); boot._r = requestAnimationFrame(positionLabels); });
  stage.renderer.domElement.addEventListener('contextmenu', (e) => { e.preventDefault(); radial(e.clientX, e.clientY); });
  let lp; stage.renderer.domElement.addEventListener('pointerdown', (e) => { if (e.pointerType === 'touch') lp = setTimeout(() => radial(e.clientX, e.clientY), 550); });
  ['pointerup', 'pointermove', 'pointercancel'].forEach((n) => stage.renderer.domElement.addEventListener(n, (e) => { if (n !== 'pointermove' || e.movementX || e.movementY) clearTimeout(lp); }));
  await load();
  const cu = await repo.kvGet('currentUser');
  S.user = find('users', cu) || (S.data.users.length ? S.data.users[0] : await onboard());
  repo.setUser(S.user);
  await load();
  if (!(await repo.kvGet('migratedV2'))) S.v2 = await Repo.detectV2().catch(() => null);
  if (S.data.projects.length === 1) S.sel.projectId = S.data.projects[0].id;
  renderShell();
  if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('./sw.js').catch(() => {});
  window.__rt = { S, repo, stage }; // test hook (e2e)
}

function radial(x, y) {
  if (S.view !== 'stage' || !S.cloud) return;
  document.querySelector('.radial')?.remove();
  const items = [['measure', 'measure', () => setTool('measure')], ['annotate', 'pin', () => setTool('annotate')], ['fit', 'fit', toggleFit], ['reset', 'focus', () => stage.frame()]];
  const el = document.createElement('div');
  el.className = 'radial'; el.style.left = `${x}px`; el.style.top = `${y}px`;
  el.innerHTML = items.map(([k, ic], i) => { const a = -Math.PI / 2 + (i - (items.length - 1) / 2) * 0.9; return `<button style="left:${Math.cos(a) * 78}px;top:${Math.sin(a) * 78}px" data-r="${i}">${icon(ic)}<span>${t(`tool.${k}`)}</span></button>`; }).join('');
  document.body.appendChild(el);
  requestAnimationFrame(() => el.classList.add('open'));
  const off = (e) => { if (!el.contains(e.target)) { el.remove(); document.removeEventListener('pointerdown', off, true); } };
  document.addEventListener('pointerdown', off, true);
  el.querySelectorAll('[data-r]').forEach((b) => b.addEventListener('click', () => { items[+b.dataset.r][2](); el.remove(); }));
}

boot().catch((err) => { console.error(err); document.body.insertAdjacentHTML('beforeend', `<pre style="position:fixed;inset:auto 10px 10px;color:#fb7185;z-index:99">${esc(err.stack || err.message)}</pre>`); });
