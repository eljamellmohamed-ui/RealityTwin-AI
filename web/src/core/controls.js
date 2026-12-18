// Project controls for contracting and maintenance work: schedule (CPM), progress with
// evidence, earned value, expenses and progress-payment applications.
//
// Pure functions only (no DOM, no storage) so every number shown in the UI is unit-tested.
//
// Conventions
// - Durations are CALENDAR days. Dependencies are finish-to-start with an optional lag (days).
// - A task with duration d that starts on day s occupies days s … s+d-1 and finishes at the
//   END of day s+d-1. Its successors start on day s+d (+ lag). Milestones have d = 0.
// - Progress is never invented: a task's actual progress comes only from daily-report entries.
//   It is 'verified' when the report was approved by someone other than its author, otherwise
//   'claimed'. Earned value and payment applications use VERIFIED progress only.
// - Money is handled in minor units (integer cents) internally to avoid float drift.
// STATUS: production-candidate logic; UI in src/ui/works.js.

const DAY = 86400000;
export const toDay = (iso) => Math.floor(Date.parse(`${String(iso).slice(0, 10)}T00:00:00Z`) / DAY);
export const fromDay = (n) => new Date(n * DAY).toISOString().slice(0, 10);
export const cents = (x) => Math.round(Number(x || 0) * 100);
export const money = (c) => c / 100;

/**
 * Critical path method. tasks: [{id, duration, deps:[id|{id,lag}], notBefore?: 'YYYY-MM-DD'}]
 * Returns Map id → {es, ef, ls, lf, float, critical} in day indices relative to projectStart,
 * plus finish (project duration in days). Throws {code:'CYCLE', ids} on circular dependencies
 * and {code:'MISSING_DEP'} on unknown predecessors.
 */
export function schedule(tasks, projectStart) {
  const start = toDay(projectStart);
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const preds = new Map(tasks.map((t) => [t.id, (t.deps || []).map((d) => (typeof d === 'string' ? { id: d, lag: 0 } : { id: d.id, lag: Number(d.lag) || 0 }))]));
  for (const [id, ps] of preds) for (const p of ps) if (!byId.has(p.id)) throw Object.assign(new Error(`Task ${id} depends on unknown task ${p.id}`), { code: 'MISSING_DEP', id, dep: p.id });
  // Topological order (Kahn); leftovers form a cycle.
  const indeg = new Map(tasks.map((t) => [t.id, preds.get(t.id).length]));
  const succ = new Map(tasks.map((t) => [t.id, []]));
  for (const [id, ps] of preds) for (const p of ps) succ.get(p.id).push({ id, lag: p.lag });
  const order = [];
  const queue = tasks.filter((t) => indeg.get(t.id) === 0).map((t) => t.id);
  while (queue.length) {
    const id = queue.shift();
    order.push(id);
    for (const s of succ.get(id)) { indeg.set(s.id, indeg.get(s.id) - 1); if (indeg.get(s.id) === 0) queue.push(s.id); }
  }
  if (order.length !== tasks.length) {
    const ids = tasks.filter((t) => !order.includes(t.id)).map((t) => t.id);
    throw Object.assign(new Error(`Circular dependency between tasks: ${ids.join(', ')}`), { code: 'CYCLE', ids });
  }
  const out = new Map();
  for (const id of order) {
    const t = byId.get(id);
    const d = Math.max(0, Math.round(Number(t.duration) || 0));
    let es = t.notBefore ? Math.max(0, toDay(t.notBefore) - start) : 0;
    for (const p of preds.get(id)) es = Math.max(es, out.get(p.id).ef + p.lag);
    out.set(id, { es, ef: es + d, duration: d });
  }
  const finish = Math.max(0, ...[...out.values()].map((v) => v.ef));
  for (const id of [...order].reverse()) {
    const v = out.get(id);
    let lf = finish;
    for (const s of succ.get(id)) lf = Math.min(lf, out.get(s.id).ls - s.lag);
    v.lf = lf; v.ls = lf - v.duration; v.float = v.ls - v.es; v.critical = v.float === 0;
  }
  return { tasks: out, finish, start };
}

/** Planned fraction complete (0…1) of a task at the END of calendar day `day` (index from project start). */
export function plannedFraction(cpm, day) {
  if (cpm.duration === 0) return day >= cpm.es ? 1 : 0;
  return Math.min(1, Math.max(0, (day + 1 - cpm.es) / cpm.duration));
}

