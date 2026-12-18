import test from 'node:test';
import assert from 'node:assert/strict';
import { schedule, plannedFraction, taskProgress, progressStatus, sCurve, earnedValue, expenseSummary, paymentApplication, reportTransition, expensesCSV, toDay, fromDay } from '../../web/src/core/controls.js';

// Textbook network: A(3) → B(2) → D(4); A → C(5) → D; E(1) after C with lag 2.
const net = [
  { id: 'A', name: 'Excavation', duration: 3, deps: [], budget: 3000 },
  { id: 'B', name: 'Blinding', duration: 2, deps: ['A'], budget: 1000 },
  { id: 'C', name: 'Rebar', duration: 5, deps: ['A'], budget: 5000 },
  { id: 'D', name: 'Concrete', duration: 4, deps: ['B', 'C'], budget: 8000 },
  { id: 'E', name: 'Inspection', duration: 1, deps: [{ id: 'C', lag: 2 }], budget: 500 },
];
const START = '2027-01-01';

test('dates round-trip', () => {
  assert.equal(fromDay(toDay('2027-03-15')), '2027-03-15');
  assert.equal(toDay('2027-01-02') - toDay('2027-01-01'), 1);
});

test('CPM forward/backward pass, float and critical path', () => {
  const r = schedule(net, START);
  const g = (id) => r.tasks.get(id);
  assert.deepEqual([g('A').es, g('A').ef], [0, 3]);
  assert.deepEqual([g('B').es, g('B').ef], [3, 5]);
  assert.deepEqual([g('C').es, g('C').ef], [3, 8]);
  assert.deepEqual([g('D').es, g('D').ef], [8, 12]);
  assert.deepEqual([g('E').es, g('E').ef], [10, 11]);
  assert.equal(r.finish, 12);
  assert.equal(g('B').float, 3);
  assert.equal(g('E').float, 1);
  assert.deepEqual(['A', 'B', 'C', 'D', 'E'].filter((id) => g(id).critical), ['A', 'C', 'D']);
});

test('CPM honours notBefore constraints and milestones', () => {
  const r = schedule([{ id: 'M', duration: 0, deps: [] }, { id: 'X', duration: 2, deps: ['M'], notBefore: '2027-01-05' }], START);
  assert.equal(r.tasks.get('X').es, 4);
  assert.equal(r.tasks.get('M').ef, 0);
});

test('CPM rejects cycles and unknown predecessors', () => {
  assert.throws(() => schedule([{ id: 'a', duration: 1, deps: ['b'] }, { id: 'b', duration: 1, deps: ['a'] }], START), (e) => e.code === 'CYCLE' && e.ids.length === 2);
  assert.throws(() => schedule([{ id: 'a', duration: 1, deps: ['zz'] }], START), (e) => e.code === 'MISSING_DEP');
});

test('planned fraction is linear over the task days', () => {
  const c = { es: 2, ef: 6, duration: 4 };
  assert.equal(plannedFraction(c, 1), 0);
  assert.equal(plannedFraction(c, 2), 0.25);
  assert.equal(plannedFraction(c, 5), 1);
  assert.equal(plannedFraction({ es: 3, ef: 3, duration: 0 }, 3), 1);
});

const reports = [
  { id: 'r1', date: '2027-01-02', status: 'approved', author: 'tech', approvedBy: 'eng', entries: [{ taskId: 'A', progress: 50 }] },
  { id: 'r2', date: '2027-01-03', status: 'approved', author: 'tech', approvedBy: 'eng', entries: [{ taskId: 'A', progress: 100 }] },
  { id: 'r3', date: '2027-01-05', status: 'submitted', author: 'tech', entries: [{ taskId: 'C', progress: 40 }] },
  { id: 'r4', date: '2027-01-05', status: 'approved', author: 'eng', approvedBy: 'eng', entries: [{ taskId: 'B', progress: 90 }] }, // self-approved: not verified
  { id: 'r5', date: '2027-01-04', status: 'draft', author: 'tech', entries: [{ taskId: 'B', progress: 100 }] },
];

test('progress comes only from reports; verified requires an independent approver', () => {
  assert.deepEqual(taskProgress('A', reports).verified, { value: 100, reportId: 'r2', date: '2027-01-03' });
  assert.equal(taskProgress('A', reports, '2027-01-02').value, 50);
  const c = taskProgress('C', reports);
  assert.equal(c.source, 'claimed'); assert.equal(c.value, 0); assert.equal(c.claimed.value, 40);
  const b = taskProgress('B', reports);
  assert.equal(b.source, 'claimed', 'self-approved report is not verification');
  assert.equal(taskProgress('D', reports).source, 'none');
});

