// QA/QC rules: inspection workflow state machine and criteria assessment.
// Principle: the system NEVER labels a component compliant on its own. It can
// state that measured deviation "meets the stated criteria" only when the
// criteria, their basis, confirmed units, adequate registration and required
// evidence are all present — and even then the result is "pending review" until
// a reviewer (different from the author) approves it.
import { can } from './security.js';

export const INSPECTION_STATES = ['draft', 'submitted', 'approved', 'rejected'];

const TRANSITIONS = {
  submit: { from: ['draft', 'rejected'], to: 'submitted', perm: 'inspection.submit' },
  approve: { from: ['submitted'], to: 'approved', perm: 'inspection.review', separation: true },
  reject: { from: ['submitted'], to: 'rejected', perm: 'inspection.review', separation: true, needsComment: true },
  reopen: { from: ['approved', 'rejected'], to: 'draft', perm: 'inspection.submit' },
};

export function allowedActions(inspection, user) {
  return Object.entries(TRANSITIONS).filter(([, t]) =>
    t.from.includes(inspection.status) && can(user, t.perm) && !(t.separation && inspection.createdBy === user.id)
  ).map(([k]) => k);
}

/** Pure transition. Throws with a user-facing reason if not allowed. */
export function transition(inspection, action, user, { comment = '', at = new Date().toISOString() } = {}) {
  const t = TRANSITIONS[action];
  if (!t) throw new Error(`Unknown action ${action}`);
  if (!t.from.includes(inspection.status)) throw new Error(`Cannot ${action} an inspection in state "${inspection.status}"`);
  if (!can(user, t.perm)) throw new Error(`Role "${user.role}" cannot ${action} inspections`);
  if (t.separation && inspection.createdBy === user.id) throw new Error('Separation of duties: the author cannot review their own inspection');
  if (t.needsComment && !comment.trim()) throw new Error('A rejection requires a comment');
  if (action === 'submit') {
    const a = assessCriteria(inspection);
    if (a.state === 'incomplete-setup') throw new Error('Define acceptance criteria and their basis before submitting');
  }
  return {
    ...inspection,
    status: t.to,
    history: [...(inspection.history || []), { action, from: inspection.status, to: t.to, by: user.id, role: user.role, comment, at }],
  };
}

/**
 * Evaluate an inspection against its stated criteria.
 * inspection: { criteria:{tolerance, statistic:'p95'|'p99'|'maxAbs', basis, requiredEvidence:[]},
 *   comparison?: {deviation:{p95,p99,maxAbs,coverage}, registration:{rmse,degenerate,weaklyConstrained}},
 *   unitsConfirmed:boolean, observations:[{photos:[]}], status }
 * returns { state, label, missing:[...], value, statistic }
 * state: 'incomplete-setup' | 'insufficient-evidence' | 'meets-criteria' | 'exceeds-criteria'
 */
export function assessCriteria(inspection) {
  const c = inspection.criteria || {};
  const missing = [];
  if (!(c.tolerance > 0)) missing.push('criteria.tolerance');
  if (!c.basis || !c.basis.trim()) missing.push('criteria.basis');
  if (missing.length) return { state: 'incomplete-setup', missing };

  const cmp = inspection.comparison;
  if (!cmp) missing.push('evidence.comparison');
  if (!inspection.unitsConfirmed) missing.push('evidence.unitsConfirmed');
  if (cmp) {
    const reg = cmp.registration || {};
    if (reg.degenerate) missing.push('evidence.registrationObservable');
    else if (reg.weaklyConstrained && !inspection.registrationAcknowledged) missing.push('evidence.registrationAcknowledged');
    if (!(reg.rmse <= c.tolerance / 3)) missing.push('evidence.registrationAccuracy');
    const cov = cmp.deviation?.coverage;
    if (cov == null || cov < (c.minCoverage ?? 0.9)) missing.push('evidence.coverage');
  }
  for (const ev of c.requiredEvidence || []) {
    if (ev === 'photo' && !(inspection.observations || []).some((o) => (o.photos || []).length)) missing.push('evidence.photo');
  }
  if (missing.length) return { state: 'insufficient-evidence', missing };
  const statistic = c.statistic || 'p99';
  const value = cmp.deviation[statistic];
  const state = value <= c.tolerance ? 'meets-criteria' : 'exceeds-criteria';
  return { state, missing: [], statistic, value, tolerance: c.tolerance, pendingReview: inspection.status !== 'approved' };
}
