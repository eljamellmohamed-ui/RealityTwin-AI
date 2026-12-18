// "Works" view: project controls for contracting and maintenance — schedule (CPM, S-curve),
// daily site reports with approval, expenses, earned value and payment applications.
// All calculations live in core/controls.js (unit-tested); this file is presentation + storage.
import { progressStatus, sCurve, earnedValue, expenseSummary, paymentApplication, reportTransition, expensesCSV, schedule, EXPENSE_CATEGORIES } from '../core/controls.js';
import { sCurveSVG, fmtMoney, buildProgressReportHTML, buildDailyReportHTML, buildPaymentHTML } from '../core/controls-report.js';

const today = () => new Date().toISOString().slice(0, 10);
const WEATHER = ['clear', 'hot', 'windy', 'rain', 'other'];

export function createWorks(ctx) {
  const { S, find, by, write, prompt, modal, toast, guard, esc, icon, t, num, can, uid, download, openHTML, userName, cssVar } = ctx;
  const W = () => (S.works ||= { tab: 'schedule', asOf: today() });
  const project = () => S.sel.projectId && find('projects', S.sel.projectId);
  const tasksOf = (p) => by('tasks', 'projectId', p.id).sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || String(a.createdAt).localeCompare(String(b.createdAt)));
  const reportsOf = (p) => by('dailyReports', 'projectId', p.id).sort((a, b) => (a.date === b.date ? String(b.createdAt).localeCompare(String(a.createdAt)) : a.date < b.date ? 1 : -1));
  const expensesOf = (p) => by('expenses', 'projectId', p.id).sort((a, b) => (a.date < b.date ? 1 : -1));
  const paymentsOf = (p) => by('payments', 'projectId', p.id).sort((a, b) => a.no - b.no);
  const assetsOf = (p) => { const fac = by('facilities', 'projectId', p.id).map((f) => f.id); const ar = S.data.areas.filter((a) => fac.includes(a.facilityId)).map((a) => a.id); return S.data.assets.filter((a) => ar.includes(a.areaId) || ar.includes(find('systems', a.systemId)?.areaId)); };
  const scansOf = (p) => { const ids = new Set(assetsOf(p).map((a) => a.id)); return S.data.scans.filter((s) => ids.has(s.assetId)).sort((a, b) => (a.importedAt < b.importedAt ? 1 : -1)); };
  const taskName = (id) => find('tasks', id)?.name || `(${id})`;
  const cur = (p) => p.currency || '';
  const kpi = (label, value, cls = '') => `<div class="kpi ${cls}"><span>${esc(label)}</span><b>${value}</b></div>`;

  function statusSafe(p) {
    try { return { st: progressStatus(tasksOf(p), reportsOf(p), p.startDate, W().asOf, { tolerance: Number(p.tolerance ?? 5) }) }; }
    catch (e) { return { error: e }; }
  }

  // ------------------------------------------------------------------ render
  function render() {
    const p = project();
    if (!p) {
      return `<div class="pane"><div class="pane-inner"><div class="hero"><h1>${t('works.title')}</h1><p>${t('works.pickProject')}</p></div>
      <div class="grid">${S.data.projects.map((pr) => `<button class="tile" data-project="${pr.id}"><span class="meta">${esc(pr.code || '')}</span><h3>${esc(pr.name)}</h3></button>`).join('') || `<p class="hint">${t('atlas.empty')}</p>`}</div></div></div>`;
    }
    const w = W();
    const tabs = ['schedule', 'daily', 'costs'];
    return `<div class="pane works"><div class="pane-inner">
      <div class="hero"><p class="meta">${esc(p.code || t('level.project'))}</p><h1>${esc(p.name)}</h1></div>
      <div class="works-bar"><div class="seg">${tabs.map((k) => `<button data-wtab="${k}" class="${w.tab === k ? 'on' : ''}">${t(`works.tab.${k}`)}</button>`).join('')}</div>
      <label class="asof">${t('works.asOf')}<input type="date" class="input" id="asOf" value="${esc(w.asOf)}"></label></div>
      ${w.tab === 'schedule' ? renderSchedule(p) : w.tab === 'daily' ? renderDaily(p) : renderCosts(p)}
    </div></div>`;
  }

  function renderSchedule(p) {
    const edit = can(S.user, 'schedule.edit');
    if (!p.startDate) {
      return `<section class="facility glass start-card">${icon('report', 'width="40" height="40" style="color:var(--accent)"')}<h3>${t('works.setupTitle')}</h3><p class="hint">${t('works.setupBody')}</p>
      ${edit ? `<button class="btn primary" data-w="setup">${t('works.setup')}</button>` : ''}</section>`;
    }
    const tasks = tasksOf(p);
    const head = `<div class="section-head"><h2>${t('works.tab.schedule')}</h2><span class="row">${edit ? `<button class="btn small" data-w="setup" aria-label="${t('works.setup')}">${icon('settings', 'width="16" height="16"')}</button><button class="btn small" data-w="add-task">${icon('plus')}${t('works.addTask')}</button>` : ''}<button class="btn small" data-w="progress-report">${icon('report', 'width="16" height="16"')}${t('works.progressReport')}</button></span></div>`;
    if (!tasks.length) return `${head}<section class="facility glass start-card"><p class="hint">${t('works.noTasks')}</p>${edit ? `<button class="btn primary" data-w="add-task">${icon('plus')}${t('works.addTask')}</button>` : ''}</section>`;
    const { st, error } = statusSafe(p);
    if (error) return `${head}<section class="facility glass"><p class="bad-text">${esc(error.code === 'CYCLE' ? t('works.cycle', { ids: error.ids.map(taskName).join(' → ') }) : error.message)}</p>${tasks.map((tk) => `<div class="list-item" data-task="${tk.id}">${esc(tk.name)}</div>`).join('')}</section>`;
    const ev = earnedValue(tasks, reportsOf(p), expensesOf(p), p.startDate, W().asOf);
    const curve = sCurve(tasks, p.startDate);
    const idx = curve.findIndex((c) => c.date === W().asOf);
    const behind = st.rows.filter((r) => r.status === 'behind').length;
    const span = Math.max(1, st.durationDays);
    const todayPos = Math.min(100, Math.max(0, ((st.day + 1) / span) * 100));
    return `${head}
      <div class="kpis-row">${kpi(t('works.planned'), `${num(st.planned, 1)}%`)}${kpi(t('works.actual'), `${num(st.actual, 1)}%`, st.actual + Number(p.tolerance ?? 5) < st.planned ? 'bad' : 'good')}${kpi(t('works.behind'), String(behind), behind ? 'bad' : '')}${kpi(t('works.finish'), `<bdi dir="ltr">${esc(st.finishDate)}</bdi>`, 'date')}${ev.budgetComplete && ev.spi != null ? kpi(t('works.spi'), num(ev.spi, 2), ev.spi < 0.95 ? 'bad' : 'good') : ''}</div>
      <section class="facility glass"><header><h3>${t('works.scurve')}</h3><span class="hint">${esc(t(`works.weighting.${st.weighting}`))}</span></header>
        ${sCurveSVG(curve, { asOfIndex: idx >= 0 ? idx : W().asOf > (curve.at(-1)?.date || '') ? curve.length - 1 : null, actual: st.actual, line: cssVar('--info') || '#a5b4ff', point: cssVar('--accent') || '#c8f53c', grid: cssVar('--line') || '#444' })}</section>
      <section class="facility glass gantt">
        ${st.rows.map((r) => {
          const left = (r.es / span) * 100, width = Math.max(r.duration ? (r.duration / span) * 100 : 0, 0.8);
          const pg = r.progress;
          const evk = pg.source === 'verified' ? 'verified' : pg.source === 'claimed' ? 'suggested' : 'unknown';
          const evTitle = pg.source === 'verified' ? t('works.verifiedBy', { date: pg.verified.date }) : pg.source === 'claimed' ? t('works.claimed', { n: num(pg.claimed.value, 0) }) : t('works.noProgress');
          return `<button class="g-row ${r.status}" data-task="${r.id}">
            <span class="g-name">${r.critical ? `<span class="crit" title="${t('works.critical')}">◆</span>` : ''}${esc(r.name)}<small><bdi dir="ltr" class="mono">${esc(r.startDate)} → ${esc(r.finishDate)}</bdi>${r.critical ? '' : ` · ${t('works.float', { n: r.float })}`}</small></span>
            <span class="g-track"><i class="g-today" style="inset-inline-start:${todayPos}%"></i><i class="g-bar ${r.critical ? 'crit' : ''}" style="inset-inline-start:${left}%;width:${width}%"><i class="g-fill" style="width:${r.actual}%"></i></i></span>
            <span class="g-state"><span class="ev ${evk}" title="${esc(evTitle)}"></span><b>${num(r.actual, 0)}%</b><span class="pill ${r.status === 'behind' ? 'bad' : r.status === 'done' ? 'good' : ''}">${t(`works.st.${r.status}`)}</span></span>
          </button>`;
        }).join('')}
      </section>`;
  }

  function renderDaily(p) {
    const list = reportsOf(p);
    return `<div class="section-head"><h2>${t('works.tab.daily')}</h2>${can(S.user, 'daily.create') ? `<button class="btn small" data-w="new-daily">${icon('plus')}${t('works.newDaily')}</button>` : ''}</div>
    <section class="facility glass">${list.map((r) => {
      const workers = (r.manpower || []).reduce((s, m) => s + m.count, 0);
      const pc = { approved: 'good', submitted: 'warn', returned: 'bad' }[r.status] || '';
      return `<div class="list-item tap" data-daily="${r.id}"><div class="grow"><b><bdi>${esc(r.date)}</bdi></b> · ${esc(userName(r.author))}<small>${workers} ${t('works.workers')} · ${(r.entries || []).length} ${t('works.task')} ${r.photos?.length ? `· 📷 ${r.photos.length}` : ''}</small></div><span class="pill ${pc}">${t(`works.ds.${r.status}`)}</span></div>`;
    }).join('') || `<p class="hint">${t('works.noDaily')}</p>`}</section>`;
  }

  function renderCosts(p) {
    if (!can(S.user, 'cost.view')) return `<section class="facility glass"><p class="hint">${t('common.denied', { role: t(`role.${S.user.role}`) })}</p></section>`;
    const c = cur(p);
    const tasks = tasksOf(p);
    const exps = expensesOf(p);
    let ev = null;
    try { if (p.startDate && tasks.length) ev = earnedValue(tasks, reportsOf(p), exps, p.startDate, W().asOf); } catch { ev = null; }
    const cats = expenseSummary(exps.filter((e) => e.date <= W().asOf));
    const max = Math.max(1, ...cats.map((x) => x.amount));
    const pays = paymentsOf(p);
    return `<div class="kpis-row">${ev?.budgetComplete ? `${kpi(t('works.bac'), fmtMoney(ev.bac, c))}${kpi(t('works.ev'), fmtMoney(ev.ev, c))}${kpi(t('works.ac'), fmtMoney(ev.ac, c))}${kpi(t('works.cpi'), ev.cpi == null ? '—' : num(ev.cpi, 2), ev.cpi != null && ev.cpi < 0.95 ? 'bad' : 'good')}` : kpi(t('works.ac'), fmtMoney(cats.reduce((s, x) => s + x.amount, 0), c))}</div>
    ${ev && !ev.budgetComplete ? `<p class="hint">${t('works.evNeedsBudget')}</p>` : ''}
    <div class="section-head"><h2>${t('works.byCategory')}</h2><span class="row">${exps.length ? `<button class="btn small" data-w="csv">${icon('download', 'width="16" height="16"')}${t('works.csv')}</button>` : ''}${can(S.user, 'cost.edit') ? `<button class="btn small" data-w="add-expense">${icon('plus')}${t('works.addExpense')}</button>` : ''}</span></div>
    <section class="facility glass">${cats.map((x) => `<div class="bar-row"><span>${t(`works.cat.${x.key}`)}</span><span class="bar"><i style="width:${(x.amount / max) * 100}%"></i></span><b>${fmtMoney(x.amount, c)}</b></div>`).join('') || `<p class="hint">${t('works.noExpenses')}</p>`}
      ${exps.slice(0, 50).map((e) => `<div class="list-item"><div class="grow">${esc(e.description || t(`works.cat.${e.category}`))}<small><bdi>${esc(e.date)}</bdi> · ${t(`works.cat.${e.category}`)}${e.vendor ? ` · ${esc(e.vendor)}` : ''}${e.taskId ? ` · ${esc(taskName(e.taskId))}` : ''}${e.receiptBlobId ? ' · 🧾' : ''}</small></div><b class="mono">${fmtMoney(Number(e.amount), c)}</b></div>`).join('')}</section>
    <div class="section-head"><h2>${t('works.payments')}</h2>${can(S.user, 'payment.prepare') && tasks.length ? `<button class="btn small" data-w="new-payment">${icon('plus')}${t('works.newPayment')}</button>` : ''}</div>
    <section class="facility glass">${pays.map((x) => `<div class="list-item tap" data-payment="${x.id}"><div class="grow"><b>${t('works.payment', { n: x.no })}</b><small><bdi>${esc(x.asOf)}</bdi> · ${t('works.net')}: ${fmtMoney(x.netThisPeriod, c)}</small></div><span class="pill ${x.status === 'certified' ? 'good' : 'warn'}">${t(`works.ps.${x.status}`)}</span></div>`).join('') || `<p class="hint">${t('works.noPayments')}</p>`}</section>`;
  }

  // ------------------------------------------------------------------ actions
  async function setup() {
    if (!guard('schedule.edit')) return;
    const p = project();
    const v = await prompt(t('works.setup'), [{ name: 'startDate', label: t('works.start'), type: 'date', value: p.startDate || today(), required: true }, { name: 'currency', label: t('works.currency'), value: p.currency || '' }, { name: 'tolerance', label: t('works.tolerance'), type: 'number', step: '1', value: String(p.tolerance ?? 5) }]);
    if (!v) return;
    await write([{ store: 'projects', value: { ...p, startDate: v.startDate, currency: v.currency.trim().toUpperCase().slice(0, 8), tolerance: Math.max(0, Number(v.tolerance) || 0) } }], { action: 'schedule.setup', entity: p.id, permission: 'schedule.edit', details: { startDate: v.startDate, currency: v.currency } });
    ctx.renderView();
  }

  function editTask(id = null) {
    const p = project();
    const editing = id ? find('tasks', id) : null;
    if (!editing && !guard('schedule.edit')) return;
    const ro = !can(S.user, 'schedule.edit');
    const others = tasksOf(p).filter((x) => x.id !== id);
    const depIds = new Set((editing?.deps || []).map((d) => (typeof d === 'string' ? d : d.id)));
    const lag = editing?.deps?.find((d) => typeof d === 'object')?.lag ?? 0;
    const assets = assetsOf(p);
    modal(`<h3>${editing ? esc(editing.name) : t('works.addTask')}</h3><form class="stack" id="tf">
      <label class="field">${t('works.taskName')}<input class="input" name="name" required value="${esc(editing?.name || '')}" ${ro ? 'disabled' : ''}></label>
      <div class="row2"><label class="field">${t('works.duration')}<input class="input" name="duration" type="number" min="0" step="1" required value="${esc(editing?.duration ?? 1)}" ${ro ? 'disabled' : ''}></label>
      <label class="field">${t('works.budget')} ${esc(cur(p))}<input class="input" name="budget" type="number" min="0" step="0.01" value="${esc(editing?.budget ?? '')}" ${ro ? 'disabled' : ''}></label></div>
      ${others.length ? `<fieldset class="field"><legend>${t('works.deps')}</legend><div class="checks">${others.map((o) => `<label class="check"><input type="checkbox" name="dep" value="${o.id}" ${depIds.has(o.id) ? 'checked' : ''} ${ro ? 'disabled' : ''}>${esc(o.name)}</label>`).join('')}</div></fieldset>
      <label class="field">${t('works.lag')}<input class="input" name="lag" type="number" step="1" value="${esc(lag)}" ${ro ? 'disabled' : ''}></label>` : ''}
      <label class="field">${t('works.notBefore')}<input class="input" name="notBefore" type="date" value="${esc(editing?.notBefore || '')}" ${ro ? 'disabled' : ''}></label>
      ${assets.length ? `<label class="field">${t('works.link')}<select class="input" name="assetId" ${ro ? 'disabled' : ''}><option value="">—</option>${assets.map((a) => `<option value="${a.id}" ${editing?.assetId === a.id ? 'selected' : ''}>${esc(a.tag)} · ${esc(a.name)}</option>`).join('')}</select></label>` : ''}
      <div class="row" style="justify-content:space-between">${editing && !ro ? `<button type="button" class="btn danger" data-del>${t('works.deleteTask')}</button>` : '<span></span>'}
      <span class="row"><button type="button" class="btn" data-close>${t('common.cancel')}</button>${ro ? '' : `<button class="btn primary">${t('common.save')}</button>`}</span></div></form>`, {
      onMount(m, close) {
        m.querySelector('[data-del]')?.addEventListener('click', async () => {
          const ops = [{ store: 'tasks', delete: id }, ...others.filter((o) => (o.deps || []).some((d) => (d.id || d) === id)).map((o) => ({ store: 'tasks', value: { ...o, deps: o.deps.filter((d) => (d.id || d) !== id) } }))];
          await write(ops, { action: 'task.delete', entity: id, permission: 'schedule.edit', details: { name: editing.name } });
          close(); ctx.renderView();
        });
        m.querySelector('#tf').addEventListener('submit', async (e) => {
          e.preventDefault();
          const fd = new FormData(e.target);
          const lagN = Math.round(Number(fd.get('lag')) || 0);
          const task = { ...(editing || { id: uid('tsk'), projectId: p.id, createdAt: new Date().toISOString(), order: others.length }), name: String(fd.get('name')).trim(), duration: Math.max(0, Math.round(Number(fd.get('duration')) || 0)), budget: fd.get('budget') === '' ? null : Math.max(0, Number(fd.get('budget'))), deps: fd.getAll('dep').map((d) => ({ id: d, lag: lagN })), notBefore: fd.get('notBefore') || null, assetId: fd.get('assetId') || null };
          try { schedule([...others, task], p.startDate); } catch (err) { return toast(err.code === 'CYCLE' ? t('works.cycle', { ids: err.ids.map((x) => (x === task.id ? task.name : taskName(x))).join(' → ') }) : err.message, true); }
          await write([{ store: 'tasks', value: task }], { action: editing ? 'task.update' : 'task.create', entity: task.id, permission: 'schedule.edit', details: { name: task.name, duration: task.duration, budget: task.budget, deps: task.deps.length } });
          close(); ctx.renderView();
        });
      },
    });
  }

  async function shrinkImage(file) {
    try {
      const bmp = await createImageBitmap(file);
      const k = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
      const c = Object.assign(document.createElement('canvas'), { width: Math.round(bmp.width * k), height: Math.round(bmp.height * k) });
      c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
      const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.82));
      return new Uint8Array(await blob.arrayBuffer());
    } catch { return new Uint8Array(await file.arrayBuffer()); }
  }

  function parseManpower(text) {
    return String(text || '').split(/\n+/).map((l) => l.trim()).filter(Boolean).map((l) => { const m = l.match(/^(.*?)[\s:=\-–]+(\d+)\s*$/); return m ? { trade: m[1].trim(), count: Number(m[2]) } : { trade: l, count: 0 }; });
  }

  function openDaily(id = null) {
    const p = project();
    const r = id ? find('dailyReports', id) : null;
    if (!r && !guard('daily.create')) return;
    const mine = !r || r.author === S.user.id;
    const editable = !r || (mine && ['draft', 'returned'].includes(r.status));
    const dis = editable ? '' : 'disabled';
    const tasks = tasksOf(p);
    const entry = (tid) => r?.entries?.find((e) => e.taskId === tid);
    const scans = scansOf(p).slice(0, 30);
    const canApprove = r && r.status === 'submitted' && can(S.user, 'daily.approve');
    modal(`<h3>${t('works.daily')}${r ? ` · <bdi>${esc(r.date)}</bdi> <span class="pill">${t(`works.ds.${r.status}`)}</span>` : ''}</h3>
      ${r?.history?.some((h) => h.action === 'return') && r.status === 'returned' ? `<p class="bad-text">${esc(r.history.filter((h) => h.action === 'return').at(-1).note)}</p>` : ''}
      <form class="stack" id="df">
      <div class="row2"><label class="field">${t('works.date')}<input class="input" type="date" name="date" required value="${esc(r?.date || W().asOf || today())}" ${dis}></label>
      <label class="field">${t('works.weather')}<select class="input" name="weather" ${dis}>${WEATHER.map((x) => `<option value="${x}" ${r?.weather === x ? 'selected' : ''}>${t(`works.weather.${x}`)}</option>`).join('')}</select></label></div>
      <label class="field">${t('works.manpower')}<textarea class="input" name="manpower" rows="3" placeholder="Mason: 4&#10;Steel fixer: 6" ${dis}>${esc((r?.manpower || []).map((m) => `${m.trade}: ${m.count}`).join('\n'))}</textarea></label>
      <label class="field">${t('works.equipment')}<input class="input" name="equipment" value="${esc(r?.equipment || '')}" ${dis}></label>
      ${tasks.length ? `<fieldset class="field"><legend>${t('works.workDone')}</legend><p class="hint" style="margin:0 0 6px">${t('works.progressHint')}</p>
        ${tasks.map((tk) => { const e = entry(tk.id); return `<div class="entry"><span>${esc(tk.name)}</span><input class="input" type="number" min="0" max="100" step="1" name="p_${tk.id}" value="${esc(e?.progress ?? '')}" placeholder="%" ${dis}><input class="input" name="n_${tk.id}" value="${esc(e?.note || '')}" placeholder="${t('works.note')}" ${dis}></div>`; }).join('')}</fieldset>` : ''}
      <label class="field">${t('works.issues')}<textarea class="input" name="issues" rows="2" ${dis}>${esc(r?.issues || '')}</textarea></label>
      ${scans.length ? `<fieldset class="field"><legend>${t('works.scans')}</legend><div class="checks">${scans.map((s) => `<label class="check"><input type="checkbox" name="scan" value="${s.id}" ${r?.scanIds?.includes(s.id) ? 'checked' : ''} ${dis}>${esc(find('assets', s.assetId)?.tag || '')} · ${esc(s.name)}</label>`).join('')}</div></fieldset>` : ''}
      <label class="field">${t('works.photos')}${r?.photos?.length ? ` <span class="hint">📷 ${r.photos.length}</span>` : ''}${editable ? '<input class="input" type="file" name="photos" accept="image/*" multiple>' : ''}</label>
      <div class="row wrap" style="justify-content:flex-end">
        ${r ? `<button type="button" class="btn" data-print>${icon('report', 'width="16" height="16"')}${t('works.print')}</button>` : ''}
        ${canApprove ? `<button type="button" class="btn" data-return>${t('works.return')}</button><button type="button" class="btn primary" data-approve>${t('works.approve')}</button>` : ''}
        ${editable ? `<button type="submit" class="btn" value="draft">${t('works.saveDraft')}</button>${can(S.user, 'daily.submit') ? `<button type="submit" class="btn primary" value="submit">${t('works.submit')}</button>` : ''}` : `<button type="button" class="btn" data-close>${t('common.close')}</button>`}
      </div></form>`, {
      wide: true,
      onMount(m, close) {
        const form = m.querySelector('#df');
        form.addEventListener('submit', async (e) => {
          e.preventDefault();
          const fd = new FormData(form);
          const intent = e.submitter?.value || 'draft';
          const entries = tasks.map((tk) => ({ taskId: tk.id, progress: fd.get(`p_${tk.id}`), note: String(fd.get(`n_${tk.id}`) || '').trim() })).filter((x) => x.progress !== '' && x.progress != null).map((x) => ({ ...x, progress: Math.min(100, Math.max(0, Number(x.progress))) }));
          const ops = [];
          const photos = [...(r?.photos || [])];
          for (const f of fd.getAll('photos').filter((f) => f && f.size)) { const bid = uid('dph'); ops.push({ blob: bid, bytes: await shrinkImage(f) }); photos.push(bid); }
          const base = r || { id: uid('dr'), projectId: p.id, author: S.user.id, createdAt: new Date().toISOString(), status: 'draft', history: [] };
          let rep = { ...base, date: fd.get('date'), weather: fd.get('weather'), manpower: parseManpower(fd.get('manpower')), equipment: String(fd.get('equipment') || '').trim(), entries, issues: String(fd.get('issues') || '').trim(), scanIds: fd.getAll('scan'), photos };
          let action = r ? 'daily.update' : 'daily.create', perm = 'daily.create';
          if (intent === 'submit') {
            try { rep.status = reportTransition(rep, 'submit', S.user.id); } catch (err) { return toast(err.message, true); }
            rep.history = [...(rep.history || []), { action: 'submit', by: S.user.id, byName: S.user.name, at: new Date().toISOString() }];
            action = 'daily.submit'; perm = 'daily.submit';
          }
          ops.push({ store: 'dailyReports', value: rep });
          await write(ops, { action, entity: rep.id, permission: perm, details: { date: rep.date, entries: entries.length, photos: photos.length } });
          close(); ctx.renderView();
        });
        const decide = async (action, note = '') => {
          let status;
          try { status = reportTransition(r, action, S.user.id, note); } catch (err) { return toast(err.code === 'SOD' ? t('works.sod') : err.message, true); }
          const rep = { ...r, status, ...(action === 'approve' ? { approvedBy: S.user.id, approvedAt: new Date().toISOString() } : {}), history: [...(r.history || []), { action, by: S.user.id, byName: S.user.name, at: new Date().toISOString(), note }] };
          await write([{ store: 'dailyReports', value: rep }], { action: `daily.${action}`, entity: r.id, permission: 'daily.approve', details: { date: r.date, note } });
          close(); ctx.renderView();
        };
        m.querySelector('[data-approve]')?.addEventListener('click', () => decide('approve'));
        m.querySelector('[data-return]')?.addEventListener('click', async () => { const v = await prompt(t('works.returnWhy'), [{ name: 'note', label: t('works.returnWhy'), type: 'textarea', required: true }]); if (v) decide('return', v.note); });
        m.querySelector('[data-print]')?.addEventListener('click', () => printDaily(r));
      },
    });
  }

  async function blobDataURL(id) {
    const raw = await ctx.repo.getBlob(id);
    if (!raw) return null;
    const blob = raw instanceof Blob ? raw : new Blob([raw], { type: 'image/jpeg' });
    return new Promise((res) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.onerror = () => res(null); fr.readAsDataURL(blob); });
  }

  async function printDaily(r) {
    const p = project();
    const photos = (await Promise.all((r.photos || []).map(blobDataURL))).filter(Boolean);
    const html = buildDailyReportHTML({ project: p, report: r, taskName, authorName: userName(r.author), approverName: r.approvedBy ? userName(r.approvedBy) : '', photos, scans: (r.scanIds || []).map((id) => find('scans', id)).filter(Boolean), org: await ctx.repo.kvGet('org'), generatedAt: new Date().toISOString(), author: S.user.name, appVersion: ctx.APP_VERSION });
    openHTML(html, `daily_${r.date}.html`);
  }

  async function progressReport() {
    const p = project();
    const tasks = tasksOf(p);
    const { st, error } = statusSafe(p);
    if (error) return toast(error.message, true);
    const asOf = W().asOf;
    const reps = reportsOf(p).filter((r) => r.date <= asOf).slice(0, 31);
    const html = buildProgressReportHTML({ project: p, asOf, status: st, ev: earnedValue(tasks, reportsOf(p), expensesOf(p), p.startDate, asOf), curve: sCurve(tasks, p.startDate), currency: cur(p),
      daily: reps.map((r) => ({ date: r.date, status: r.status, authorName: userName(r.author), workers: (r.manpower || []).reduce((s, m) => s + m.count, 0) })),
      byCategory: can(S.user, 'cost.view') ? expenseSummary(expensesOf(p).filter((e) => e.date <= asOf)) : [], org: await ctx.repo.kvGet('org'), generatedAt: new Date().toISOString(), author: S.user.name, appVersion: ctx.APP_VERSION });
    S.lastWorksReport = html;
    openHTML(html, `progress_${p.code || 'project'}_${asOf}.html`);
    await write([], { action: 'works.report', entity: p.id, details: { asOf, planned: Math.round(st.planned * 10) / 10, actual: Math.round(st.actual * 10) / 10 } });
  }

  async function addExpense() {
    if (!guard('cost.edit')) return;
    const p = project();
    const v = await prompt(t('works.addExpense'), [
      { name: 'date', label: t('works.date'), type: 'date', value: W().asOf || today(), required: true },
      { name: 'category', label: t('works.category'), type: 'select', value: 'material', options: EXPENSE_CATEGORIES.map((c) => [c, t(`works.cat.${c}`)]) },
      { name: 'amount', label: `${t('works.amount')} ${cur(p)}`, type: 'number', step: '0.01', required: true },
      { name: 'description', label: t('works.description') }, { name: 'vendor', label: t('works.vendor') }, { name: 'ref', label: t('works.ref') },
      ...(tasksOf(p).length ? [{ name: 'taskId', label: t('works.task'), type: 'select', value: '', options: [['', '—'], ...tasksOf(p).map((x) => [x.id, x.name])] }] : []),
      { name: 'receipt', label: t('works.receipt'), type: 'file', accept: 'image/*' },
    ]);
    if (!v) return;
    const amount = Number(v.amount);
    if (!Number.isFinite(amount) || amount < 0) return toast(t('common.error', { msg: t('works.amount') }), true);
    const ops = [];
    const e = { id: uid('exp'), projectId: p.id, date: v.date, category: v.category, amount: Math.round(amount * 100) / 100, currency: cur(p), description: v.description.trim(), vendor: v.vendor.trim(), ref: v.ref.trim(), taskId: v.taskId || null, createdBy: S.user.id, createdAt: new Date().toISOString() };
    if (v.receipt && v.receipt.size) { e.receiptBlobId = uid('rcp'); ops.push({ blob: e.receiptBlobId, bytes: await shrinkImage(v.receipt) }); }
    ops.push({ store: 'expenses', value: e });
    await write(ops, { action: 'expense.create', entity: e.id, permission: 'cost.edit', details: { amount: e.amount, category: e.category, date: e.date } });
    ctx.renderView();
  }

  async function newPayment() {
    if (!guard('payment.prepare')) return;
    const p = project();
    const prev = paymentsOf(p);
    const last = prev.at(-1);
    const v = await prompt(t('works.newPayment'), [{ name: 'asOf', label: t('works.asOf'), type: 'date', value: W().asOf || today(), required: true }, { name: 'retention', label: t('works.retention'), type: 'number', step: '0.01', value: String(last?.retentionPct ?? 0) }, { name: 'advance', label: t('works.advance'), type: 'number', step: '0.01', value: String(last?.advanceRecoveryPct ?? 0) }]);
    if (!v) return;
    if (last && v.asOf < last.asOf) return toast(t('common.error', { msg: `${t('works.asOf')} < ${last.asOf}` }), true);
    const calc = paymentApplication(tasksOf(p), reportsOf(p), v.asOf, { retentionPct: v.retention, advanceRecoveryPct: v.advance, previous: prev });
    const pay = { id: uid('pay'), projectId: p.id, no: (last?.no || 0) + 1, status: 'prepared', preparedBy: S.user.id, preparedAt: new Date().toISOString(), currency: cur(p), ...calc };
    await write([{ store: 'payments', value: pay }], { action: 'payment.prepare', entity: pay.id, permission: 'payment.prepare', details: { no: pay.no, asOf: pay.asOf, net: pay.netThisPeriod, cumulative: pay.cumulativeGross } });
    openPayment(pay.id);
    ctx.renderView();
  }

  function openPayment(id) {
    const p = project();
    const x = find('payments', id);
    const canCertify = x.status === 'prepared' && can(S.user, 'payment.certify') && x.preparedBy !== S.user.id;
    const c = x.currency || cur(p);
    modal(`<h3>${t('works.payment', { n: x.no })} <span class="pill ${x.status === 'certified' ? 'good' : 'warn'}">${t(`works.ps.${x.status}`)}</span></h3>
      <p class="hint">${t('works.notTaxInvoice')}</p>
      <div class="steps-list"><span>${t('works.cumulative')}</span><span>${fmtMoney(x.cumulativeGross, c)}</span><span>${t('works.previous')}</span><span>− ${fmtMoney(x.previousGross, c)}</span><span>${t('works.thisPeriod')}</span><span>${fmtMoney(x.thisPeriodGross, c)}</span><span>${t('works.retention')}</span><span>− ${fmtMoney(x.retention, c)}</span><span>${t('works.advance')}</span><span>− ${fmtMoney(x.advanceRecovery, c)}</span><span><b>${t('works.net')}</b></span><span><b>${fmtMoney(x.netThisPeriod, c)}</b></span></div>
      ${x.pendingClaims ? `<p class="hint">${t('works.pendingClaims', { n: x.pendingClaims })}</p>` : ''}
      <div class="row" style="justify-content:flex-end;margin-top:12px"><button class="btn" data-print>${icon('report', 'width="16" height="16"')}${t('works.print')}</button>${canCertify ? `<button class="btn primary" data-certify>${t('works.certify')}</button>` : ''}<button class="btn" data-close>${t('common.close')}</button></div>`, {
      onMount(m, close) {
        m.querySelector('[data-print]').addEventListener('click', async () => openHTML(buildPaymentHTML({ project: p, payment: x, currency: c, preparedBy: userName(x.preparedBy), certifiedBy: x.certifiedBy ? userName(x.certifiedBy) : '', org: await ctx.repo.kvGet('org'), generatedAt: new Date().toISOString(), author: S.user.name, appVersion: ctx.APP_VERSION }), `payment_${x.no}.html`));
        m.querySelector('[data-certify]')?.addEventListener('click', async () => {
          await write([{ store: 'payments', value: { ...x, status: 'certified', certifiedBy: S.user.id, certifiedAt: new Date().toISOString() } }], { action: 'payment.certify', entity: x.id, permission: 'payment.certify', details: { no: x.no, net: x.netThisPeriod } });
          close(); ctx.renderView();
        });
      },
    });
  }

  function exportCSV() {
    const p = project();
    download(new TextEncoder().encode('\ufeff' + expensesCSV(expensesOf(p), taskName)), `expenses_${p.code || 'project'}_${today()}.csv`, 'text/csv');
  }

  // ------------------------------------------------------------------ bind
  function bind(v) {
    v.querySelectorAll('[data-wtab]').forEach((b) => b.addEventListener('click', () => { W().tab = b.dataset.wtab; ctx.renderView(); }));
    v.querySelector('#asOf')?.addEventListener('change', (e) => { if (e.target.value) { W().asOf = e.target.value; ctx.renderView(); } });
    v.querySelectorAll('[data-task]').forEach((b) => b.addEventListener('click', () => editTask(b.dataset.task)));
    v.querySelectorAll('[data-daily]').forEach((b) => b.addEventListener('click', () => openDaily(b.dataset.daily)));
    v.querySelectorAll('[data-payment]').forEach((b) => b.addEventListener('click', () => openPayment(b.dataset.payment)));
    const acts = { setup, 'add-task': () => editTask(), 'new-daily': () => openDaily(), 'add-expense': addExpense, 'new-payment': newPayment, csv: exportCSV, 'progress-report': progressReport };
    v.querySelectorAll('[data-w]').forEach((b) => b.addEventListener('click', () => acts[b.dataset.w]?.()));
  }

  return { render, bind };
}