test('progress status flags behind tasks and weights by budget', () => {
  const st = progressStatus(net, reports, START, '2027-01-05'); // day 4
  const row = (id) => st.rows.find((r) => r.id === id);
  assert.equal(st.weighting, 'budget');
  assert.equal(row('A').status, 'done');
  assert.equal(row('C').planned, 40); // days 3,4 of 5
  assert.equal(row('C').status, 'behind'); // 40 planned, 0 verified
  assert.equal(row('B').planned, 100); // days 3,4 of 2 → complete by plan
  assert.equal(row('B').status, 'behind'); // its only report is self-approved
  assert.equal(row('D').status, 'not-started');
  // planned % = (3000*100 + 1000*100 + 5000*40) / 17500
  assert.ok(Math.abs(st.planned - (300000 + 100000 + 200000) / 17500) < 1e-9);
  assert.ok(Math.abs(st.actual - 300000 / 17500) < 1e-9);
  assert.equal(st.finishDate, '2027-01-12');
  assert.deepEqual(st.critical, ['A', 'C', 'D']);
});

test('without budgets progress is duration-weighted', () => {
  const nb = net.map(({ budget, ...t }) => t);
  assert.equal(progressStatus(nb, [], START, '2027-01-01').weighting, 'duration');
});

test('S-curve rises monotonically to 100 %', () => {
  const s = sCurve(net, START);
  assert.equal(s.length, 12);
  for (let i = 1; i < s.length; i++) assert.ok(s[i].planned >= s[i - 1].planned - 1e-9);
  assert.ok(Math.abs(s[s.length - 1].planned - 100) < 1e-9);
});

test('earned value uses verified progress and recorded expenses', () => {
  const exp = [{ date: '2027-01-02', amount: 2500.5, category: 'labour' }, { date: '2027-01-04', amount: '1000', category: 'material' }, { date: '2027-02-01', amount: 99, category: 'other' }];
  const e = earnedValue(net, reports, exp, START, '2027-01-05');
  assert.equal(e.bac, 17500);
  assert.equal(e.ev, 3000);
  assert.equal(e.ac, 3500.5);
  assert.equal(e.pv, 3000 + 1000 + 2000);
  assert.ok(Math.abs(e.spi - 3000 / 6000) < 1e-12);
  assert.ok(Math.abs(e.cpi - 3000 / 3500.5) < 1e-12);
  assert.equal(e.cv, -500.5);
});

test('expense summary and CSV', () => {
  const exp = [{ date: '2027-01-02', amount: 0.1, category: 'labour' }, { date: '2027-01-09', amount: 0.2, category: 'labour', description: 'Crew, "night"' }];
  assert.deepEqual(expenseSummary(exp), [{ key: 'labour', amount: 0.3 }]);
  assert.deepEqual(expenseSummary(exp, 'month'), [{ key: '2027-01', amount: 0.3 }]);
  const csv = expensesCSV(exp);
  assert.match(csv, /"Crew, ""night"""/);
  assert.equal(csv.split('\r\n').length, 4);
});

test('payment application: verified only, previous certificates, retention', () => {
  const p1 = paymentApplication(net, reports, '2027-01-03', { retentionPct: 10 });
  assert.equal(p1.cumulativeGross, 3000);
  assert.equal(p1.thisPeriodGross, 3000);
  assert.equal(p1.retention, 300);
  assert.equal(p1.netThisPeriod, 2700);
  const more = [...reports, { id: 'r6', date: '2027-01-08', status: 'approved', author: 'tech', approvedBy: 'eng', entries: [{ taskId: 'C', progress: 100 }] }];
  const p2 = paymentApplication(net, more, '2027-01-09', { retentionPct: 10, advanceRecoveryPct: 5, previous: [p1] });
  assert.equal(p2.cumulativeGross, 8000);
  assert.equal(p2.previousGross, 3000);
  assert.equal(p2.thisPeriodGross, 5000);
  assert.equal(p2.retention, 500);
  assert.equal(p2.advanceRecovery, 250);
  assert.equal(p2.netThisPeriod, 4250);
  assert.equal(p2.pendingClaims, 1, 'B has a claim above its verified value');
});

test('daily report workflow enforces separation of duties', () => {
  assert.equal(reportTransition({ status: 'draft', author: 'u1' }, 'submit', 'u1'), 'submitted');
  assert.throws(() => reportTransition({ status: 'submitted', author: 'u1' }, 'approve', 'u1'), (e) => e.code === 'SOD');
  assert.equal(reportTransition({ status: 'submitted', author: 'u1' }, 'approve', 'u2'), 'approved');
  assert.throws(() => reportTransition({ status: 'submitted', author: 'u1' }, 'return', 'u2', ''));
  assert.equal(reportTransition({ status: 'returned', author: 'u1' }, 'submit', 'u1'), 'submitted');
  assert.throws(() => reportTransition({ status: 'approved', author: 'u1' }, 'submit', 'u1'));
});
