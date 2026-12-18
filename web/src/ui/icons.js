// Minimal stroke icon set (24px grid, 1.8 stroke). Original drawings.
const P = {
  back: '<path d="M15 5l-7 7 7 7"/>',
  works: '<path d="M4 4v16h16"/><path d="M7 7.5h6M9.5 11.5h7M12 15.5h5" stroke-width="2.6"/>',
  logo: '<path d="M12 2.8 20 7.4v9.2L12 21.2 4 16.6V7.4z"/><path d="M12 12 20 7.4M12 12 4 7.4M12 12v9.2" opacity=".45"/><path d="M7.2 4.9c3-1.9 6.6-1.9 9.6 0" stroke-dasharray="1.6 2"/>',
  atlas: '<circle cx="6" cy="6" r="2.4"/><circle cx="18" cy="7" r="2.4"/><circle cx="12" cy="17.5" r="2.4"/><path d="M8.2 7 15.7 7M7.4 8 10.8 15.4M16.8 9.1l-3.6 6.3"/>',
  stage: '<path d="M12 3 20 7.5v9L12 21l-8-4.5v-9z"/><path d="M12 12v9M12 12l8-4.5M12 12 4 7.5"/>',
  inbox: '<path d="M4 13.5 6.5 5h11l2.5 8.5V19H4z"/><path d="M4 13.5h4.5l1.2 2.2h4.6l1.2-2.2H20"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M12 2.8v2.6M12 18.6v2.6M21.2 12h-2.6M5.4 12H2.8M18.5 5.5l-1.8 1.8M7.3 16.7l-1.8 1.8M18.5 18.5l-1.8-1.8M7.3 7.3 5.5 5.5"/>',
  capture: '<path d="M4 8V5.5A1.5 1.5 0 0 1 5.5 4H8M16 4h2.5A1.5 1.5 0 0 1 20 5.5V8M20 16v2.5a1.5 1.5 0 0 1-1.5 1.5H16M8 20H5.5A1.5 1.5 0 0 1 4 18.5V16"/><circle cx="12" cy="12" r="3.4"/>',
  analyze: '<path d="M4 19h16"/><path d="M6 16l4-5 3 3 5-7"/><circle cx="18" cy="7" r="1.4"/>',
  review: '<path d="M12 3.5 14.3 8.6 19.8 9.2 15.7 12.9 16.9 18.3 12 15.5 7.1 18.3 8.3 12.9 4.2 9.2 9.7 8.6z"/>',
  measure: '<path d="M3.5 16.5 16.5 3.5l4 4-13 13z"/><path d="M7 13l1.8 1.8M10 10l1.8 1.8M13 7l1.8 1.8"/>',
  compare: '<circle cx="9" cy="12" r="5.5"/><circle cx="15" cy="12" r="5.5"/>',
  qa: '<path d="M12 3 19.5 6v5.6c0 4.3-3.2 8-7.5 9.4-4.3-1.4-7.5-5.1-7.5-9.4V6z"/><path d="m8.6 12.2 2.4 2.4 4.6-4.8"/>',
  report: '<path d="M6.5 3h8l4 4v14h-12z"/><path d="M14.5 3v4h4M9 12h6M9 15.5h6M9 9h2.5"/>',
  spark: '<path d="M12 3.5c.6 4.2 2.3 6 6.5 6.5-4.2.6-5.9 2.3-6.5 6.5-.6-4.2-2.3-5.9-6.5-6.5 4.2-.5 5.9-2.3 6.5-6.5z"/><path d="M18.5 15.5c.2 1.4.8 2 2.2 2.2-1.4.2-2 .8-2.2 2.2-.2-1.4-.8-2-2.2-2.2 1.4-.2 2-.8 2.2-2.2z"/>',
  close: '<path d="M6 6l12 12M18 6 6 18"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  pin: '<path d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11z"/><circle cx="12" cy="10" r="2.3"/>',
  focus: '<path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5"/>',
  reset: '<path d="M4.5 12a7.5 7.5 0 1 0 2.2-5.3"/><path d="M4 4v4h4"/>',
  fit: '<ellipse cx="12" cy="6" rx="6" ry="2.4"/><path d="M6 6v12c0 1.3 2.7 2.4 6 2.4s6-1.1 6-2.4V6"/>',
  upload: '<path d="M12 16V4M7 9l5-5 5 5"/><path d="M4 16v3.5h16V16"/>',
  download: '<path d="M12 4v12M7 11l5 5 5-5"/><path d="M4 16v3.5h16V16"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.4-4.4"/>',
  send: '<path d="M4 12 20 4l-6 16-2.6-6.6z"/>',
  flask: '<path d="M9.5 3.5h5M10.5 3.5v5.2L5.2 18.2A1.6 1.6 0 0 0 6.6 20.5h10.8a1.6 1.6 0 0 0 1.4-2.3l-5.3-9.5V3.5"/><path d="M7.6 14h8.8"/>',
  check: '<path d="m5 12.5 4.3 4.3L19 7"/>',
  camera: '<path d="M4 8.5h3.5L9 6h6l1.5 2.5H20V19H4z"/><circle cx="12" cy="13.3" r="3.3"/>',
  shield: '<path d="M12 3 19.5 6v5.6c0 4.3-3.2 8-7.5 9.4-4.3-1.4-7.5-5.1-7.5-9.4V6z"/>',
};
export const icon = (name, extra = '') => `<svg ${/\bwidth=/.test(extra) ? '' : 'width="20" height="20" '}viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" ${extra}>${P[name] || ''}</svg>`;

/** 7-segment journey ring (status per step) used on asset chips. */
export function journeyRing(statuses) {
  const n = statuses.length, r = 11, c = 14, gap = 0.22;
  const col = { done: 'var(--verified)', attention: 'var(--accent)', running: 'var(--info)', todo: 'var(--line-2)' };
  const seg = statuses.map((s, i) => {
    const a0 = (i / n) * 2 * Math.PI - Math.PI / 2 + gap / 2, a1 = ((i + 1) / n) * 2 * Math.PI - Math.PI / 2 - gap / 2;
    const p = (a) => `${(c + r * Math.cos(a)).toFixed(2)} ${(c + r * Math.sin(a)).toFixed(2)}`;
    return `<path d="M${p(a0)} A${r} ${r} 0 0 1 ${p(a1)}" stroke="${col[s] || col.todo}" stroke-width="3.2" fill="none" stroke-linecap="round"/>`;
  }).join('');
  return `<svg class="ring" viewBox="0 0 28 28" aria-hidden="true">${seg}</svg>`;
}
