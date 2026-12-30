// Visual components of the Bauhaus/Braun look: line icons, the XP dial, geometric badge emblems and
// hardware keys. Presentation only; each returns an SVG string or builds a DOM node. Colours come from
// CSS classes (bauhaus-tokens.css, styles.css), so light and dark both work.

const svg = (body, { size = 20, label = null, cls = 'icon', view = 24 } = {}) =>
  `<svg class="${cls}" width="${size}" height="${size}" viewBox="0 0 ${view} ${view}" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="square" stroke-linejoin="miter"${label ? ` role="img" aria-label="${label}"` : ' aria-hidden="true"'}>${body}</svg>`;

/* ---------- icons: 1.5px geometric strokes ---------- */
const PATHS = {
  grammar: '<circle cx="5" cy="6" r="2.25"/><circle cx="19" cy="6" r="2.25"/><circle cx="12" cy="18" r="2.25"/><path d="M7.25 6h9.5M6.2 8 10.8 16M17.8 8 13.2 16"/>',
  vocab: '<path d="M12 3 20 7.5v9L12 21 4 16.5v-9z"/><path d="M4 7.5 12 12l8-4.5M12 12v9"/>',
  dialogue: '<path d="M3 4h11v8H8l-3 3v-3H3z"/><path d="M14 9h7v8h-2v3l-3-3h-5v-3"/>',
  notebook: '<rect x="5" y="3" width="14" height="18"/><path d="M9 3v18M12 8h4M12 12h4"/>',
  flame: '<path d="M12 3 18 13a6 6 0 0 1-12 0z"/><circle cx="12" cy="15" r="2"/>',
  clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7v5l3.5 2"/>',
  lock: '<rect x="5" y="11" width="14" height="9"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
  check: '<path d="M5 12.5 10 17 19 7"/>',
  close: '<path d="M6 6l12 12M18 6 6 18"/>',
  arrow: '<path d="M4 12h15M13 6l6 6-6 6"/>',
  back: '<path d="M15 5 8 12l7 7"/>',
  home: '<path d="M4 11 12 4l8 7v9H4z"/><path d="M10 20v-5h4v5"/>',
  note: '<path d="M5 4h10l4 4v12H5z"/><path d="M15 4v4h4M8 12h8M8 16h5"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9 7 7M17 17l2.1 2.1M4.9 19.1 7 17M17 7l2.1-2.1"/>',
  moon: '<path d="M19 14.5A8 8 0 0 1 9.5 5a8 8 0 1 0 9.5 9.5z"/>',
  bolt: '<path d="M13 3 5 14h6l-1 7 8-11h-6z"/>',
  play: '<path d="M8 5v14l11-7z" fill="currentColor"/>',
  gate: '<path d="M4 21V8l8-5 8 5v13"/><path d="M9 21v-7h6v7"/>',
};
export const icon = (name, opts = {}) => svg(PATHS[name] || '', opts);

/* ---------- XP dial (Braun AB1 clock face) ---------- */
// 60 radial ticks, longer every 5th and 15th; a blue arc for today's XP against the goal.
export function xpDial(xp, goal, { size = 132 } = {}) {
  const c = 66, share = Math.max(0, Math.min(1, goal ? xp / goal : 0));
  let ticks = '';
  for (let i = 0; i < 60; i++) {
    const a = (i / 60) * 2 * Math.PI - Math.PI / 2;
    const long = i % 15 === 0 ? 9 : i % 5 === 0 ? 6 : 3.5;
    const r1 = 60, r0 = r1 - long;
    const lit = i / 60 < share;
    ticks += `<line class="dial-tick${lit ? ' lit' : ''}${long > 4 ? ' major' : ''}" x1="${(c + r0 * Math.cos(a)).toFixed(2)}" y1="${(c + r0 * Math.sin(a)).toFixed(2)}" x2="${(c + r1 * Math.cos(a)).toFixed(2)}" y2="${(c + r1 * Math.sin(a)).toFixed(2)}"/>`;
  }
  const r = 44, len = 2 * Math.PI * r;
  return `<svg class="xp-dial" width="${size}" height="${size}" viewBox="0 0 132 132" role="img" aria-label="Daily goal: ${xp} of ${goal} XP">
    <circle class="dial-ring" cx="${c}" cy="${c}" r="64.5"/>
    ${ticks}
    <circle class="dial-track" cx="${c}" cy="${c}" r="${r}"/>
    <circle class="dial-arc" cx="${c}" cy="${c}" r="${r}" stroke-dasharray="${(share * len).toFixed(1)} ${len.toFixed(1)}" transform="rotate(-90 ${c} ${c})"/>
    <text class="dial-num" x="${c}" y="${c + 4}" text-anchor="middle">${xp}</text>
    <text class="dial-sub" x="${c}" y="${c + 20}" text-anchor="middle">of ${goal} XP</text>
  </svg>`;
}