/**
 * Actual progress of a task from daily reports, as of `asOf` (inclusive).
 * Latest approved entry → verified; a later submitted entry is returned separately as `claimed`.
 * reports: [{id, date, status, author, approvedBy, entries:[{taskId, progress}]}]
 */
export function taskProgress(taskId, reports, asOf = '9999-12-31') {
  let verified = null; let claimed = null;
  const sorted = reports.filter((r) => r.date <= asOf).sort((a, b) => (a.date === b.date ? String(a.id).localeCompare(String(b.id)) : a.date < b.date ? -1 : 1));
  for (const r of sorted) {
    const e = (r.entries || []).find((x) => x.taskId === taskId && x.progress !== '' && x.progress != null && Number.isFinite(Number(x.progress)));
    if (!e) continue;
    const value = Math.min(100, Math.max(0, Number(e.progress)));
    const isVerified = r.status === 'approved' && r.approvedBy && r.approvedBy !== r.author;
    if (isVerified) { verified = { value, reportId: r.id, date: r.date }; claimed = null; }
    else if (r.status === 'submitted' || r.status === 'approved') claimed = { value, reportId: r.id, date: r.date };
  }
  return { verified, claimed, value: verified?.value ?? 0, source: verified ? 'verified' : claimed ? 'claimed' : 'none' };
}

/**
 * Status of every task and the project as of a date.
 * Weights: budget when every task has a budget > 0, otherwise duration (milestones weight 0).
 * tolerance: percentage points behind plan before a task is flagged 'behind'.
 */
export function progressStatus(tasks, reports, projectStart, asOf, { tolerance = 5 } = {}) {
  const cpm = schedule(tasks, projectStart);
  const day = toDay(asOf) - cpm.start;
  const useBudget = tasks.length > 0 && tasks.every((t) => cents(t.budget) > 0);
  const rows = tasks.map((t) => {
    const c = cpm.tasks.get(t.id);
    const planned = plannedFraction(c, day) * 100;
    const pr = taskProgress(t.id, reports, asOf);
    const actual = pr.value;
    let status = 'not-started';
    if (actual >= 100) status = 'done';
    else if (planned - actual > tolerance) status = 'behind';
    else if (actual > 0) status = 'in-progress';
    else if (planned > 0) status = 'due';
    return { id: t.id, name: t.name, ...c, startDate: fromDay(cpm.start + c.es), finishDate: fromDay(cpm.start + c.ef - (c.duration ? 1 : 0)), planned, actual, progress: pr, status, weight: useBudget ? cents(t.budget) : c.duration, budget: cents(t.budget) };
  });
  const W = rows.reduce((s, r) => s + r.weight, 0);
  const pct = (k) => (W ? rows.reduce((s, r) => s + r.weight * r[k], 0) / W : 0);
  return { rows, planned: pct('planned'), actual: pct('actual'), weighting: useBudget ? 'budget' : 'duration', finishDate: fromDay(cpm.start + cpm.finish - 1), durationDays: cpm.finish, day, critical: rows.filter((r) => r.critical).map((r) => r.id) };
}

/** Cumulative planned % per day (S-curve) from project start to finish, same weighting as progressStatus. */
export function sCurve(tasks, projectStart) {
  if (!tasks.length) return [];
  const cpm = schedule(tasks, projectStart);
  const useBudget = tasks.every((t) => cents(t.budget) > 0);
  const w = tasks.map((t) => (useBudget ? cents(t.budget) : cpm.tasks.get(t.id).duration));
  const W = w.reduce((a, b) => a + b, 0) || 1;
  const out = [];
  for (let d = 0; d < Math.max(1, cpm.finish); d++) out.push({ date: fromDay(cpm.start + d), planned: tasks.reduce((s, t, i) => s + w[i] * plannedFraction(cpm.tasks.get(t.id), d), 0) / W * 100 });
  return out;
}