/* ---------- badge emblems ---------- */
// Each badge is a small composition of circles, squares, triangles, rings and bars in the primaries.
// Locked emblems are drawn as a dashed monochrome wireframe (CSS: .emblem.locked).
const C = (cx, cy, r, f) => `<circle class="f-${f}" cx="${cx}" cy="${cy}" r="${r}"/>`;
const R = (x, y, w, hh, f) => `<rect class="f-${f}" x="${x}" y="${y}" width="${w}" height="${hh}"/>`;
const T = (pts, f) => `<path class="f-${f}" d="M${pts}z"/>`;
const RING = (cx, cy, r, f, w = 3) => `<circle class="s-${f}" cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke-width="${w}"/>`;
const EMBLEMS = {
  first: C(20, 22, 8, 'yellow') + R(19, 8, 2, 7, 'charcoal'),
  'answers-100': R(10, 10, 20, 20, 'blue') + C(20, 20, 5, 'paper'),
  'answers-1000': R(9, 9, 22, 22, 'blue') + R(15, 15, 10, 10, 'yellow'),
  'answers-5000': T('20 7 33 31 7 31', 'red') + R(16, 22, 8, 9, 'charcoal'),
  'streak-3': R(10, 22, 5, 9, 'red') + R(17.5, 16, 5, 15, 'red') + R(25, 10, 5, 21, 'red'),
  'streak-7': RING(20, 20, 11, 'red', 4) + C(20, 20, 3.5, 'charcoal'),
  'streak-30': RING(20, 20, 12, 'red', 4) + C(20, 20, 6, 'yellow'),
  'streak-100': RING(20, 20, 13, 'red', 3) + RING(20, 20, 8.5, 'yellow', 3) + C(20, 20, 4, 'blue'),
  'big-day': T('20 6 32 28 8 28', 'yellow') + R(8, 30, 24, 3, 'charcoal'),
  'node-1': C(20, 20, 11, 'blue') + R(20, 9, 11, 11, 'charcoal'),
  'node-10': C(12, 20, 5, 'blue') + C(28, 20, 5, 'blue') + R(12, 19, 16, 2, 'charcoal'),
  'node-50': C(13, 13, 4.5, 'blue') + C(27, 13, 4.5, 'red') + C(13, 27, 4.5, 'yellow') + C(27, 27, 4.5, 'charcoal'),
  'level-B2': T('20 8 31 29 9 29', 'charcoal') + C(20, 23, 4.5, 'blue'),
  'level-C1': T('20 8 31 29 9 29', 'charcoal') + C(20, 23, 4.5, 'yellow'),
  'level-C2': T('20 8 31 29 9 29', 'charcoal') + C(20, 23, 4.5, 'red') + R(8, 31, 24, 2.5, 'charcoal'),
  'dialogue-50': C(16, 18, 8, 'red') + C(25, 23, 8, 'blue'),
  'words-100': R(9, 14, 16, 16, 'yellow') + R(15, 9, 16, 16, 'charcoal'),
};
export function emblem(id, got, { size = 44, label = '' } = {}) {
  const body = EMBLEMS[id] || C(20, 20, 9, 'charcoal');
  return `<svg class="emblem${got ? '' : ' locked'}" width="${size}" height="${size}" viewBox="0 0 40 40"${label ? ` role="img" aria-label="${label}"` : ' aria-hidden="true"'}>
    <circle class="emblem-frame" cx="20" cy="20" r="19.25"/>${body}</svg>`;
}

/* ---------- hardware key ---------- */
// A tactile key; pass the h() DOM helper so this module stays free of app state.
export function hardwareKey(h, label, attrs = {}) {
  return h('button', { type: 'button', ...attrs, class: `bauhaus-key${attrs.class ? ` ${attrs.class}` : ''}` }, label);
}