/** Earned value as of a date (budgets required). Values in currency units; indices null when undefined. */
export function earnedValue(tasks, reports, expenses, projectStart, asOf) {
  const st = progressStatus(tasks, reports, projectStart, asOf);
  const bac = st.rows.reduce((s, r) => s + r.budget, 0);
  const pv = st.rows.reduce((s, r) => s + r.budget * r.planned / 100, 0);
  const ev = st.rows.reduce((s, r) => s + r.budget * r.actual / 100, 0);
  const ac = expenses.filter((e) => e.date <= asOf).reduce((s, e) => s + cents(e.amount), 0);
  const r2 = (x) => Math.round(x) / 100;
  return {
    bac: r2(bac), pv: r2(pv), ev: r2(ev), ac: r2(ac), sv: r2(ev - pv), cv: r2(ev - ac),
    spi: pv > 0 ? ev / pv : null, cpi: ac > 0 ? ev / ac : null,
    eac: ac > 0 && ev > 0 ? r2(bac / (ev / ac)) : null,
    budgetComplete: tasks.length > 0 && tasks.every((t) => cents(t.budget) > 0),
  };
}

/** Sum expenses by a key ('category' | 'taskId' | month). */
export function expenseSummary(expenses, key = 'category') {
  const m = new Map();
  for (const e of expenses) {
    const k = key === 'month' ? String(e.date).slice(0, 7) : e[key] || '—';
    m.set(k, (m.get(k) || 0) + cents(e.amount));
  }
  return [...m.entries()].map(([k, c]) => ({ key: k, amount: money(c) })).sort((a, b) => b.amount - a.amount);
}

/**
 * Progress-payment application (مستخلص). Uses VERIFIED progress only.
 * Not a tax invoice: taxes and statutory deductions depend on jurisdiction and contract and are
 * deliberately not computed here.
 * previous: earlier applications [{cumulativeGross}] — the latest one is the basis.
 */
export function paymentApplication(tasks, reports, asOf, { retentionPct = 0, advanceRecoveryPct = 0, previous = [] } = {}) {
  const lines = tasks.filter((t) => cents(t.budget) > 0).map((t) => {
    const p = taskProgress(t.id, reports, asOf);
    const value = Math.round(cents(t.budget) * (p.verified?.value ?? 0) / 100);
    return { taskId: t.id, name: t.name, budget: money(cents(t.budget)), verifiedPct: p.verified?.value ?? 0, value: money(value), unverifiedClaimPct: p.claimed?.value ?? null };
  });
  const gross = lines.reduce((s, l) => s + cents(l.value), 0);
  const prev = previous.length ? cents(previous[previous.length - 1].cumulativeGross) : 0;
  const thisGross = gross - prev;
  const retention = Math.round(thisGross * Number(retentionPct || 0) / 100);
  const advance = Math.round(thisGross * Number(advanceRecoveryPct || 0) / 100);
  return {
    asOf, lines, cumulativeGross: money(gross), previousGross: money(prev), thisPeriodGross: money(thisGross),
    retentionPct: Number(retentionPct || 0), retention: money(retention), advanceRecoveryPct: Number(advanceRecoveryPct || 0), advanceRecovery: money(advance),
    netThisPeriod: money(thisGross - retention - advance),
    pendingClaims: lines.filter((l) => l.unverifiedClaimPct != null && l.unverifiedClaimPct > l.verifiedPct).length,
  };
}

/** Daily-report workflow. Returns the new status or throws with a reason. */
export function reportTransition(report, action, userId, note = '') {
  const s = report.status || 'draft';
  if (action === 'submit') { if (!['draft', 'returned'].includes(s)) throw new Error(`Cannot submit a ${s} report`); return 'submitted'; }
  if (action === 'approve') {
    if (s !== 'submitted') throw new Error(`Cannot approve a ${s} report`);
    if (report.author === userId) throw Object.assign(new Error('The author cannot approve their own report'), { code: 'SOD' });
    return 'approved';
  }
  if (action === 'return') { if (s !== 'submitted') throw new Error(`Cannot return a ${s} report`); if (!note.trim()) throw new Error('A reason is required'); return 'returned'; }
  throw new Error(`Unknown action ${action}`);
}

export const EXPENSE_CATEGORIES = ['labour', 'material', 'equipment', 'subcontract', 'transport', 'other'];

/** CSV (RFC 4180) for expenses. */
export function expensesCSV(expenses, taskName = (id) => id) {
  const q = (v) => { const s = String(v ?? ''); return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const head = ['date', 'category', 'description', 'vendor', 'reference', 'task', 'amount', 'currency'];
  return [head.join(','), ...expenses.map((e) => [e.date, e.category, e.description, e.vendor, e.ref, e.taskId ? taskName(e.taskId) : '', money(cents(e.amount)).toFixed(2), e.currency].map(q).join(','))].join('\r\n') + '\r\n';
}
