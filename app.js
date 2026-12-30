// Deutsch-Trainer: Grammatik (data/lessons.json) and Wortschatz (data/vocab.json), scheduled with FSRS (ts-fsrs), synced via a private GitHub Gist.
import { fsrs, generatorParameters, createEmptyCard, Rating } from './vendor/ts-fsrs.mjs';
import {
  TYPES, RULE_CARD_MIN, MAX_LOGS, canon, matches, stripPunct, findSpan, validateLesson, usableQuestions,
  buildUnits, sectionOf, defaultStore, normalizeStore, mergeStores, validateDeck, usableWords, buildWordUnits, checkWord, wordDiff, gradeAnswer, ORDER_RULE, fromManifest,
  validateDialogue, trimLogs, dailyActivity, streakInfo, totalXp, BADGES, XP, xpOfLog, STUDY, fmtDuration, localDay,
  validateRoadmap, roadmapNodes, nodeProgress, roadmapStatus, levelSummary, PASS_SHARE,
  makeNote, editNote, deleteNote, liveNotes, noteTags, notesMarkdown, NOTE_MAX,
  OWN_RULE, GAP_MAX_WORDS, selectable, noteTokens, gapsFromSelection, cardQuestion,
} from './lib.js';
import { initDialogues } from './dialogue.js';
import { icon, xpDial, emblem, hardwareKey } from './bauhaus.js';

const STORE_KEY = 'grammatik-trainer.v1';
const SYNC_KEY = 'grammatik-trainer.sync';
const PRIVATE_KEY = 'grammatik-trainer.private'; // { repo: 'owner/name', token } for lessons kept in a private repository
const GIST_FILE = 'grammatik-trainer-progress.json';
const LEARN_AHEAD_MIN = 20; // when nothing is due, show learning cards due within this window
const STATE_REVIEW = 2;
const RATINGS = [
  { value: Rating.Again, name: 'Again', cls: 'again', key: '1' },
  { value: Rating.Hard, name: 'Hard', cls: 'hard', key: '2' },
  { value: Rating.Good, name: 'Good', cls: 'good', key: '3' },
  { value: Rating.Easy, name: 'Easy', cls: 'easy', key: '4' },
];

let lessons = [];      // [{ id, title, count }]
let questions = [];    // all usable questions, in content order
let units = [];        // scheduling units (see lib.buildUnits)
let warnings = [];
let decks = [];        // [{ id, title, count }]
let words = [];        // all usable vocabulary items
let wordUnits = [];    // one FSRS card per word
let vocabWarnings = [];
let vocabExUnits = [];  // vocabulary exercises: one card each (each tests different words)
let dialogues = [];    // [{ id, title, private, roles, lines, variants?, situation? }]
let dialogueWarnings = [];
let dlg = null;        // dialogue trainer (dialogue.js)
const sectionOfKey = new Map(); // question/word key → 'grammar' | 'vocab'
let ruleLabels = {};
let roadmap = null;    // roadmap.json (the private one wins over the public one)
const roadNodes = { grammar: [], vocab: [] }; // each section's stops in order (lib.roadmapNodes)
const ROAD_SEC = { grammar: 'grammatik', vocab: 'wortschatz' };
const unitsByLesson = new Map(); // lesson id → its scheduling units (grammar and vocabulary exercises)
let roadCache = {};    // section id → roadmapStatus(), cleared on every save
let booted = false;
let store;
let scheduler;
let session = null;    // { sec, mode: 'review' | 'practice', done, correct, lastQ, queue?, rule?, title? }
let current = null;    // { q, unit, phase, result, suggested, doCheck }
let view = 'start';
let lastFocused = null;
const openPanels = new Set(); // which <details> panels stay open across re-renders

const app = document.getElementById('app');
const meta = document.getElementById('topbar-meta');
const clockEl = document.getElementById('clock');
const syncBadge = document.getElementById('sync-badge');

/* ---------- DOM helpers ---------- */
function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'html') el.innerHTML = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  add(el, children);
  return el;
}
const clean = (kids) => kids.flat(Infinity).filter((k) => k != null && k !== false)
  .map((k) => (k instanceof Node ? k : document.createTextNode(String(k))));
const put = (parent, ...kids) => parent.replaceChildren(...clean(kids));
const add = (parent, ...kids) => parent.append(...clean(kids));
const escapeHtml = (s) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const md = (s = '') => escapeHtml(s.replace(/\s*\[cite:[^\]]*\]/g, ''))
  .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
  .replace(/\*(.+?)\*/g, '<em>$1</em>')
  .replace(/-&gt;/g, '→');
const ruleName = (r) => ruleLabels[r] || r.replace(/_/g, ' ');
const today = () => new Date().toLocaleDateString('sv-SE');
const textWithBreaks = (str = '') => str.split(' | ').flatMap((part, i) => (i ? [h('br'), part] : [part]));

/* ---------- storage ---------- */
function loadStore() {
  try { return normalizeStore(JSON.parse(localStorage.getItem(STORE_KEY))); } catch { return defaultStore(); }
}
function save({ sync = true } = {}) {
  rebuildOwnCards();
  roadCache = {};
  checkAchievements();
  try { localStorage.setItem(STORE_KEY, JSON.stringify(store)); } catch (e) { console.warn('Could not save progress', e); }
  if (sync) scheduleSync();
}
function changeSettings(patch) {
  store.settings = { ...store.settings, ...patch };
  store.settingsUpdatedAt = Date.now();
  save();
  makeScheduler();
}
function makeScheduler() {
  scheduler = fsrs(generatorParameters({ enable_fuzz: true, request_retention: Number(store.settings.retention) }));
}

/* ---------- sections ---------- */
// Each section has its own cards, daily new limit and home page; settings and sync are shared.
const SECTIONS = {
  grammar: { id: 'grammar', title: 'Grammatik', sub: 'Grammar', hash: '#grammatik', units: () => units,
    dayKey: () => today(), limit: () => store.settings.newPerDay, item: 'exercise' },
  vocab: { id: 'vocab', title: 'Wortschatz', sub: 'Vocabulary', hash: '#wortschatz', units: () => [...vocabExUnits, ...wordUnits],
    dayKey: () => `w:${today()}`, limit: () => store.settings.newWordsPerDay, item: 'word' },
};
const secOfLog = (l) => (l.kind === 'dialogue' ? 'dialogue' : l.kind === 'vocab' || String(l.unit || '').startsWith('w:') ? 'vocab' : sectionOfKey.get(l.q) || 'grammar');

/* ---------- scheduling ---------- */
const enabled = (q) => !store.settings.disabledLessons.includes(q.lesson);
const activeQs = (u) => u.questions.filter(enabled);
const activeUnits = (sec) => sec.units().filter((u) => activeQs(u).length);
const cardOf = (u) => store.cards[u.key];
const dueTime = (u) => new Date(cardOf(u).due).getTime();
const newToday = (sec) => store.newByDay[sec.dayKey()] || 0;
const newLeft = (sec) => Math.max(0, Number(sec.limit()) - newToday(sec));
// With a roadmap, new grammar cards come only from open stops, in roadmap order. Lessons that are not on
// the roadmap (extras such as exam practice) get every third new card, so they are not starved.
const lessonOfUnit = (u) => u.questions[0].lesson;
function unseenUnits(sec) {
  const fresh = activeUnits(sec).filter((u) => !cardOf(u));
  const own = fresh.filter((u) => u.own); // cards you made yourself come first
  return [...own, ...unseenLessonUnits(sec, fresh.filter((u) => !u.own))];
}
function unseenLessonUnits(sec, all) {
  if (!roadNodes[sec.id]?.length) return all;
  const rank = new Map();
  for (const n of roadState(sec.id).nodes) for (const id of n.lessons) rank.set(id, n.status === 'open' || n.status === 'passed' ? n.index : null);
  const road = all.filter((u) => rank.get(lessonOfUnit(u)) != null).sort((a, b) => rank.get(lessonOfUnit(a)) - rank.get(lessonOfUnit(b)) || a.order - b.order);
  const extra = all.filter((u) => !rank.has(lessonOfUnit(u)));
  return newToday(sec) % 3 === 2 || !road.length ? [...extra, ...road] : [...road, ...extra];
}
function roadState(sid = 'grammar') {
  if (!roadCache[sid]) {
    roadCache[sid] = roadmapStatus(roadNodes[sid], (n) => nodeProgress(n.lessons.flatMap((id) => unitsByLesson.get(id) || []), store.cards),
      store.badges, store.settings.unlocked || []);
  }
  return roadCache[sid];
}
const dueUnits = (sec, now = Date.now()) => activeUnits(sec).filter((u) => cardOf(u) && dueTime(u) <= now).sort((a, b) => dueTime(a) - dueTime(b));

function pickUnit(sec, excludeKey) {
  const now = Date.now();
  const ok = (u) => u.key !== excludeKey;
  const due = dueUnits(sec, now).filter(ok);
  if (due.length) return due[0];
  if (newLeft(sec) > 0) { const u = unseenUnits(sec).filter(ok); if (u.length) return u[0]; }
  const ahead = now + LEARN_AHEAD_MIN * 60000;
  return activeUnits(sec).filter((u) => ok(u) && cardOf(u) && cardOf(u).state !== STATE_REVIEW && dueTime(u) <= ahead)
    .sort((a, b) => dueTime(a) - dueTime(b))[0] || null;
}
function sectionStats(sec) {
  const now = Date.now();
  const due = dueUnits(sec, now).length;
  const fresh = Math.min(newLeft(sec), unseenUnits(sec).length);
  const all = activeUnits(sec);
  return {
    due, fresh, total: all.length, started: all.filter(cardOf).length,
    reviewsToday: store.logs.filter((l) => !l.practice && secOfLog(l) === sec.id && new Date(l.t).toLocaleDateString('sv-SE') === today()).length,
    upcoming: all.filter(cardOf).map(dueTime).filter((t) => t > now).sort((a, b) => a - b)[0],
    canStart: !!pickUnit(sec, null),
  };
}
// For a rule card: the question seen least recently (random among ties), avoiding an immediate repeat.
function pickQuestion(unit, avoidKey) {
  let qs = activeQs(unit);
  if (qs.length > 1) qs = qs.filter((q) => q.key !== avoidKey);
  const shown = (q) => store.lastShown[q.key] || 0;
  const min = Math.min(...qs.map(shown));
  const pool = qs.filter((q) => shown(q) === min);
  return pool[Math.floor(Math.random() * pool.length)];
}
// A question's card: its own, or its rule's.
const unitOfQuestion = (q) => [...units, ...vocabExUnits, ...wordUnits].find((u) => u.questions.includes(q));

function formatInterval(ms) {
  const m = ms / 60000;
  if (m < 60) return `${Math.max(1, Math.round(m))} min`;
  const hrs = m / 60;
  if (hrs < 24) return `${Math.round(hrs)} h`;
  const d = hrs / 24;
  if (d < 30) return `${Math.round(d)} d`;
  if (d < 365) return `${(d / 30).toFixed(1).replace(/\.0$/, '')} mo`;
  return `${(d / 365).toFixed(1).replace(/\.0$/, '')} y`;
}

/* ---------- navigation ---------- */
// #grammatik, #wortschatz, or empty for the start page. A session adds a history entry, so the
// phone's back button leaves it and returns to that section's page.
function route() {
  syncNow();
  const h0 = location.hash.split('/')[0];
  const sec = Object.values(SECTIONS).find((x) => x.hash === h0);
  const isDlg = h0 === '#dialoge';
  if (location.hash.includes('/')) history.replaceState(null, '', sec ? sec.hash : isDlg || h0 === '#notizen' ? h0 : location.pathname);
  current = null;
  markNav();
  if (isDlg) return dlg.renderHome();
  if (h0 === '#notizen') return renderNotebook();
  sec ? renderSectionHome(sec) : renderStart();
}
function go(hash) {
  if ((location.hash || '') === hash) route();
  else if (hash) location.hash = hash;
  else history.pushState(null, '', location.pathname), route();
}
function leaveSession() {
  if (history.state?.session) history.back(); // hashchange → route()
  else go(session?.sec.hash || '');
}
window.addEventListener('hashchange', route);

/* ---------- start page ---------- */
// Numbered section header: "05 • ROADMAP" with an optional control on the right.
const secHead = (num, title, ...right) => h('div', { class: 'sec-head' },
  h('h2', {}, h('span', { class: 'sec-num' }, num), ' • ', title), right.length ? h('span', { class: 'sec-right' }, right) : null);
const svgEl = (html, cls = 'svg-wrap') => h('span', { class: cls, html });
function greeting() {
  const hr = new Date().getHours();
  return hr < 11 ? 'Guten Morgen!' : hr < 18 ? 'Guten Tag!' : 'Guten Abend!';
}
function renderStart() {
  view = 'start'; session = null; current = null;
  meta.textContent = '';
  put(app,
    h('div', { class: 'greet' },
      h('h1', {}, greeting()),
      h('p', {}, new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' }))),
    telemetry(),
    continueBar(),
    h('div', { class: 'tiles' }, Object.values(SECTIONS).map(sectionTile), dialogueTile(), notebookTile()),
    roadmapPreview(),
    renderBadges(),
    renderStudyTime(),
    h('section', { class: 'dash-block' }, secHead('08', 'Settings'), renderSettings()));
}
// Daily goal dial | streak readout.
function telemetry() {
  const act = dailyActivity(store);
  const s = streakInfo(act, goal(), today());
  const left = Math.max(0, goal() - s.todayXp);
  return h('section', { class: 'card telemetry' },
    h('div', { class: 'tm-dial' }, svgEl(xpDial(s.todayXp, goal())),
      h('span', { class: 'tm-caption' }, s.todayMet ? 'Today’s goal reached' : `${fmtNum(left)} XP to today’s goal`)),
    h('div', { class: `tm-streak${s.todayMet ? ' lit' : ''}`, title: `Best streak: ${s.best} day(s). A day counts when you reach your daily goal.` },
      svgEl(icon('flame', { size: 30 }), 'tm-flame'),
      h('b', { class: 'tm-big' }, `${s.current}-day streak`),
      h('span', {}, s.todayMet ? 'today done' : 'reach your goal to keep it'),
      h('dl', { class: 'tm-stats' },
        h('div', {}, h('dt', {}, 'Best'), h('dd', {}, `${s.best} days`)),
        h('div', {}, h('dt', {}, 'XP total'), h('dd', {}, fmtNum(totalXp(act, store.badges)))))));
}
// One big entry point: the first section with cards waiting.
function continueBar() {
  const sec = Object.values(SECTIONS).find((x) => sectionStats(x).canStart);
  const dlgDue = dlg.stats().due;
  if (!sec && !dlgDue) {
    const next = Object.values(SECTIONS).map((x) => sectionStats(x).upcoming).filter(Boolean).sort((x, y) => x - y)[0];
    return h('div', { class: 'continue idle' },
      h('span', { class: 'c-text' }, h('b', {}, 'All done for now'), h('span', {}, next ? `Next review in ${formatInterval(next - Date.now())}` : 'Add lessons to start')),
      h('span', { class: 'led off', 'aria-hidden': 'true' }));
  }
  const st = sec ? sectionStats(sec) : null;
  const n = st ? st.due + st.fresh : dlgDue;
  return h('button', { class: 'continue', type: 'button', onclick: () => (sec ? startReview(sec) : go('#dialoge')) },
    h('span', { class: 'c-text' },
      h('b', {}, `Continue • ${n} ${n === 1 ? 'card' : 'cards'}`),
      h('span', {}, sec ? `${sec.title} · ${st.due} due · ${st.fresh} new` : `Dialoge · ${dlgDue} due`)),
    h('span', { class: 'led', 'aria-hidden': 'true' }));
}
// Indexed module card: coloured index tab, line icon, title, counts.
function moduleTile({ idx, tone, iconName, href, title, sub, count, has, extra = [], share = null }) {
  return h('a', { class: `tile tone-${tone}`, href },
    h('span', { class: 'tile-top' }, h('span', { class: 'idx' }, idx), svgEl(icon(iconName, { size: 22 }), 'tile-icon')),
    h('span', { class: 'tile-title' }, title),
    h('span', { class: 'muted small' }, sub),
    h('span', { class: `tile-count${has ? ' has' : ''}` }, count),
    extra,
    share != null ? h('span', { class: 'tile-bar' }, h('i', { style: `width:${Math.round(Math.min(1, share) * 100)}%` })) : null);
}
function sectionTile(sec) {
  const st = sectionStats(sec);
  const todo = st.due + st.fresh;
  const grammar = sec.id === 'grammar';
  return moduleTile({ idx: grammar ? '01' : '02', tone: grammar ? 'blue' : 'yellow', iconName: grammar ? 'grammar' : 'vocab', href: sec.hash,
    title: sec.title, sub: sec.sub, has: todo,
    count: !st.total ? `No ${sec.item}s yet` : todo ? `${st.due} due · ${st.fresh} new` : 'All done for now',
    extra: [h('span', { class: 'muted small' }, st.total ? `${st.started}/${st.total} cards started` : ''),
      roadNodes[sec.id]?.length && roadState(sec.id).current ? h('span', { class: 'muted small tile-stop' }, `▸ ${roadState(sec.id).current.title}`) : null],
    share: st.total ? st.started / st.total : null });
}

function dialogueTile() {
  const st = dlg.stats();
  return moduleTile({ idx: '03', tone: 'red', iconName: 'dialogue', href: '#dialoge', title: 'Dialoge', sub: 'Speaking: learn a role', has: st.due,
    count: !st.count ? 'No dialogues yet' : st.due ? `${st.due} due` : 'All done for now',
    extra: [h('span', { class: 'muted small' }, st.count ? `${st.count} dialogue(s)` : '')] });
}
// 05 • Roadmap: the grammar path as a small orthogonal schematic.
function roadmapPreview() {
  if (!roadNodes.grammar.length) return null;
  const st = roadState('grammar');
  const cur = st.current;
  const lv = levelNow();
  const inLevel = cur ? st.nodes.filter((n) => n.level === cur.level) : [];
  const pos = cur ? inLevel.indexOf(cur) + 1 : 0;
  const pad = (n) => String(n).padStart(2, '0');
  const schematic = `<svg class="schematic" viewBox="0 0 300 64" aria-hidden="true">
    <path class="sch-done" d="M18 44H118V20H174"/>
    <path class="sch-next" d="M182 20H232V44H282"/>
    <circle class="sch-passed" cx="18" cy="44" r="8"/><path class="sch-check" d="M14 44.5l3 3 5-6"/>
    <circle class="sch-cur-ring" cx="178" cy="20" r="11"/><circle class="sch-cur-dot" cx="178" cy="20" r="5"/>
    <circle class="sch-locked" cx="282" cy="44" r="7"/></svg>`;
  return h('a', { class: 'card preview', href: '#grammatik' },
    secHead('05', 'Roadmap', h('span', { class: 'pill' }, 'Open map →')),
    h('div', { class: 'bauhaus-dot-grid preview-grid', html: schematic }),
    cur ? h('div', { class: 'preview-meta' },
      h('span', { class: 'mono' }, `Level ${cur.level} • Stop ${pad(pos)} of ${pad(inLevel.length)}`),
      h('span', {}, h('b', {}, cur.title), ` • ${cur.learned} of ${cur.total} cards`))
      : h('div', { class: 'preview-meta' }, h('span', { class: 'mono' }, lv ? `Level ${lv.id} • ${lv.passed}/${lv.stops + lv.soon} stops` : ''), h('span', {}, 'Every stop with content is passed.')));
}

/* ---------- study clock ---------- */
// Counts active time in a session (grammar, vocabulary or dialogue): page visible and some input in
// the last two minutes. Each answer takes the time since the previous answer (log.ms), so the daily
// total lives in the synced logs. Time on a card you leave without answering is not counted.
const clock = { pending: 0, last: Date.now(), input: Date.now() };
const studying = () => view === 'session' || view === 'dialogue-session';
for (const ev of ['keydown', 'pointerdown', 'input', 'wheel', 'touchstart']) addEventListener(ev, () => { clock.input = Date.now(); }, { passive: true, capture: true });
function clockTick() {
  const now = Date.now();
  const dt = Math.min(now - clock.last, STUDY.TICK_CAP_MS);
  clock.last = now;
  const active = studying() && document.visibilityState === 'visible' && now - clock.input < STUDY.IDLE_MS;
  if (active) clock.pending += dt;
  else if (!studying()) clock.pending = 0; // left a session: time on an unanswered card is dropped
  if (!store) return;
  const total = (dailyActivity(store)[today()]?.ms || 0) + clock.pending;
  const s = Math.floor(total / 1000);
  clockEl.innerHTML = `${icon('clock', { size: 14 })}<span>${Math.floor(s / 3600) ? `${Math.floor(s / 3600)}:` : ''}${String(Math.floor(s / 60) % 60).padStart(Math.floor(s / 3600) ? 2 : 1, '0')}:${String(s % 60).padStart(2, '0')}</span>`;
  clockEl.classList.toggle('running', active);
  clockEl.title = active ? 'Study time today – running' : studying() ? 'Study time today – paused (no input for 2 min or page hidden)' : 'Study time today';
}
// The time to store on an answer; resets the counter.
function takeStudyTime() {
  const ms = Math.min(Math.round(clock.pending), STUDY.ANSWER_CAP_MS);
  clock.pending = 0;
  return ms;
}
addEventListener('visibilitychange', () => { clock.last = Date.now(); });

/* ---------- gamification ---------- */
const goal = () => Number(store.settings.dailyGoal) || 50;
const fmtNum = (n) => n.toLocaleString('en-US');
const bar = (share, cls = '') => h('div', { class: `bar ${cls}` }, h('i', { style: `width:${Math.round(Math.min(1, Math.max(0, share)) * 100)}%` }));
// The level you are working on: the level of the current roadmap stop (or the last one when all are passed).
function levelNow() {
  if (!roadNodes.grammar.length) return null;
  const st = roadState();
  const levels = levelSummary(st).filter((l) => l.stops);
  if (!levels.length) return null;
  return levels.find((l) => l.id === st.current?.level) || levels.find((l) => !l.done) || levels[levels.length - 1];
}
// Study time per day for the last 14 days (bars), with today highlighted.
function renderStudyTime() {
  const act = dailyActivity(store);
  const t = today();
  const days = Array.from({ length: 14 }, (_, i) => {
    const d = new Date(`${t}T12:00:00`); d.setDate(d.getDate() - 13 + i);
    const key = localDay(d.toISOString());
    return { key, ms: (act[key]?.ms || 0) + (key === t ? clock.pending : 0), date: d };
  });
  const week = days.slice(7).reduce((x, d) => x + d.ms, 0);
  const active = days.filter((d) => d.ms > 0);
  const avg = active.length ? days.reduce((x, d) => x + d.ms, 0) / active.length : 0;
  const top = Math.max(30 * 60000, ...days.map((d) => d.ms));
  const wd = (d) => d.toLocaleDateString(undefined, { weekday: 'short' });
  const label = (d) => `${d.date.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'short' })}: ${fmtDuration(d.ms)}`;
  return h('section', { class: 'dash-block study' }, secHead('07', 'Study time'), h('div', { class: 'card' },
    h('p', { class: 'study-sum' },
      h('span', {}, h('b', {}, fmtDuration(days[13].ms)), ' today'),
      h('span', {}, h('b', {}, fmtDuration(week)), ' last 7 days'),
      h('span', {}, h('b', {}, fmtDuration(avg)), ' a day on days you studied')),
    h('div', { class: 'study-chart', role: 'list', 'aria-label': 'Study time, last 14 days' },
      days.map((d, i) => h('div', { class: `sbar${i === 13 ? ' today' : ''}`, role: 'listitem', tabindex: '0', title: label(d), 'aria-label': label(d) },
        h('span', { class: 'sval' }, i === 13 && d.ms ? fmtDuration(d.ms) : ''),
        h('i', { style: `height:${d.ms ? Math.max(3, Math.round((d.ms / top) * 100)) : 0}%` }),
        h('span', { class: 'sday' }, i === 13 ? 'today' : wd(d.date))))),
    h('p', { class: 'muted small' }, 'Counted while a card is on screen and you are active. It pauses after 2 minutes without input or when the app is in the background. The clock at the top shows today’s total.')));
}
function renderBadges() {
  const got = BADGES.filter((b) => store.badges[b.id]).sort((x, y) => store.badges[y.id].localeCompare(store.badges[x.id]));
  const locked = BADGES.filter((b) => !store.badges[b.id]);
  const strip = [...got, ...locked].slice(0, 5);
  const rest = BADGES.length - strip.length;
  return h('section', { class: 'dash-block badges-block' },
    secHead('06', 'Badges', h('span', { class: 'mono' }, `${got.length} of ${BADGES.length}`)),
    h('div', { class: 'badge-strip' },
      strip.map((b) => svgEl(emblem(b.id, !!store.badges[b.id], { label: `${b.title}${store.badges[b.id] ? '' : ' (locked)'}` }), 'strip-item')),
      rest > 0 ? h('span', { class: 'strip-more mono' }, `+${rest}`) : null),
    h('details', { class: 'badge-all', open: openPanels.has('badges'), ontoggle: (e) => { e.target.open ? openPanels.add('badges') : openPanels.delete('badges'); } },
      h('summary', {}, 'All badges'),
      h('div', { class: 'badges' }, BADGES.map((b) => {
        const t = store.badges[b.id];
        return h('div', { class: `badge${t ? ' got' : ''}`, title: b.desc },
          svgEl(emblem(b.id, !!t), 'b-icon'),
          h('div', { class: 'b-text' }, h('b', {}, b.title),
            h('span', { class: 'muted small' }, t ? `${b.desc} · ${new Date(t).toLocaleDateString()}` : b.desc)));
      }))));
}
// Grants badges, passed stops and finished levels; shows a toast for each new one. Runs on every save.
let checking = false;
let goalMetBefore = null;
function checkAchievements() {
  if (checking || !booted) return;
  checking = true;
  try {
    const now = new Date().toISOString();
    const got = [];
    const grant = (id, icon, title, sub) => { if (store.badges[id]) return; store.badges[id] = now; got.push({ icon, title, sub }); };
    for (const sid of Object.keys(roadNodes)) {
      if (!roadNodes[sid].length) continue;
      roadCache = {};
      for (const n of roadState(sid).nodes) {
        if (n.status === 'passed' && !store.badges[`node:${n.id}`]) {
          grant(`node:${n.id}`, '🚩', `Stop passed: ${n.title}`, `+${XP.node} XP`);
          roadCache = {}; // the next stop may open now
          const next = roadState(sid).nodes.slice(n.index + 1).find((x) => x.status !== 'soon');
          if (next?.status === 'open' && !next.started) got.push({ icon: '🔓', title: `Unlocked: ${next.title}`, sub: `${next.levelTitle} · ${next.group}` });
        }
      }
      for (const lv of levelSummary(roadState(sid))) if (lv.done) grant(`level:${lv.id}`, '🏆', `${SECTIONS[sid].title} ${lv.title} complete!`, `+${XP.level} XP`);
    }
    const act = dailyActivity(store);
    const days = Object.values(act);
    const ids = Object.keys(store.badges);
    const c = {
      act, streak: streakInfo(act, goal(), today()),
      answers: days.reduce((x, v) => x + v.n, 0), dialogueAnswers: days.reduce((x, v) => x + (v.dlg || 0), 0),
      nodesPassed: ids.filter((k) => k.startsWith('node:')).length,
      levelsDone: ids.filter((k) => k.startsWith('level:')).map((k) => k.slice(6)),
      wordsStarted: wordUnits.filter(cardOf).length,
    };
    for (const b of BADGES) if (b.test(c)) grant(b.id, b.icon, b.title, b.desc);
    if (goalMetBefore === false && c.streak.todayMet) got.push({ icon: '🎯', title: 'Daily goal reached!', sub: `🔥 ${c.streak.current}-day streak` });
    goalMetBefore = c.streak.todayMet;
    if (got.length) { roadCache = {}; session?.earned?.push(...got); showToasts(got); }
  } finally { checking = false; }
}
function showToasts(list) {
  let box = document.getElementById('toasts');
  if (!box) { box = h('div', { id: 'toasts', 'aria-live': 'polite' }); document.body.append(box); }
  const shown = list.length > 4 ? [...list.slice(0, 3), { icon: '✨', title: `…and ${list.length - 3} more`, sub: 'See Badges and the roadmap' }] : list;
  shown.forEach((t, i) => setTimeout(() => {
    const el = h('div', { class: 'toast' }, h('span', { class: 't-icon' }, t.icon), h('div', {}, h('b', {}, t.title), t.sub ? h('span', {}, t.sub) : null));
    box.append(el);
    setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 400); }, 4500);
  }, i * 350));
}

/* ---------- roadmap ---------- */
const STATUS_LABEL = { passed: 'passed', open: 'open', locked: 'locked', soon: 'coming soon' };
const starText = (n) => '★'.repeat(n) + '☆'.repeat(3 - n);
function startNodePractice(sec, n) {
  const qs = questions.filter((q) => n.lessons.includes(q.lesson) && q.section === sec.id);
  beginSession({ sec, mode: 'practice', title: n.title, queue: shuffled(qs), total: qs.length });
}
function renderRoadmap(sec) {
  if (!roadNodes[sec.id]?.length) return null;
  const st = roadState(sec.id);
  const levels = levelSummary(st);
  const cur = st.current;
  const need = (n) => Math.ceil(PASS_SHARE * n.total);
  const nodeRow = (n) => h('li', { class: `node ${n.status}${n === cur ? ' current' : ''}` },
    h('span', { class: 'n-mark', role: 'img', 'aria-label': n === cur ? 'current stop' : STATUS_LABEL[n.status],
      html: n.status === 'passed' ? icon('check', { size: 12 }) : n.status === 'locked' ? icon('lock', { size: 11 }) : '' }),
    h('span', { class: 'n-title' }, n.title,
      n === cur ? h('span', { class: 'n-here' }, 'You are here') : null,
      n.status === 'soon' ? h('span', { class: 'muted small' }, ' · coming soon') : null),
    h('span', { class: 'n-meta small' },
      n.status === 'passed' ? h('span', { class: 'stars', title: '★ passed · ★★ all learned and stable for a week · ★★★ stable for a month' }, starText(n.stars))
        : n.total ? h('span', { class: 'mono' }, `${n.learned}/${n.total}`) : ''),
    n.status === 'open' || n.status === 'passed' ? h('button', { class: 'btn tiny', onclick: () => startNodePractice(sec, n) }, 'Practise')
      : n.status === 'locked' ? h('button', { class: 'btn tiny ghost', onclick: () => {
        if (!confirm(`Unlock “${n.title}” now? New cards will then also come from this stop.`)) return;
        changeSettings({ unlocked: [...(store.settings.unlocked || []), n.id] }); rerender();
      } }, 'Unlock') : h('span'));
  return h('section', { class: 'card roadmap' },
    h('div', { class: 'road-head' }, h('h2', {}, 'Roadmap'), h('span', { class: 'mono muted' }, sec.title)),
    h('div', { class: 'seg', role: 'list', 'aria-label': 'Levels' }, levels.map((lv) => h('div', {
      class: `seg-item${lv.done ? ' done' : ''}${lv.id === cur?.level ? ' now' : ''}`, role: 'listitem', 'aria-current': lv.id === cur?.level ? 'step' : null },
      h('b', {}, lv.title), h('span', { class: 'mono' }, `${lv.passed}/${lv.stops + lv.soon}`)))),
    h('p', { class: 'muted small' }, `New cards come from your current stop. A stop is passed when you’ve learned ${Math.round(PASS_SHARE * 100)}% of its cards; then the next one opens. You can still practise any open stop, or unlock a stop early.`),
    cur ? h('div', { class: 'now-box' },
      h('span', { class: 'bullseye', 'aria-hidden': 'true' }),
      h('div', {}, h('span', { class: 'mono small muted' }, `Current stop · ${cur.levelTitle} · ${cur.group}`), h('b', {}, cur.title),
        bar(cur.total ? cur.learned / need(cur) : 0),
        h('span', { class: 'small muted' }, h('span', { class: 'mono' }, `${cur.learned} of ${need(cur)}`), ` cards learned to pass · ${cur.total - cur.started} not started yet`)),
      h('button', { class: 'btn primary', onclick: () => startReview(sec) }, 'Continue'))
      : h('p', { class: 'muted' }, st.nodes.some((n) => n.status === 'locked') ? '' : 'Every stop with content is passed.'),
    levels.map((lv, li) => {
      const id = `lv-${sec.id}-${lv.id}`;
      const open = openPanels.has(id) || (!openPanels.has(`${id}-closed`) && lv.id === cur?.level);
      const groups = [...new Set(st.nodes.filter((n) => n.level === lv.id).map((n) => n.group))];
      const next = levels[li + 1];
      return h('details', { class: 'lv-list', open, ontoggle: (e) => {
        openPanels.delete(id); openPanels.delete(`${id}-closed`);
        openPanels.add(e.target.open ? id : `${id}-closed`);
      } },
        h('summary', {}, h('b', {}, lv.title), h('span', { class: 'muted small' }, ` · ${lv.passed}/${lv.stops + lv.soon} stops passed${lv.soon ? ` · ${lv.soon} not added yet` : ''}`)),
        h('div', { class: 'track bauhaus-dot-grid' },
          groups.map((g) => h('div', { class: 'grp' }, h('h3', {}, h('span', {}, g || lv.title)),
            h('ol', { class: 'path' }, st.nodes.filter((n) => n.level === lv.id && n.group === g).map(nodeRow)))),
          h('div', { class: `gate${lv.done ? ' done' : ''}` },
            svgEl(icon('gate', { size: 22 }), 'gate-icon'),
            h('div', {}, h('b', {}, `${lv.title} gate`), ' ', h('span', { class: 'mono xp-tag' }, `+${XP.level} XP`),
              h('p', { class: 'small muted' }, lv.done ? `Complete. ${next ? `${next.title} is next.` : ''}`
                : `Pass all ${lv.stops + lv.soon} ${lv.title} stops to complete the level${next ? ` and move on to ${next.title}` : ''}.`)))));
    }));
}

/* ---------- section pages ---------- */
function renderSectionHome(sec) {
  view = sec.id; session = null; current = null;
  meta.textContent = '';
  const st = sectionStats(sec);
  const intro = sec.id === 'grammar'
    ? `${secQs(sec).length} exercises · ${st.total} FSRS cards · target retention ${Math.round(store.settings.retention * 100)}%`
    : [secQs(sec).length ? `${secQs(sec).length} exercises` : '', words.length ? `${words.filter(enabled).length} words` : '', `target retention ${Math.round(store.settings.retention * 100)}%`].filter(Boolean).join(' · ');
  const warn = sec.id === 'grammar' ? warnings : vocabWarnings;
  put(app,
    h('p', { class: 'crumb' }, h('a', { href: '#' , onclick: (e) => { e.preventDefault(); go(''); } }, '← Start')),
    h('section', { class: 'card' },
      h('h1', {}, sec.title),
      h('p', { class: 'muted' }, intro),
      h('div', { class: 'stats' },
        stat(st.due, 'due now'), stat(st.fresh, 'new today'), stat(`${st.started}/${st.total}`, 'cards started'), stat(st.reviewsToday, 'reviews today')),
      h('div', { class: 'row' },
        h('button', { class: 'btn primary big', onclick: () => startReview(sec), disabled: !st.canStart }, st.canStart ? `Start review (${st.due + st.fresh})` : st.total ? 'All done for now' : `No ${sec.item}s yet`),
        !st.total ? h('span', { class: 'muted small' }, 'Connect your private lessons under Settings on the start page, or add lessons to this repository.') : null,
        !st.canStart && st.upcoming ? h('span', { class: 'muted' }, `Next review in ${formatInterval(st.upcoming - Date.now())}`) : null,
        !st.canStart && unseenUnits(sec).length ? h('span', { class: 'muted small' }, `Daily new limit reached – raise it in Settings on the start page to learn more today, or use Practise below.`) : null)),
    renderRoadmap(sec),
    renderLessons(sec), secQs(sec).length ? renderRuleTable(sec) : null, sec.id === 'vocab' ? renderDecks() : null,
    warn.length ? h('section', { class: 'card' },
      h('details', {}, h('summary', {}, `Content check: ${warn.length} issue(s)`),
        h('ul', { class: 'warnings' }, warn.map((w) => h('li', {}, w))))) : null);
}
function rerender() {
  if (view === 'dialogue-session') return; // never interrupt a dialogue (sync can finish in the middle of one)
  if (view === 'dialogues') return dlg.renderHome();
  if (view === 'notebook') return document.activeElement?.closest?.('.notebook') ? null : renderNotebook(); // don't disturb typing
  view in SECTIONS ? renderSectionHome(SECTIONS[view]) : renderStart();
}
const secQs = (sec) => questions.filter((q) => q.section === sec.id && enabled(q));
const stat = (v, label) => h('div', { class: 'stat' }, h('b', {}, v), h('span', {}, label));

function renderLessons(sec) {
  const mine = lessons.filter((l) => l.section === sec.id);
  if (!mine.length || mine.length + (sec.id === 'vocab' ? decks.length : 0) < 2) return null;
  return h('section', { class: 'card' },
    h('h2', {}, 'Lessons'),
    h('p', { class: 'muted small' }, 'Switched-off lessons are left out of reviews and new cards. Their progress is kept.'),
    mine.map((l) => h('label', { class: 'lesson' },
      h('input', { type: 'checkbox', checked: !store.settings.disabledLessons.includes(l.id), onchange: (e) => {
        const off = new Set(store.settings.disabledLessons);
        e.target.checked ? off.delete(l.id) : off.add(l.id);
        changeSettings({ disabledLessons: [...off] });
        rerender();
      } }),
      h('span', {}, l.private ? '🔒 ' : '', l.title), h('span', { class: 'muted small' }, `${l.count} exercises`))));
}

// Grammar: one row per rule (scored per gap). Vocabulary: one row per topic – the exercise's
// "topic" field, else its first target_rule – so each exercise is listed once.
const topicOf = (q) => q.topic || q.target_rules[0] || 'other';
function renderRuleTable(sec) {
  const now = new Date();
  const rules = new Map();
  const byTopic = sec.id === 'vocab';
  for (const q of secQs(sec)) for (const r of byTopic ? [topicOf(q)] : q.target_rules) {
    if (!rules.has(r)) rules.set(r, { r, qs: [], attempts: [] });
    rules.get(r).qs.push(q);
  }
  if (byTopic) {
    const topicOfKey = new Map(secQs(sec).map((q) => [q.key, topicOf(q)]));
    for (const log of store.logs) rules.get(topicOfKey.get(log.q))?.attempts.push(log.correct);
  } else {
    for (const log of store.logs) for (const [r, ok] of Object.entries(log.rules || {})) rules.get(r)?.attempts.push(ok);
  }
  const label = (r) => (byTopic && !ruleLabels[r] && !r.includes('_') ? r : ruleName(r));
  const rows = [...rules.values()].map((x) => {
    const us = [...new Set(x.qs.map(unitOfQuestion))].filter(cardOf);
    const recall = us.length ? us.reduce((t, u) => t + scheduler.get_retrievability(cardOf(u), now, false), 0) / us.length : null;
    const recent = x.attempts.slice(-10);
    return {
      ...x, recall, ruleCard: !byTopic && units.some((u) => u.key === `r:${x.r}`),
      seen: x.qs.filter((q) => store.lastShown[q.key]).length,
      acc: recent.length ? recent.filter(Boolean).length / recent.length : null, recentN: recent.length,
    };
  }).sort((a, b) => (a.recall ?? 2) - (b.recall ?? 2) || b.qs.length - a.qs.length);

  return h('section', { class: 'card' },
    h('h2', {}, sec.id === 'grammar' ? 'Grammar rules' : 'Topics'),
    h('p', { class: 'muted small' }, sec.id === 'vocab' ? 'Weakest first. Every vocabulary exercise has its own card, because each one tests different words. Recall = FSRS’s estimate you’d get it right now (average over the topic). Accuracy = your last 10 attempts. “Practise” runs through a topic without changing the schedule.' : `Weakest first. Recall = FSRS’s estimate you’d get it right now. Accuracy = your last 10 attempts. Rules marked ● have ${RULE_CARD_MIN}+ exercises and share one card: each review shows a different sentence. “Practise” runs through all of a rule’s exercises without changing the schedule.`),
    h('div', { style: 'overflow-x:auto' },
      h('table', { class: 'rules rule-table', lang: 'de' },
        h('thead', {}, h('tr', {}, h('th', {}, sec.id === 'grammar' ? 'Rule' : 'Topic'), h('th', {}, 'Recall'), h('th', { class: 'num' }, 'Accuracy'), h('th', { class: 'num' }, 'Seen'), h('th', {}))),
        h('tbody', {}, rows.map((x) => h('tr', {},
          h('td', {}, x.ruleCard ? h('span', { class: 'dot', title: 'One shared card for this rule' }, '● ') : null, label(x.r)),
          h('td', {}, x.recall == null ? h('span', { class: 'muted' }, '–')
            : h('div', { class: `meter ${x.recall < 0.6 ? 'low' : x.recall < 0.85 ? 'mid' : ''}`, title: `${Math.round(x.recall * 100)}%` },
              h('i', { style: `width:${Math.round(x.recall * 100)}%` }))),
          h('td', { class: 'num', title: x.acc == null ? null : `last ${x.recentN} attempt(s)` }, x.acc == null ? '–' : `${Math.round(x.acc * 100)}%`),
          h('td', { class: 'num' }, `${x.seen}/${x.qs.length}`),
          h('td', { class: 'num' }, h('button', { class: 'btn tiny', onclick: () => startPractice(x.r, sec, label(x.r)) }, 'Practise'))))))));
}

function renderDecks() {
  if (!decks.length) {
    if (secQs(SECTIONS.vocab).length) return null;
    return h('section', { class: 'card' },
      h('h2', {}, 'No vocabulary yet'),
      h('p', { class: 'muted' }, 'Send Claude a word list (JSON or just a list) and it will be added as a deck here.'));
  }
  const now = new Date();
  return h('section', { class: 'card' },
    h('h2', {}, 'Decks'),
    h('p', { class: 'muted small' }, 'You see the English and type the German – with the article for nouns. Recall = FSRS’s estimate you’d know a word right now (average of started words). Switched-off decks keep their progress. “Practise” goes through a whole deck without changing the schedule.'),
    h('div', { style: 'overflow-x:auto' },
      h('table', { class: 'rules' },
        h('thead', {}, h('tr', {}, h('th', {}), h('th', {}, 'Deck'), h('th', {}, 'Recall'), h('th', { class: 'num' }, 'Started'), h('th', {}))),
        h('tbody', {}, decks.map((d) => {
          const lessonId = `vocab:${d.id}`;
          const us = wordUnits.filter((u) => u.questions[0].deck === d.id);
          const started = us.filter(cardOf);
          const recall = started.length ? started.reduce((t, u) => t + scheduler.get_retrievability(cardOf(u), now, false), 0) / started.length : null;
          const on = !store.settings.disabledLessons.includes(lessonId);
          return h('tr', {},
            h('td', {}, h('input', { type: 'checkbox', checked: on, 'aria-label': `Include ${d.title}`, onchange: (e) => {
              const off = new Set(store.settings.disabledLessons);
              e.target.checked ? off.delete(lessonId) : off.add(lessonId);
              changeSettings({ disabledLessons: [...off] });
              rerender();
            } })),
            h('td', {}, d.private ? '🔒 ' : '', d.title),
            h('td', {}, recall == null ? h('span', { class: 'muted' }, '–')
              : h('div', { class: `meter ${recall < 0.6 ? 'low' : recall < 0.85 ? 'mid' : ''}`, title: `${Math.round(recall * 100)}%` },
                h('i', { style: `width:${Math.round(recall * 100)}%` }))),
            h('td', { class: 'num' }, `${started.length}/${us.length}`),
            h('td', { class: 'num' }, h('button', { class: 'btn tiny', disabled: !on, onclick: () => startDeckPractice(d) }, 'Practise')));
        })))));
}

function renderSettings() {
  const fileInput = h('input', { type: 'file', accept: 'application/json', style: 'display:none', onchange: importProgress });
  return h('section', { class: 'card settings' },
    panel('sync', 'Sync between devices', renderSyncSettings()),
    panel('private', 'Private lessons', renderPrivateSettings()),
    overrides().length ? panel('overrides', `Answers you counted as right (${overrides().length})`, renderOverrides()) : null,
    panel('settings', 'Settings & backup',
      h('label', {}, 'New grammar cards per day',
        h('input', { type: 'number', min: 0, max: 200, value: store.settings.newPerDay,
          onchange: (e) => { changeSettings({ newPerDay: Math.max(0, Number(e.target.value) || 0) }); rerender(); } })),
      h('label', {}, 'New words per day',
        h('input', { type: 'number', min: 0, max: 500, value: store.settings.newWordsPerDay,
          onchange: (e) => { changeSettings({ newWordsPerDay: Math.max(0, Number(e.target.value) || 0) }); rerender(); } })),
      h('label', {}, 'Daily goal',
        h('select', { onchange: (e) => { changeSettings({ dailyGoal: Number(e.target.value) }); rerender(); } },
          [20, 50, 100, 200, 300].map((v) => h('option', { value: v, selected: goal() === v }, `${v} XP`)))),
      h('label', {}, 'Target retention',
        h('select', { onchange: (e) => { changeSettings({ retention: Number(e.target.value) }); rerender(); } },
          [0.8, 0.85, 0.9, 0.95].map((v) => h('option', { value: v, selected: Number(store.settings.retention) === v }, `${Math.round(v * 100)}%`)))),
      h('div', { class: 'row' },
        h('button', { class: 'btn', onclick: exportProgress }, 'Export progress'),
        h('button', { class: 'btn', onclick: () => fileInput.click() }, 'Import progress'), fileInput,
        h('button', { class: 'btn', onclick: () => {
          if (confirm('Delete all progress on this device? (With sync on, other devices will bring it back – disconnect sync first to wipe it everywhere.)')) {
            store = defaultStore(); save({ sync: false }); makeScheduler(); rerender();
          }
        } }, 'Reset progress'))));
}
// Answers the learner overruled with "I was right" – candidates for accepted_answers.
function overrides() {
  const seen = new Map();
  for (const l of store.logs) if (l.override && l.given) seen.set(`${l.q}|${canon(l.given)}`, { q: l.q, given: l.given, t: l.t });
  return [...seen.values()].reverse();
}
function renderOverrides() {
  const list = overrides();
  const text = list.map((o) => `${o.q}\t${o.given}`).join('\n');
  const msg = h('span', { class: 'muted small' });
  return h('div', {},
    h('p', { class: 'muted small' }, 'You pressed “I was right” on these. Send the list to whoever maintains the lessons, so correct ones become accepted answers.'),
    h('ul', { class: 'small overrides' }, list.slice(0, 50).map((o) => h('li', {}, h('code', {}, o.q), ' ', h('span', { lang: 'de' }, o.given)))),
    h('div', { class: 'row' }, h('button', { class: 'btn', onclick: async () => {
      try { await navigator.clipboard.writeText(text); msg.textContent = 'Copied.'; } catch { msg.textContent = 'Copy failed – select the list and copy it.'; }
    } }, 'Copy list'), msg));
}
function panel(id, title, ...content) {
  return h('details', { open: openPanels.has(id), ontoggle: (e) => { e.target.open ? openPanels.add(id) : openPanels.delete(id); } },
    h('summary', {}, title), content);
}
function exportProgress() {
  const blob = new Blob([JSON.stringify(store, null, 2)], { type: 'application/json' });
  const a = h('a', { href: URL.createObjectURL(blob), download: `grammatik-progress-${today()}.json` });
  document.body.append(a); a.click(); a.remove();
}
async function importProgress(e) {
  try {
    const data = JSON.parse(await e.target.files[0].text());
    if (!data || typeof data.cards !== 'object') throw new Error('not a progress file');
    store = mergeStores(store, data);
    save(); makeScheduler(); rerender();
  } catch (err) { alert(`Import failed: ${err.message}`); }
}

/* ---------- sessions ---------- */
function beginSession(s) {
  session = { done: 0, correct: 0, xp: 0, earned: [], lastQ: null, lastUnit: null, ...s };
  history.pushState({ session: true }, '', `${s.sec.hash}/${s.mode}`);
  nextQuestion();
}
const startReview = (sec) => beginSession({ sec, mode: 'review' });
function startPractice(rule, sec, title) {
  const qs = secQs(sec).filter((q) => (sec.id === 'vocab' ? topicOf(q) === rule : q.target_rules.includes(rule)));
  beginSession({ sec, mode: 'practice', title, queue: shuffled(qs), total: qs.length });
}
function startDeckPractice(d) {
  const qs = words.filter((w) => w.deck === d.id);
  beginSession({ sec: SECTIONS.vocab, mode: 'practice', title: d.title, queue: shuffled(qs), total: qs.length });
}
function nextQuestion() {
  view = 'session';
  if (session.mode === 'practice') {
    const q = session.queue.shift();
    return q ? renderQuestion(q, null) : renderDone();
  }
  const unit = pickUnit(session.sec, session.lastUnit) || pickUnit(session.sec, null);
  if (!unit) return renderDone();
  renderQuestion(pickQuestion(unit, session.lastQ), unit);
}
// Session status bar: × exit, progress line, done/total and the session's XP.
function sessionBar() {
  const total = session.mode === 'practice' ? session.total
    : session.done + dueUnits(session.sec).length + Math.min(newLeft(session.sec), unseenUnits(session.sec).length);
  const share = total ? session.done / total : 0;
  return h('div', { class: 'session-bar' },
    h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Exit session', title: 'Exit', onclick: leaveSession, html: icon('close', { size: 20 }) }),
    h('div', { class: 'sb-track', role: 'progressbar', 'aria-label': 'Session progress', 'aria-valuemin': 0, 'aria-valuemax': total, 'aria-valuenow': session.done },
      h('i', { style: `width:${Math.round(share * 100)}%` })),
    h('span', { class: 'mono sb-count' }, `${session.done}/${total}`),
    h('span', { class: 'mono sb-xp' }, `${session.xp} XP`));
}
function updateMeta() {
  if (session) meta.textContent = '';
}
function renderDone() {
  current = null; view = 'done';
  meta.textContent = '';
  put(app, h('section', { class: 'card' },
    h('h1', {}, 'Fertig! 🎉'),
    h('p', {}, `You did ${session.done} ${session.sec.item}(s) and got ${session.correct} right.`),
    sessionSummary(session),
    h('button', { class: 'btn primary', onclick: leaveSession }, `Back to ${session.sec.title}`)));
  syncNow();
}

function sessionSummary(s) {
  const act = dailyActivity(store);
  const st = streakInfo(act, goal(), today());
  return h('div', { class: 'summary' },
    h('div', { class: 'stats' },
      stat(`+${s.xp}`, 'XP this session'),
      stat(s.done ? `${Math.round((100 * s.correct) / s.done)}%` : '–', 'right'),
      stat(`🔥 ${st.current}`, st.todayMet ? 'day streak · goal met' : 'day streak'),
      stat(`${fmtNum(st.todayXp)}/${goal()}`, 'XP today')),
    bar(st.todayXp / goal(), st.todayMet ? 'done' : ''),
    s.earned?.length ? h('ul', { class: 'earned' }, s.earned.map((t) => h('li', {}, h('span', {}, t.icon), ' ', h('b', {}, t.title), t.sub ? h('span', { class: 'muted small' }, ` · ${t.sub}`) : null))) : null);
}

const RENDERERS = { vocab: renderWord, dynamic_cloze: renderCloze, micro_translation: renderTranslation, syntax_sorting: renderSorting, error_correction: renderErrorCorrection, choice: renderChoice };

function renderQuestion(q, unit) {
  updateMeta();
  const body = h('div');
  const feedback = h('div');
  if (q.content?.context) add(body, h('div', { class: 'context', lang: 'de' }, textWithBreaks(q.content.context)));
  const ex = RENDERERS[q.type](q, body);
  const checkBtn = h('button', { class: 'btn primary check-btn', onclick: () => doCheck() }, 'Check', h('kbd', {}, 'Enter'));
  const keys = ex.typing ? umlautKeys() : null;
  current = { q, unit, phase: 'answer' };
  const note = noteBox(q);
  current.openNote = note.open;

  function doCheck() {
    if (current.phase !== 'answer' || !ex.ready()) return;
    const result = ex.check();
    current.result = result;
    current.phase = session.mode === 'practice' ? 'next' : 'rate';
    checkBtn.remove();
    keys?.remove();
    showFeedback();
  }
  function showFeedback() {
    put(feedback, renderFeedback(q, unit, current.result, ex.typing ? overrule : null));
    feedback.querySelector('.rate.suggested, .next-btn')?.focus();
  }
  // "I was right": the learner overrules the checker (a valid alternative it doesn't know).
  function overrule() {
    if (current.phase !== 'rate' && current.phase !== 'next') return;
    const r = current.result;
    const perRule = Object.fromEntries(Object.keys(r.perRule || {}).map((k) => [k, true]));
    current.result = { ...r, correct: true, overridden: true, perRule };
    body.querySelectorAll('input.bad').forEach((el) => { el.classList.remove('bad'); el.classList.add('ok'); });
    body.querySelectorAll('.fix').forEach((el) => el.remove());
    showFeedback();
  }
  current.doCheck = doCheck;
  current.pick = ex.pick;
  current.enterOn = ex.enterOn;

  const label = session.mode === 'practice' ? `practice: ${session.title}`
    : !cardOf(unit) ? 'new' : unit.kind === 'rule' ? 'review (rule card)' : 'review';
  put(app, sessionBar(), h('section', { class: `card study-card tone-${session.sec.id === 'vocab' ? 'yellow' : 'blue'}` },
    h('div', { class: 'ex-head' },
      h('div', { class: 'ex-meta' }, h('span', { class: 'cat-dot', 'aria-hidden': 'true' }),
        h('span', { class: 'tag type' }, session.sec.title), h('span', { class: 'tag' }, TYPES[q.type] || 'Wortschatz'),
        q.target_rules.map((r) => h('span', { class: 'tag' }, ruleName(r))),
        q.word?.word_type ? h('span', { class: 'tag' }, q.word.word_type) : null),
      h('span', { class: 'muted small' }, [q.difficulty_level || q.word?.level, label].filter(Boolean).join(' · '))),
    body, keys,
    h('div', { class: 'action-row' }, note.button, checkBtn),
    note.panel, feedback));
  ex.focus?.();
}

function renderFeedback(q, unit, result, overrule) {
  const verdict = result.overridden ? h('div', { class: 'verdict ok' }, '✓ Counted as right (your call)')
    : result.near ? h('div', { class: 'verdict near' }, '✓ Grammar right – small slip', result.hintUsed ? ' (with hint)' : '')
    : result.correct ? h('div', { class: `verdict ${result.hintUsed ? 'near' : 'ok'}` }, '✓ Correct', result.hintUsed ? ' (with hint)' : '')
    : h('div', { class: 'verdict bad' }, '✗ Not quite');
  const xpGain = xpOfLog({ correct: result.correct, practice: session.mode === 'practice' });
  verdict.append(h('span', { class: 'xp-chip' }, `+${xpGain} XP`));
  const mine = !result.correct && overrule && result.given?.trim()
    ? h('button', { class: 'btn tiny overrule', type: 'button', title: 'Your answer is also correct German – count it as right', onclick: overrule }, '✓ I was right') : null;
  const common = [
    verdict,
    result.solution ? h('div', { class: 'solution' }, result.solution) : null,
    mine,
    q.content?.translation ? h('p', { class: 'translation' }, textWithBreaks(q.content.translation)) : null,
    q.explanation_markdown ? h('div', { class: 'explanation', html: md(q.explanation_markdown) }) : null,
    notesShown(q),
  ];
  if (session.mode === 'practice') {
    return h('div', { class: 'feedback' }, common,
      h('button', { class: 'btn primary next-btn', onclick: () => finishPractice(q, result) }, session.queue.length ? 'Next' : 'Finish'));
  }
  const suggested = !result.correct ? Rating.Again : (result.hintUsed || result.near) ? Rating.Hard : Rating.Good;
  current.suggested = suggested;
  const now = new Date();
  const preview = scheduler.repeat(startingCard(unit, now), now);
  return h('div', { class: 'feedback' }, common,
    h('p', { class: 'muted small' }, 'How well did you know it? The suggestion is highlighted – pick another if the check got it wrong.'),
    h('div', { class: 'ratings' }, RATINGS.map((r) => h('button', {
      class: `rate ${r.cls}${r.value === suggested ? ' suggested' : ''}`,
      onclick: () => rate(q, unit, r.value, result),
    }, h('b', {}, r.name), h('small', {}, formatInterval(new Date(preview[r.value].card.due) - now)), ' ', h('kbd', {}, r.key)))));
}

// A new rule card continues from the newest per-question card of that rule, if one exists
// (happens when added lessons push a rule over the threshold).
function startingCard(unit, now) {
  if (cardOf(unit)) return cardOf(unit);
  if (unit.kind === 'rule') {
    const old = unit.questions.map((q) => store.cards[`q:${q.key}`]).filter(Boolean)
      .sort((a, b) => new Date(b.last_review || 0) - new Date(a.last_review || 0))[0];
    if (old) return old;
  }
  return createEmptyCard(now);
}

function logResult(q, unit, rating, result, practice) {
  const now = new Date();
  store.lastShown[q.key] = now.getTime();
  const ms = takeStudyTime();
  const log = { t: now.toISOString(), q: q.key, ...(ms ? { ms } : {}), unit: unit?.key ?? null, rating: rating ?? null, correct: result.correct, rules: result.perRule, ...(result.near ? { near: true } : {}), ...(result.overridden ? { override: true, given: String(result.given).slice(0, 300) } : {}), ...(q.section === 'vocab' ? { kind: 'vocab' } : {}), ...(practice ? { practice: true } : {}) };
  store.logs.push(log);
  trimLogs(store);
  session.xp += xpOfLog(log);
  session.done++;
  if (result.correct) session.correct++;
  session.lastQ = q.key;
}
function rate(q, unit, rating, result) {
  if (!current || current.phase !== 'rate') return;
  current.phase = 'done';
  const now = new Date();
  if (!cardOf(unit)) store.newByDay[session.sec.dayKey()] = newToday(session.sec) + 1;
  store.cards[unit.key] = scheduler.next(startingCard(unit, now), now, rating).card;
  logResult(q, unit, rating, result, false);
  session.lastUnit = unit.key;
  save();
  nextQuestion();
}
function finishPractice(q, result) {
  if (!current || current.phase !== 'next') return;
  current.phase = 'done';
  logResult(q, null, null, result, true);
  save();
  nextQuestion();
}

/* ---------- exercise types ---------- */
function autoGrow(inp) {
  const fit = () => { inp.style.width = `${Math.max(5, (inp.value || inp.placeholder).length + 2)}ch`; };
  inp.addEventListener('input', fit);
  fit();
  return fit;
}
function textInput(extra = {}) {
  const inp = h('input', { class: 'blank', autocomplete: 'off', autocapitalize: 'off', autocorrect: 'off', spellcheck: 'false', ...extra });
  inp.addEventListener('focus', () => { lastFocused = inp; });
  return inp;
}
function umlautKeys() {
  return h('div', { class: 'keys', 'aria-label': 'Special characters' }, ['ä', 'ö', 'ü', 'ß', 'Ä', 'Ö', 'Ü'].map((ch) => hardwareKey(h, ch, {
    tabindex: -1,
    onmousedown: (e) => e.preventDefault(),
    onclick: () => {
      const inp = lastFocused && document.contains(lastFocused) && !lastFocused.disabled ? lastFocused : null;
      if (!inp) return;
      const s = inp.selectionStart ?? inp.value.length, e = inp.selectionEnd ?? s;
      inp.value = inp.value.slice(0, s) + ch + inp.value.slice(e);
      inp.setSelectionRange(s + 1, s + 1);
      inp.dispatchEvent(new Event('input'));
      inp.focus();
    },
  })));
}
const allRules = (q, ok) => Object.fromEntries(q.target_rules.map((r) => [r, ok]));
function shuffled(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

function speak(text) {
  if (!('speechSynthesis' in window)) return null;
  return h('button', { class: 'btn tiny', type: 'button', title: 'Listen', onclick: () => {
    const u = new SpeechSynthesisUtterance(text);
    u.lang = 'de-DE';
    speechSynthesis.cancel(); speechSynthesis.speak(u);
  } }, '🔊');
}
function renderWord(q, body) {
  const w = q.word;
  const inp = textInput({ class: 'blank wide', 'aria-label': 'German word', placeholder: 'Type the German word…' });
  let shown = 0;
  let gaveUp = false;
  // Hint: reveal the article and then one more letter per tap.
  const target = w.german.replace(/\s*\([^)]*\)/g, '');
  const art = (target.match(/^(der|die|das)\s+/i) || [''])[0];
  const hintBtn = h('button', { class: 'btn tiny', type: 'button', onclick: () => {
    shown = Math.min(shown + 1, Math.max(1, Math.floor((target.length - art.length) / 2)));
    inp.placeholder = `${art}${target.slice(art.length, art.length + shown)}…`;
    inp.focus();
  } }, 'Hint');
  const giveUpBtn = h('button', { class: 'btn tiny ghost', type: 'button', onclick: () => { gaveUp = true; current?.doCheck(); } }, 'I don’t know');
  add(body,
    h('p', { class: 'instruction' }, 'What is it in German?' + (/^(der|die|das)\s/i.test(w.german) ? ' Include the article.' : '')),
    h('p', { class: 'word-prompt' }, w.english),
    w.hint ? h('p', { class: 'muted small' }, w.hint) : null,
    inp,
    h('div', { class: 'row' }, hintBtn, giveUpBtn));
  return {
    typing: true,
    focus: () => inp.focus(),
    ready: () => true,
    check() {
      const r = gaveUp ? { correct: false } : checkWord(inp.value, w);
      inp.disabled = true; hintBtn.disabled = true; giveUpBtn.disabled = true;
      inp.classList.add(r.correct ? 'ok' : 'bad');
      if (!inp.value) inp.value = '—';
      const note = r.article === 'missing' ? `Right word – but nouns need their article: ${r.expected}.`
        : r.article === 'wrong' ? `Right word, wrong article: it’s ${r.expected}.` : null;
      return {
        correct: r.correct,
        hintUsed: shown > 0,
        perRule: {},
        given: gaveUp ? '' : inp.value,
        solution: h('div', { class: 'word-card' },
          note ? h('p', { class: 'sync-error' }, note) : null,
          h('div', { class: 'word-main' }, h('mark', {}, w.german), ' ', speak(w.german.replace(/\([^)]*\)/g, ''))),
          w.plural ? h('div', { class: 'muted' }, 'Plural: ', w.plural) : null,
          w.forms ? h('div', { class: 'muted' }, w.forms) : null,
          w.accepted_answers?.length ? h('div', { class: 'muted small' }, 'Also accepted: ', w.accepted_answers.join(', ')) : null,
          w.example ? h('p', { class: 'example' }, w.example, ' ', speak(w.example)) : null,
          w.example_translation ? h('p', { class: 'translation' }, w.example_translation) : null,
          w.notes ? h('div', { class: 'explanation', html: md(w.notes) }) : null),
      };
    },
  };
}

// The exercise's own instruction (e.g. from the textbook task) replaces the default one.
const instruction = (q, fallback) => q.content?.instruction || fallback;
// Optional word box (content.word_bank): hidden until asked for; using it counts as a hint.
function wordBank(q, onUse) {
  const bank = q.content?.word_bank;
  if (!bank?.length) return null;
  const box = h('div', { class: 'word-bank', lang: 'de', hidden: true }, shuffled(bank).map((w) => h('span', { class: 'chip static' }, w)));
  const btn = h('button', { class: 'btn tiny', type: 'button', onclick: () => { box.hidden = false; btn.remove(); onUse(); } }, 'Show word box');
  return h('div', {}, btn, box);
}

function renderChoice(q, body) {
  const c = q.content;
  const right = new Set(c.correct_options);
  const picked = new Set();
  const opts = c.shuffle === false ? c.options : shuffled(c.options);
  const buttons = opts.map((o) => h('button', { class: 'option', type: 'button', lang: 'de', 'aria-pressed': 'false', onclick: (e) => {
    if (!c.multiple) { picked.clear(); buttons.forEach((b) => b.setAttribute('aria-pressed', 'false')); }
    picked.has(o) ? picked.delete(o) : picked.add(o);
    e.currentTarget.setAttribute('aria-pressed', String(picked.has(o)));
  } }, o));
  add(body,
    h('p', { class: 'instruction' }, instruction(q, c.multiple ? 'Choose all that apply.' : 'Choose the right answer.')),
    c.question ? h('p', { class: 'question', lang: 'de' }, textWithBreaks(c.question)) : null,
    h('div', { class: 'options' }, buttons.map((b, k) => (k < 9 ? (b.prepend(h('kbd', {}, k + 1)), b) : b))));
  // Keyboard: Tab or arrow keys move between options, Space toggles, Enter picks the focused option and checks
  // (with several answers Enter toggles; Check then submits). Number keys pick directly.
  buttons.forEach((b, k) => b.addEventListener('keydown', (e) => {
    const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key];
    if (step) { e.preventDefault(); buttons[(k + step + buttons.length) % buttons.length].focus(); }
  }));
  return {
    typing: false,
    focus: () => buttons[0]?.focus(),
    pick: (k) => { if (!buttons[k] || buttons[k].disabled) return; buttons[k].click(); buttons[k].focus(); },
    enterOn(el) {
      const k = buttons.indexOf(el);
      if (k < 0) return false;
      if (c.multiple) { el.click(); return true; }
      if (!picked.has(opts[k])) el.click();
      return false; // single choice: go on and check
    },
    ready: () => picked.size > 0,
    check() {
      const ok = picked.size === right.size && [...picked].every((o) => right.has(o));
      buttons.forEach((b, k) => {
        b.disabled = true;
        const o = opts[k];
        if (right.has(o)) b.classList.add(picked.has(o) ? 'ok' : 'missed');
        else if (picked.has(o)) b.classList.add('bad');
      });
      return {
        correct: ok,
        solution: ok ? null : h('div', {}, h('span', { class: 'muted' }, 'Correct: '), h('mark', {}, [...right].join(' · '))),
        perRule: allRules(q, ok),
      };
    },
  };
}

function renderCloze(q, body) {
  const c = q.content;
  const byPh = new Map(c.interactions.map((it) => [it.placeholder_id, it]));
  const blanks = [];
  let hintUsed = false;
  const parts = c.base_sentence.split(/(\{\d+\})/).map((p) => {
    const it = byPh.get(p);
    if (!it) return textWithBreaks(p);
    const inp = textInput({ 'aria-label': `Gap ${p}` });
    const fit = autoGrow(inp);
    const hintBtn = it.hint ? h('button', { class: 'hint-btn', type: 'button', tabindex: '-1', title: 'Show hint', onclick: () => {
      inp.placeholder = it.hint; fit(); hintUsed = true; hintBtn.disabled = true; inp.focus();
    } }, '?') : null;
    // The hint button is skipped by Tab (Tab goes gap to gap); typing ? in the gap shows the hint instead.
    if (hintBtn) inp.addEventListener('keydown', (e) => { if (e.key === '?') { e.preventDefault(); if (!hintBtn.disabled) hintBtn.click(); } });
    blanks.push({ inp, it });
    return h('span', { class: 'blank-wrap' }, inp, hintBtn);
  });
  add(body, h('p', { class: 'instruction' }, instruction(q, 'Fill in the gaps.' + (blanks.some((b) => b.it.hint) ? ' Tap ? (or type ? in a gap) for a hint.' : ''))),
    c.source ? h('p', { class: 'prompt', lang: 'de' }, textWithBreaks(c.source)) : null, h('p', { class: 'sentence' }, parts), wordBank(q, () => { hintUsed = true; }));
  return {
    typing: true,
    focus: () => blanks[0]?.inp.focus(),
    ready: () => true,
    check() {
      let all = true;
      const perRule = {};
      const source = [c.source, c.base_sentence.replace(/\{\d+\}/g, ' '), c.context].join(' ');
      const slips = [];
      const given = blanks.map((b) => b.inp.value).join(' | ');
      for (const { inp, it } of blanks) {
        // Long gaps (a rewritten clause) forgive small slips in copied words; short gaps are what's tested.
        const g = gradeAnswer(inp.value, [it.correct_answer, ...(it.accepted_answers || [])], { source, strictOrder: strictOrder(q, it.rule_trigger), allowTranslation: false });
        const ok = g.verdict !== 'wrong';
        if (g.verdict === 'near') slips.push(g);
        all = all && ok;
        if (it.rule_trigger) perRule[it.rule_trigger] = (perRule[it.rule_trigger] ?? true) && ok;
        inp.disabled = true;
        inp.classList.add(g.verdict === 'correct' ? 'ok' : ok ? 'near' : 'bad');
        if (!inp.value) inp.value = '—';
        if (!ok) inp.parentElement.after(h('span', { class: 'fix' }, it.correct_answer));
      }
      // Gaps carry their own rule; target_rules no gap tests are context, not scored.
      if (!Object.keys(perRule).length) Object.assign(perRule, allRules(q, all));
      const near = all && slips.length > 0;
      return { correct: all, near, hintUsed, perRule, given, solution: near ? h('div', {}, slips.map(slipView)) : null };
    },
  };
}

// Word order is graded strictly for word-order rules, or when the exercise asks for it.
function strictOrder(q, rule) {
  return !!q.content?.strict_order || [rule, ...(q.target_rules || [])].some((r) => r && ORDER_RULE.test(r));
}
// The accepted answer with the slipped words highlighted, and what was typed instead.
function slipView(g) {
  const shown = g.answer.trim().split(/\s+/).filter((w) => canon(w) !== '');
  const bad = new Map();
  for (const s of g.slips) { bad.set(s.i, s); if (s.kind === 'order') bad.set(s.i + 1, s); }
  const canonWords = canon(g.answer).split(' ').filter(Boolean);
  const words = shown.length === canonWords.length ? shown : canonWords;
  return h('div', { class: 'slips', lang: 'de' },
    h('div', {}, h('span', { class: 'muted' }, 'Answer: '), words.flatMap((w, k) => [k ? ' ' : '', bad.has(k) ? h('ins', {}, w) : w])),
    h('div', { class: 'muted small' }, g.slips.map((s) => (s.kind === 'order' ? `order: “${s.given}” → “${s.expected}”` : `typo: “${s.given}” → “${s.expected}”`)).join(' · ')));
}

function renderTranslation(q, body) {
  const c = q.content;
  const inp = textInput({ class: 'blank wide', 'aria-label': 'Your answer', placeholder: 'Type your answer…' });
  const [before, after = ''] = c.surrounding_context.includes('[ ... ]') ? c.surrounding_context.split('[ ... ]') : [c.surrounding_context, ''];
  const showContext = (before + after).replace(/[\s.!?]/g, '').length > 0;
  let hintUsed = false;
  add(body,
    c.instruction ? h('p', { class: 'instruction' }, c.instruction) : null,
    h('p', { class: 'prompt' }, textWithBreaks(c.native_prompt)),
    showContext ? h('p', { class: 'sentence' }, before, h('span', { class: 'muted' }, '[ … ]'), after) : null,
    inp, wordBank(q, () => { hintUsed = true; }));
  return {
    typing: true,
    focus: () => inp.focus(),
    ready: () => true,
    check() {
      const answers = [c.correct_translation, ...(c.accepted_translations || [])];
      const g = gradeAnswer(inp.value, answers, { source: [c.native_prompt, before, after, c.context].join(' '), strictOrder: strictOrder(q) });
      const ok = g.verdict !== 'wrong';
      inp.disabled = true;
      inp.classList.add(g.verdict === 'correct' ? 'ok' : g.verdict === 'near' ? 'near' : 'bad');
      if (g.verdict === 'near') {
        return { correct: true, near: true, hintUsed, given: inp.value, perRule: allRules(q, true), solution: slipView(g) };
      }
      // A wrong answer of several words: show which words differ from the closest accepted answer.
      const d = !ok && inp.value.trim().split(/\s+/).length > 1 ? wordDiff(inp.value, answers) : null;
      const sameWords = d ? d.ops.filter((o) => o.op === 'same').length : 0;
      const diff = d && sameWords * 2 >= d.ops.filter((o) => o.op !== 'del').length ? h('div', { class: 'diff', lang: 'de' },
        h('div', {}, h('span', { class: 'muted' }, 'Yours: '), d.ops.filter((o) => o.op !== 'add').flatMap((o, k) => [k ? ' ' : '', o.op === 'del' ? h('del', {}, o.w) : o.w])),
        h('div', {}, h('span', { class: 'muted' }, 'Answer: '), d.ops.filter((o) => o.op !== 'del').flatMap((o, k) => [k ? ' ' : '', o.op === 'add' ? h('ins', {}, o.w) : o.w])),
        d.answer !== c.correct_translation ? h('div', { class: 'muted small' }, 'Model answer: ', c.correct_translation) : null) : null;
      return {
        correct: ok,
        hintUsed,
        given: inp.value,
        solution: diff || h('div', {}, h('span', { class: 'muted' }, ok ? 'Model answer: ' : 'Answer: '), before, h('mark', {}, c.correct_translation), after),
        perRule: allRules(q, ok),
      };
    },
  };
}

function renderSorting(q, body) {
  const c = q.content;
  let pool = c.shuffled_chunks.map((t, i) => ({ t, i }));
  for (let n = 0; n < 5; n++) { pool = shuffled(pool); if (pool.map((x) => x.t).join() !== c.correct_order.join()) break; }
  const answer = [];
  let locked = false;
  const zone = h('div', { class: 'zone', 'aria-label': 'Your sentence' });
  const poolEl = h('div', { class: 'pool' });
  const draw = () => {
    const hadFocus = zone.contains(document.activeElement) || poolEl.contains(document.activeElement);
    put(zone, answer.length ? answer.map((x, k) => h('button', { class: 'chip', disabled: locked, onclick: () => { answer.splice(k, 1); pool.push(x); draw(); } }, x.t))
      : h('span', { class: 'muted small' }, 'Tap the pieces below in the right order.'));
    put(poolEl, pool.map((x, k) => h('button', { class: 'chip', disabled: locked, onclick: () => { pool.splice(k, 1); answer.push(x); draw(); } }, x.t)));
    // Keyboard: Enter/Space on a chip moves it; focus stays on the pieces, then goes to Check when all are placed.
    if (hadFocus && !locked) (poolEl.querySelector('button') || poolEl.closest('.card')?.querySelector('.row .btn.primary'))?.focus();
  };
  draw();
  add(body, h('p', { class: 'instruction' }, instruction(q, 'Build the sentence.')), zone, poolEl);
  return {
    typing: false,
    focus: () => poolEl.querySelector('button')?.focus(),
    ready: () => pool.length === 0,
    check() {
      locked = true; draw();
      const ok = answer.every((x, k) => x.t === c.correct_order[k]);
      [...zone.children].forEach((el, k) => el.classList.add(answer[k].t === c.correct_order[k] ? 'ok' : 'bad'));
      return {
        correct: ok,
        solution: ok ? null : h('div', {}, h('span', { class: 'muted' }, 'Correct: '), h('mark', {}, c.correct_order.join(' '))),
        perRule: allRules(q, ok),
      };
    },
  };
}

function renderErrorCorrection(q, body) {
  const c = q.content;
  const tokens = c.flawed_sentence.split(/\s+/);
  const selected = new Set();
  const tokenEls = tokens.map((t, i) => h('button', { class: 'token', type: 'button', onclick: (e) => {
    selected.has(i) ? selected.delete(i) : selected.add(i);
    e.currentTarget.classList.toggle('sel');
  } }, t));
  const inp = textInput({ class: 'blank wide', 'aria-label': 'Correction', placeholder: 'Type the correct form…' });
  add(body,
    h('p', { class: 'instruction' }, instruction(q, 'Tap the wrong word(s), then type the correct form.')),
    h('p', { class: 'tokens' }, tokenEls.flatMap((el, i) => (i ? [' ', el] : [el]))),
    inp);
  return {
    typing: true,
    ready: () => true,
    check() {
      const start = findSpan(tokens, c.target_error);
      const n = c.target_error.trim().split(/\s+/).length;
      const actual = new Set(start < 0 ? [] : Array.from({ length: n }, (_, k) => start + k));
      const spotOk = selected.size === actual.size && [...selected].every((i) => actual.has(i));
      const fixOk = matches(inp.value, [c.correct_replacement, ...(c.accepted_replacements || [])]);
      tokenEls.forEach((el, i) => { el.disabled = true; if (actual.has(i)) el.classList.add('actual'); });
      inp.disabled = true;
      inp.classList.add(fixOk ? 'ok' : 'bad');
      const last = tokens[start + n - 1] || '';
      const core = stripPunct(last);
      const trailing = last.slice(last.indexOf(core) + core.length);
      const fixed = start < 0 ? null : h('span', {},
        tokens.slice(0, start).join(' '), start ? ' ' : '', h('mark', {}, c.correct_replacement), trailing,
        start + n < tokens.length ? ' ' : '', tokens.slice(start + n).join(' '));
      const correct = spotOk && fixOk;
      return {
        correct,
        solution: h('div', {},
          !spotOk ? h('div', { class: 'muted' }, 'The mistake is highlighted in red above.') : null,
          fixed ? h('div', {}, h('span', { class: 'muted' }, 'Corrected: '), fixed) : null),
        perRule: allRules(q, correct),
      };
    },
  };
}

/* ---------- sync via a private GitHub Gist ---------- */
let syncState = loadSyncState();
let syncTimer = null;
let syncing = false;
let syncAgain = false;
let syncStatus = { text: '', error: false };

function loadSyncState() {
  try { return JSON.parse(localStorage.getItem(SYNC_KEY)) || {}; } catch { return {}; }
}
function saveSyncState() {
  try { localStorage.setItem(SYNC_KEY, JSON.stringify(syncState)); } catch { /* ignore */ }
}
function setSyncStatus(text, error = false) {
  syncStatus = { text, error };
  syncBadge.textContent = !syncState.token ? '' : error ? '⚠ not synced' : syncing ? '⟳ syncing' : '✓ synced';
  syncBadge.className = `sync-badge${error ? ' error' : ''}`;
  syncBadge.title = text;
  const el = document.getElementById('sync-status');
  if (el) { el.textContent = text; el.className = error ? 'sync-error' : 'muted small'; }
}
async function gh(path, opts = {}) {
  const res = await fetch(`https://api.github.com${path}`, {
    ...opts,
    headers: { Authorization: `Bearer ${syncState.token}`, Accept: 'application/vnd.github+json', ...(opts.body ? { 'Content-Type': 'application/json' } : {}) },
  });
  if (!res.ok) {
    const err = new Error(res.status === 401 ? 'token invalid or expired' : res.status === 403 ? 'token lacks the "gist" permission' : `GitHub error ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return res.json();
}
async function findOrCreateGist() {
  if (syncState.gistId) return syncState.gistId;
  for (let page = 1; page <= 10; page++) {
    const list = await gh(`/gists?per_page=100&page=${page}`);
    const found = list.find((g) => g.files && g.files[GIST_FILE]);
    if (found) { syncState.gistId = found.id; saveSyncState(); return found.id; }
    if (list.length < 100) break;
  }
  const created = await gh('/gists', { method: 'POST', body: JSON.stringify({
    description: 'Grammatik-Trainer progress (written by the app – do not edit)', public: false,
    files: { [GIST_FILE]: { content: JSON.stringify(store) } },
  }) });
  syncState.gistId = created.id; saveSyncState();
  return created.id;
}
async function readGist(id) {
  const g = await gh(`/gists/${id}`);
  const f = g.files?.[GIST_FILE];
  if (!f) return null;
  const text = f.truncated ? await (await fetch(f.raw_url)).text() : f.content;
  return JSON.parse(text);
}
async function syncNow() {
  if (!syncState.token) return;
  clearTimeout(syncTimer);
  if (syncing) { syncAgain = true; return; }
  syncing = true;
  setSyncStatus('Syncing…');
  try {
    const id = await findOrCreateGist();
    let remote;
    try { remote = await readGist(id); } catch (e) {
      if (e.status === 404) { syncState.gistId = null; saveSyncState(); syncing = false; return syncNow(); }
      throw e;
    }
    const remoteText = JSON.stringify(remote);
    const merged = remote ? mergeStores(store, remote) : store;
    const changedLocally = JSON.stringify(merged) !== JSON.stringify(store);
    store = merged;
    save({ sync: false });
    if (JSON.stringify(store) !== remoteText) {
      await gh(`/gists/${id}`, { method: 'PATCH', body: JSON.stringify({ files: { [GIST_FILE]: { content: JSON.stringify(store) } } }) });
    }
    syncing = false;
    setSyncStatus(`Last synced ${new Date().toLocaleTimeString()}`);
    if (changedLocally && !session) { makeScheduler(); rerender(); }
  } catch (e) {
    syncing = false;
    setSyncStatus(`Sync failed: ${e.message}`, true);
  }
  if (syncAgain) { syncAgain = false; syncNow(); }
}
function scheduleSync() {
  if (!syncState.token) return;
  clearTimeout(syncTimer);
  syncTimer = setTimeout(syncNow, 4000);
}
function renderSyncSettings() {
  if (syncState.token) {
    return h('div', {},
      h('p', {}, 'This device syncs with your private GitHub Gist. Progress from your other devices is merged in automatically – no reviews are lost.'),
      h('p', { id: 'sync-status', class: syncStatus.error ? 'sync-error' : 'muted small' }, syncStatus.text || 'Not synced yet.'),
      h('div', { class: 'row' },
        h('button', { class: 'btn', onclick: syncNow }, 'Sync now'),
        h('button', { class: 'btn', onclick: () => {
          if (!confirm('Stop syncing on this device? Your progress stays on this device and in the Gist.')) return;
          syncState = {}; saveSyncState(); setSyncStatus(''); rerender();
        } }, 'Disconnect this device')));
  }
  const tokenInput = h('input', { type: 'password', placeholder: 'Paste token (starts with ghp_)', autocomplete: 'off', class: 'token-input' });
  return h('div', {},
    h('p', {}, 'Free sync for phone + laptop: progress is stored in a private Gist on your GitHub account. Do this once on each device:'),
    h('ol', { class: 'small' },
      h('li', {}, h('a', { href: 'https://github.com/settings/tokens/new?scopes=gist&description=Grammatik-Trainer%20sync', target: '_blank', rel: 'noopener' }, 'Create a GitHub token'),
        ' – only the “gist” box is ticked. Set Expiration to “No expiration” (or remember to renew it). Click “Generate token” and copy it.'),
      h('li', {}, 'Paste it here and press Connect. Use the same token on your other device.')),
    h('p', { class: 'muted small' }, 'The token can only read and write your gists – not your repositories or account. It is stored only in this browser.'),
    h('div', { class: 'row' }, tokenInput,
      h('button', { class: 'btn primary', onclick: async () => {
        const token = tokenInput.value.trim();
        if (!token) return;
        syncState = { token }; saveSyncState();
        await syncNow();
        if (syncStatus.error) { const msg = syncStatus.text; syncState = {}; saveSyncState(); alert(msg); setSyncStatus(''); }
        else { makeScheduler(); rerender(); }
      } }, 'Connect')));
}
document.addEventListener('visibilitychange', () => { if (syncState.token) syncNow(); });

/* ---------- private lessons (a private GitHub repository) ---------- */
let privateState = (() => { try { return JSON.parse(localStorage.getItem(PRIVATE_KEY)) || {}; } catch { return {}; } })();
let privateStatus = { text: '', error: false };
function savePrivateState() {
  try { localStorage.setItem(PRIVATE_KEY, JSON.stringify(privateState)); } catch { /* ignore */ }
}
async function readPrivate(path, state = privateState) {
  const url = `https://api.github.com/repos/${state.repo}/contents/${path.split('/').map(encodeURIComponent).join('/')}`;
  const res = await fetch(url, { cache: 'no-cache', headers: { Authorization: `Bearer ${state.token}`, Accept: 'application/vnd.github.raw+json' } });
  if (!res.ok) {
    const err = new Error(res.status === 404 ? `${path} not found` : res.status === 401 ? 'token invalid or expired'
      : res.status === 403 ? 'token has no access to this repository' : `GitHub error ${res.status}`);
    err.status = res.status;
    throw err;
  }
  const text = await res.text();
  try { return JSON.parse(text); } catch (e) { throw new Error(`${path} is not valid JSON (${e.message})`); }
}
function renderPrivateSettings() {
  if (privateState.repo && privateState.token) {
    return h('div', {},
      h('p', {}, 'Lessons are also loaded from your private repository ', h('b', {}, privateState.repo), '. They’re marked 🔒 in the lesson lists.'),
      h('p', { class: privateStatus.error ? 'sync-error' : 'muted small' }, privateStatus.text || ''),
      h('div', { class: 'row' },
        h('button', { class: 'btn', onclick: () => location.reload() }, 'Reload lessons'),
        h('button', { class: 'btn', onclick: () => {
          if (!confirm('Stop loading private lessons on this device? Your progress on them is kept and comes back when you reconnect.')) return;
          privateState = {}; savePrivateState(); location.reload();
        } }, 'Disconnect')));
  }
  const repoInput = h('input', { type: 'text', placeholder: 'owner/repository', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', class: 'token-input' });
  const tokenInput = h('input', { type: 'password', placeholder: 'Paste token (starts with github_pat_)', autocomplete: 'off', class: 'token-input' });
  const msg = h('p', { class: 'sync-error' });
  return h('div', {},
    h('p', {}, 'Lessons you can’t publish (for example from a textbook) live in a private GitHub repository. This app reads them with a read-only token, so nobody else can see them. Do this once on each device:'),
    h('ol', { class: 'small' },
      h('li', {}, h('a', { href: 'https://github.com/settings/personal-access-tokens/new', target: '_blank', rel: 'noopener' }, 'Create a fine-grained token'),
        ': Repository access → Only select repositories → your private lessons repository. Permissions → Repository → Contents: Read-only. Pick the longest expiration offered.'),
      h('li', {}, 'Enter the repository (for example ', h('code', {}, 'yourname/german-trainer-private'), ') and the token, then press Connect.')),
    h('p', { class: 'muted small' }, 'The token can only read that one repository. It is stored only in this browser.'),
    h('div', { class: 'row' }, repoInput),
    h('div', { class: 'row' }, tokenInput,
      h('button', { class: 'btn primary', onclick: async () => {
        const state = { repo: repoInput.value.trim().replace(/^https:\/\/github\.com\//, '').replace(/\/+$/, ''), token: tokenInput.value.trim() };
        if (!/^[\w.-]+\/[\w.-]+$/.test(state.repo) || !state.token) { msg.textContent = 'Enter the repository as owner/name and a token.'; return; }
        msg.textContent = 'Checking…';
        try {
          await readPrivate('lessons.json', state).catch((e) => { if (e.status !== 404) throw e; });
          privateState = state; savePrivateState(); location.reload();
        } catch (e) { msg.textContent = `Could not connect: ${e.message}`; }
      } }, 'Connect')),
    msg);
}

/* ---------- notebook ---------- */
// Personal notes (tips, rules, examples). Written from any card during a review (📝 Note or key N) or on the
// Notizbuch page; stored in the synced store, so every device has them. A note written on a card is linked to
// it: it shows up again after you check that card, and the notebook can practise the card.
const nb = { query: '', tag: null, draft: '', editing: null, editText: '', carding: null, cardSel: null, cardOpt: null, cardFresh: false }; // page state, kept across re-renders
const noteList = () => liveNotes(store);
const notesOf = (q) => noteList().filter((n) => n.q === q.key);
const secOfQ = (q) => SECTIONS[q.word || q.section === 'vocab' ? 'vocab' : 'grammar'];
const findQuestion = (key) => questions.find((q) => q.key === key) || words.find((w) => w.key === key) || null;
function sourceOf(q) {
  if (q.word) return `${decks.find((d) => d.id === q.deck)?.title || 'Wortschatz'} · ${q.word.german}`;
  return [lessons.find((l) => l.id === q.lesson)?.title, q.question_id].filter(Boolean).join(' · ');
}
function putNote(n) { store.notes = { ...store.notes, [n.id]: n }; save(); }
function noteText(text) { // plain text with line breaks; #tags become links that filter the notebook
  return text.split(/((?:^|\s)#[\p{L}\p{N}_-]+)/u).map((part) => {
    const m = part.match(/^(\s?)#([\p{L}\p{N}_-]+)$/u);
    return m ? [m[1], h('a', { class: 'hashtag', href: '#notizen', onclick: (e) => { e.preventDefault(); nb.tag = m[2].toLowerCase(); nb.query = ''; go('#notizen'); } }, `#${m[2]}`)] : part;
  });
}
function noteEditor({ value = '', placeholder, onSave, onCancel, saveLabel = 'Save', extra = null }) {
  const ta = h('textarea', { class: 'note-input', rows: 3, maxlength: NOTE_MAX, placeholder, 'aria-label': 'Note', lang: 'de' });
  ta.value = value;
  const fit = () => { ta.style.height = 'auto'; ta.style.height = `${Math.min(400, ta.scrollHeight + 2)}px`; };
  ta.addEventListener('input', fit);
  ta.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); if (ta.value.trim()) onSave(ta.value); }
    else if (e.key === 'Escape' && onCancel) { e.preventDefault(); onCancel(); }
  });
  const el = h('div', { class: 'note-editor' }, ta,
    h('div', { class: 'row' },
      h('button', { class: 'btn primary', type: 'button', onclick: () => { if (ta.value.trim()) onSave(ta.value); } }, saveLabel),
      onCancel ? h('button', { class: 'btn ghost', type: 'button', onclick: onCancel }, 'Cancel') : null,
      extra,
      h('span', { class: 'muted small' }, 'Ctrl+Enter saves · #tags group notes')));
  requestAnimationFrame(fit);
  return { el, ta };
}
// The 📝 button and panel under a card.
function noteBox(q) {
  const button = h('button', { class: 'btn note-btn', type: 'button', title: 'Write a note to your notebook (key N)', onclick: () => open() });
  const panel = h('div', { class: 'note-panel', hidden: true });
  const label = () => { const n = notesOf(q).length; put(button, svgEl(icon('note', { size: 16 })), 'Note', n ? ` (${n})` : ''); };
  let back = null;
  function close(msg) {
    panel.hidden = !msg;
    put(panel, msg ? h('p', { class: 'muted small saved' }, msg, ' ', h('a', { href: '#notizen' }, 'Open notebook')) : null);
    label();
    (back && document.contains(back) && !back.disabled ? back : document.querySelector('.feedback .rate.suggested, .feedback .next-btn'))?.focus();
  }
  function open() {
    if (!panel.hidden && panel.querySelector('textarea')) return panel.querySelector('textarea').focus();
    back = document.activeElement;
    const expl = q.explanation_markdown?.replace(/\*\*?/g, '').trim();
    const ed = noteEditor({
      placeholder: 'A tip, rule or example you want to keep…',
      onSave: (text) => { putNote(makeNote(text, { q: q.key, src: sourceOf(q) })); close('✓ Saved to your notebook.'); },
      onCancel: () => close(),
      extra: expl && current?.phase !== 'answer' ? h('button', { class: 'btn tiny', type: 'button', title: 'Copy this card’s explanation into the note', onclick: () => {
        ed.ta.value = ed.ta.value.trim() ? `${ed.ta.value.trim()}\n${expl}` : expl; ed.ta.dispatchEvent(new Event('input')); ed.ta.focus();
      } }, '+ explanation') : null,
    });
    put(panel, ed.el); panel.hidden = false; ed.ta.focus();
  }
  label();
  return { button, panel, open };
}
// After checking: your own notes on this card come back.
function notesShown(q) {
  const mine = q.own ? [store.notes[q.noteId]].filter((n) => n && !n.del) : notesOf(q);
  if (!mine.length) return null;
  return h('div', { class: 'my-notes' }, h('b', {}, q.own ? '📝 From your notebook' : `📝 Your note${mine.length > 1 ? 's' : ''}`),
    mine.map((n) => h('div', { class: 'note-text', lang: 'de' }, noteText(n.text))));
}
// Cards made from notes: rebuilt from the store on every save (so they follow sync, edits and deletes).
function rebuildOwnCards() {
  const own = liveNotes(store).map(cardQuestion).filter(Boolean);
  const unit = (q) => ({ key: `n:${q.noteId}`, kind: 'q', own: true, rule: OWN_RULE, questions: [q], order: -1 });
  questions = [...questions.filter((q) => !q.own), ...own];
  for (const q of own) sectionOfKey.set(q.key, q.section);
  units = [...units.filter((u) => !u.own), ...own.filter((q) => q.section === 'grammar').map(unit)];
  vocabExUnits = [...vocabExUnits.filter((u) => !u.own), ...own.filter((q) => q.section === 'vocab').map(unit)];
}
const cardState = (n) => {
  const c = store.cards[`n:${n.id}`];
  if (!c) return 'new';
  const ms = new Date(c.due).getTime() - Date.now();
  return ms <= 0 ? 'due now' : `next in ${formatInterval(ms)}`;
};
// Pick the words to hide: tap words; neighbouring words on one line make one gap.
function cardEditor(n) {
  const fresh = !n.card;
  const tokens = fresh || nb.cardFresh ? noteTokens(n.text) : n.card.tokens;
  if (!nb.cardSel) nb.cardSel = new Set(fresh || nb.cardFresh ? [] : n.card.gaps.flatMap(([a, b]) => Array.from({ length: b - a + 1 }, (_, k) => a + k)));
  if (!nb.cardOpt) {
    const linked = n.q ? findQuestion(n.q) : null;
    nb.cardOpt = { section: n.card?.section || (linked && secOfQ(linked).id === 'vocab' ? 'vocab' : 'grammar'), hint: n.card ? !!n.card.hint : true };
  }
  const sel = nb.cardSel, opt = nb.cardOpt;
  const preview = h('div', { class: 'card-preview' });
  const saveBtn = h('button', { class: 'btn primary', type: 'button' }, fresh ? 'Make card' : 'Save card');
  const toks = tokens.map((t, i) => (t === '|' ? h('br') : !selectable(t) ? h('span', { class: 'tok plain' }, t)
    : h('button', { class: `tok${sel.has(i) ? ' on' : ''}`, type: 'button', 'aria-pressed': String(sel.has(i)), onclick: (e) => {
      sel.has(i) ? sel.delete(i) : sel.add(i);
      e.currentTarget.classList.toggle('on'); e.currentTarget.setAttribute('aria-pressed', String(sel.has(i))); draw();
    } }, t)));
  const card = () => ({ tokens, gaps: gapsFromSelection(tokens, sel), section: opt.section, hint: opt.hint });
  function draw() {
    const c = card();
    const q = cardQuestion({ id: n.id, card: c });
    const long = c.gaps.some(([a, b]) => b - a + 1 > GAP_MAX_WORDS);
    saveBtn.disabled = !q || long;
    put(preview, !q ? h('span', { class: 'muted small' }, 'Tap the word(s) you want to hide.')
      : [h('div', { lang: 'de' }, q.content.base_sentence.split(/(\{\d+\})/).map((p) => (/^\{\d+\}$/.test(p) ? h('span', { class: 'gap-mark' }, '____') : textWithBreaks(p)))),
        h('div', { class: 'muted small' }, 'Answer: ', q.content.interactions.map((x) => x.correct_answer).join(' · ')),
        long ? h('div', { class: 'warn small' }, `Keep each gap short: at most ${GAP_MAX_WORDS} words.`) : null]);
  }
  const close = () => { nb.carding = null; nb.cardSel = null; nb.cardOpt = null; nb.cardFresh = false; renderNotebook(); };
  saveBtn.addEventListener('click', () => {
    if (saveBtn.disabled) return;
    putNote({ ...n, card: card(), u: Math.max(Date.now(), (n.u || 0) + 1) });
    close();
  });
  draw();
  return h('div', { class: 'card-editor' },
    h('p', { class: 'muted small' }, 'Tap the words to hide. Neighbouring words on one line become one gap.'),
    h('div', { class: 'tokens', lang: 'de' }, toks.flatMap((el, i) => (i && tokens[i] !== '|' && tokens[i - 1] !== '|' ? [' ', el] : [el]))),
    preview,
    h('div', { class: 'row small' },
      h('label', {}, 'Section ', h('select', { onchange: (e) => { opt.section = e.target.value; } },
        h('option', { value: 'grammar', selected: opt.section === 'grammar' }, 'Grammatik'),
        h('option', { value: 'vocab', selected: opt.section === 'vocab' }, 'Wortschatz'))),
      h('label', {}, h('input', { type: 'checkbox', checked: opt.hint, onchange: (e) => { opt.hint = e.target.checked; draw(); } }), ' First letter as hint')),
    h('div', { class: 'row' }, saveBtn,
      h('button', { class: 'btn ghost', type: 'button', onclick: close }, 'Cancel'),
      !fresh ? h('button', { class: 'btn ghost', type: 'button', onclick: () => {
        if (confirm('Remove this card? The note stays.')) { putNote({ ...n, card: null, u: Math.max(Date.now(), (n.u || 0) + 1) }); close(); }
      } }, 'Remove card') : null));
}
function notebookTile() {
  const list = noteList();
  const cards = list.filter((n) => n.card).length;
  return moduleTile({ idx: '04', tone: 'charcoal', iconName: 'notebook', href: '#notizen', title: 'Notizbuch', sub: 'Your own tips and notes', has: list.length,
    count: list.length ? `${list.length} note${list.length > 1 ? 's' : ''}${cards ? ` · ${cards} card${cards > 1 ? 's' : ''}` : ''}` : 'No notes yet',
    extra: [h('span', { class: 'muted small note-peek' }, list[0] ? list[0].text.split('\n')[0].slice(0, 70) : 'Press Note on any card')] });
}
function renderNotebook() {
  view = 'notebook'; session = null; current = null;
  meta.textContent = '';
  const all = noteList();
  const tags = new Map();
  for (const n of all) for (const t of noteTags(n.text)) tags.set(t, (tags.get(t) || 0) + 1);
  if (nb.tag && nb.tag !== '\0cards' && !tags.has(nb.tag)) nb.tag = null;
  const q = canon(nb.query);
  const cards = all.filter((n) => n.card).length;
  if (nb.tag === '\0cards' && !cards) nb.tag = null;
  const shown = all.filter((n) => (!nb.tag || (nb.tag === '\0cards' ? n.card : noteTags(n.text).includes(nb.tag))) && (!q || canon(`${n.text} ${n.src || ''}`).includes(q)));
  const listEl = h('div', { class: 'note-list' });
  const draw = () => put(listEl, shown.length ? shown.map(noteItem) : h('p', { class: 'muted' }, all.length ? 'No note matches.' : 'No notes yet. Write one above, or tap 📝 Note on any card during a review.'));
  const search = h('input', { type: 'search', class: 'note-search', placeholder: 'Search notes…', value: nb.query, 'aria-label': 'Search notes', oninput: (e) => {
    nb.query = e.target.value; const pos = e.target.selectionStart; renderNotebook();
    const s2 = app.querySelector('.note-search'); s2.focus(); s2.setSelectionRange(pos, pos);
  } });
  const adder = noteEditor({ value: nb.draft, placeholder: 'New note – a tip, a rule, an example sentence… (#tags group notes)', saveLabel: 'Add note',
    onSave: (text) => { putNote(makeNote(text, { src: 'Notizbuch' })); nb.draft = ''; renderNotebook(); } });
  adder.ta.addEventListener('input', () => { nb.draft = adder.ta.value; });
  const linked = [...new Set(shown.flatMap((n) => [n.q, n.card ? `note/${n.id}` : null]).filter(Boolean))].map(findQuestion).filter(Boolean);
  const msg = h('span', { class: 'muted small' });
  draw();
  put(app,
    h('p', { class: 'crumb' }, h('a', { href: '#', onclick: (e) => { e.preventDefault(); go(''); } }, '← Start')),
    h('section', { class: 'card notebook' },
      h('h1', {}, 'Notizbuch'),
      h('p', { class: 'muted' }, 'Your own tips, rules and examples. Notes you write on a card come back after you check that card. They sync with your progress.'),
      adder.el),
    h('section', { class: 'card notebook' },
      h('div', { class: 'row' }, search,
        h('span', { class: 'muted small' }, `${shown.length} of ${all.length}`)),
      tags.size || cards ? h('div', { class: 'note-tags' },
        h('button', { class: `chip small${nb.tag ? '' : ' on'}`, type: 'button', onclick: () => { nb.tag = null; renderNotebook(); } }, 'All'),
        cards ? h('button', { class: `chip small${nb.tag === '\0cards' ? ' on' : ''}`, type: 'button', 'aria-pressed': String(nb.tag === '\0cards'),
          onclick: () => { nb.tag = nb.tag === '\0cards' ? null : '\0cards'; renderNotebook(); } }, '🃏 Cards ', h('span', { class: 'muted' }, cards)) : null,
        [...tags].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([t, n]) => h('button', { class: `chip small${nb.tag === t ? ' on' : ''}`, type: 'button', 'aria-pressed': String(nb.tag === t),
          onclick: () => { nb.tag = nb.tag === t ? null : t; renderNotebook(); } }, `#${t} `, h('span', { class: 'muted' }, n)))) : null,
      listEl,
      all.length ? h('div', { class: 'row' },
        linked.length ? h('button', { class: 'btn', onclick: () => {
          const qs = shuffled(linked);
          beginSession({ sec: secOfQ(qs[0]), mode: 'practice', title: 'Notizbuch', queue: qs, total: qs.length });
        } }, `Practise these cards (${linked.length})`) : null,
        h('button', { class: 'btn', onclick: async () => {
          try { await navigator.clipboard.writeText(notesMarkdown(shown)); msg.textContent = 'Copied as Markdown.'; } catch { msg.textContent = 'Copy failed – use Download.'; }
        } }, 'Copy'),
        h('button', { class: 'btn', onclick: () => {
          const a = h('a', { href: URL.createObjectURL(new Blob([notesMarkdown(shown)], { type: 'text/markdown' })), download: `notizbuch-${today()}.md` });
          document.body.append(a); a.click(); a.remove();
        } }, 'Download .md'), msg) : null));
}
function noteItem(n) {
  const card = n.q ? findQuestion(n.q) : null;
  if (nb.editing === n.id) {
    const ed = noteEditor({ value: nb.editText || n.text,
      onSave: (text) => { putNote(editNote(n, text)); nb.editing = null; renderNotebook(); },
      onCancel: () => { nb.editing = null; renderNotebook(); } });
    ed.ta.addEventListener('input', () => { nb.editText = ed.ta.value; });
    requestAnimationFrame(() => ed.ta.focus());
    return h('article', { class: 'note' }, ed.el);
  }
  if (nb.carding === n.id) return h('article', { class: 'note' }, h('div', { class: 'note-text', lang: 'de' }, noteText(n.text)), cardEditor(n));
  const stale = n.card && noteTokens(n.text).join(' ') !== n.card.tokens.join(' ');
  return h('article', { class: 'note' },
    h('div', { class: 'note-text', lang: 'de' }, noteText(n.text)),
    n.card ? h('div', { class: 'card-badge small' }, `🃏 Card · ${n.card.section === 'vocab' ? 'Wortschatz' : 'Grammatik'} · ${cardState(n)}`,
      stale ? h('span', { class: 'muted' }, ' · made from an earlier version of this note') : null) : null,
    h('div', { class: 'note-meta muted small' },
      h('span', {}, new Date(n.t).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }), n.src && n.src !== 'Notizbuch' ? ` · ${n.src}` : ''),
      h('span', { class: 'note-actions' },
        card ? h('button', { class: 'btn tiny', type: 'button', title: 'Practise the card this note belongs to', onclick: () =>
          beginSession({ sec: secOfQ(card), mode: 'practice', title: 'Notizbuch', queue: [card], total: 1 }) }, 'Practise card') : null,
        h('button', { class: 'btn tiny', type: 'button', title: n.card ? 'Change which words are hidden' : 'Turn this note into a card for your reviews',
          onclick: () => { nb.carding = n.id; nb.cardSel = null; nb.cardOpt = null; nb.cardFresh = !!stale && confirm('The note changed since the card was made. Rebuild the card from the current note?'); renderNotebook(); } },
          n.card ? 'Edit card' : '🃏 Make card'),
        h('button', { class: 'btn tiny', type: 'button', onclick: () => { nb.editing = n.id; nb.editText = ''; renderNotebook(); } }, 'Edit'),
        h('button', { class: 'btn tiny ghost', type: 'button', onclick: () => {
          if (confirm('Delete this note?')) { putNote(deleteNote(n)); renderNotebook(); }
        } }, 'Delete'))));
}

/* ---------- keyboard ---------- */
document.addEventListener('keydown', (e) => {
  if (!current || e.target instanceof HTMLTextAreaElement) return;
  if ((e.key === 'n' || e.key === 'N') && !e.ctrlKey && !e.metaKey && !e.altKey && !(e.target instanceof HTMLInputElement) && current.openNote) {
    e.preventDefault(); return current.openNote();
  }
  const onButton = e.target instanceof HTMLButtonElement && !e.target.classList.contains('option');
  if (current.phase === 'answer' && current.pick && /^[1-9]$/.test(e.key) && !(e.target instanceof HTMLInputElement)) {
    e.preventDefault(); current.pick(Number(e.key) - 1);
  } else if (current.phase === 'answer' && e.key === 'Enter' && !onButton) {
    e.preventDefault();
    if (e.target.classList?.contains('option') && current.enterOn?.(e.target)) return;
    current.doCheck();
  } else if (current.phase === 'rate') {
    const r = RATINGS.find((x) => x.key === e.key);
    if (r) { e.preventDefault(); rate(current.q, current.unit, r.value, current.result); }
    else if (e.key === 'Enter' && !onButton) { e.preventDefault(); rate(current.q, current.unit, current.suggested, current.result); }
  } else if (current.phase === 'next' && e.key === 'Enter' && !onButton) {
    e.preventDefault(); finishPractice(current.q, current.result);
  }
});
document.getElementById('home-link').addEventListener('click', () => go(''));
document.querySelector('[data-nav=""]').addEventListener('click', (e) => { e.preventDefault(); go(''); });
// Bottom navigation: marks the section you are in (sessions hide the bar, see styles.css).
function markNav() {
  const h0 = location.hash.split('/')[0];
  for (const a of document.querySelectorAll('[data-nav]')) {
    if (a.dataset.nav === h0) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  }
}
const NAV_ICONS = { '': 'home', '#grammatik': 'grammar', '#wortschatz': 'vocab', '#dialoge': 'dialogue', '#notizen': 'notebook' };
for (const a of document.querySelectorAll('[data-nav]')) a.insertAdjacentHTML('afterbegin', icon(NAV_ICONS[a.dataset.nav], { size: 20 }));
addEventListener('hashchange', markNav); addEventListener('popstate', markNav); markNav();
// Light/dark switch: stored per device (not in the synced store); without a choice the system setting applies.
const THEME_KEY = 'grammatik-trainer.theme';
const themeBtn = document.getElementById('theme-switch');
const isDark = () => (document.documentElement.dataset.theme || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')) === 'dark';
const showTheme = () => themeBtn.setAttribute('aria-checked', String(isDark()));
themeBtn.addEventListener('click', () => {
  const next = isDark() ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  try { localStorage.setItem(THEME_KEY, next); } catch { /* ignore */ }
  showTheme();
});
matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', showTheme);
showTheme();

/* ---------- boot ---------- */
async function loadJson(path) {
  const res = await fetch(path, { cache: 'no-cache' });
  if (!res.ok) throw Object.assign(new Error(`${path}: HTTP ${res.status}`), { status: res.status });
  try { return await res.json(); } catch (e) { throw new Error(`${path} is not valid JSON (${e.message})`); }
}
// A content source is the public data/ folder or the private repository; both have the same layout:
// lessons.json, lessons/*.json, vocab.json, vocab/*.json, rules.json.
async function loadSource(read, isPrivate) {
  const tag = isPrivate ? ' (private)' : '';
  const manifest = await read('lessons.json').catch((err) => {
    if (err.status === 404 && isPrivate) return [];
    if (!isPrivate) throw err;
    warnings.push(`lessons.json${tag}: ${err.message}`); return [];
  });
  const lessonIds = new Set(lessons.map((l) => l.id));
  for (const l of manifest) {
    if (lessonIds.has(l.id)) { warnings.push(`Lesson id "${l.id}"${tag} is already used by another lesson – skipped. Give it a different id.`); continue; }
    try {
      const list = await read(l.file);
      (sectionOf(l, Array.isArray(list) ? list[0] : null) === 'vocab' ? vocabWarnings : warnings).push(...validateLesson(list, l.id));
      const qs = usableQuestions(list, l.id).map((q) => fromManifest(l, q));
      qs.forEach((q) => sectionOfKey.set(q.key, q.section));
      questions.push(...qs);
      for (const section of new Set(qs.map((q) => q.section))) {
        lessons.push({ id: l.id, title: l.title || l.id, section, private: isPrivate, count: qs.filter((q) => q.section === section).length });
      }
    } catch (err) { warnings.push(`Lesson "${l.id}"${tag} could not be loaded: ${err.message}`); }
  }
  Object.assign(ruleLabels, await read('rules.json').catch(() => ({})));
  const rm = await read('roadmap.json').catch((err) => {
    if (err.status !== 404) warnings.push(`roadmap.json${tag}: ${err.message}`);
    return null;
  });
  if (rm) { const w = validateRoadmap(rm); warnings.push(...w); if (!w.length) roadmap = rm; }
  const vocabManifest = await read('vocab.json').catch((err) => {
    if (err.status !== 404) vocabWarnings.push(`vocab.json${tag}: ${err.message}`);
    return [];
  });
  const deckIds = new Set(decks.map((d) => d.id));
  for (const d of vocabManifest) {
    if (deckIds.has(d.id)) { vocabWarnings.push(`Deck id "${d.id}"${tag} is already used – skipped.`); continue; }
    try {
      const list = await read(d.file);
      vocabWarnings.push(...validateDeck(list, d.id));
      const ws = usableWords(list, d.id);
      words.push(...ws);
      decks.push({ id: d.id, title: d.title || d.id, private: isPrivate, count: ws.length });
    } catch (err) { vocabWarnings.push(`Deck "${d.id}"${tag} could not be loaded: ${err.message}`); }
  }
  const dlgManifest = await read('dialogues.json').catch((err) => {
    if (err.status !== 404) dialogueWarnings.push(`dialogues.json${tag}: ${err.message}`);
    return [];
  });
  for (const m of dlgManifest) {
    if (dialogues.some((d) => d.id === m.id)) { dialogueWarnings.push(`Dialogue id "${m.id}"${tag} is already used – skipped.`); continue; }
    try {
      const d = await read(m.file);
      const w = validateDialogue(d, m.id);
      dialogueWarnings.push(...w);
      if (!w.length) dialogues.push({ ...d, id: m.id, title: m.title || d.title || m.id, category: m.category || 'General', private: isPrivate });
      else dialogueWarnings.push(`Dialogue "${m.id}"${tag} was skipped until these issues are fixed.`);
    } catch (err) { dialogueWarnings.push(`Dialogue "${m.id}"${tag} could not be loaded: ${err.message}`); }
  }
}
const readPublic = (path) => loadJson(`data/${path}`);

async function boot() {
  store = loadStore();
  makeScheduler();
  try { await loadSource(readPublic, false); } catch (err) {
    put(app, h('section', { class: 'card' },
      h('h2', {}, 'Could not load lessons'),
      h('p', {}, err.message),
      h('p', { class: 'muted' }, 'If you opened index.html by double-clicking, start a local server instead ("python3 -m http.server" in this folder) and open http://localhost:8000.')));
    return;
  }
  if (privateState.repo && privateState.token) {
    const before = questions.length + words.length;
    try {
      await loadSource(readPrivate, true);
      privateStatus = { text: `Loaded ${questions.length + words.length - before} exercise(s)/word(s) from ${privateState.repo}.`, error: false };
    } catch (err) { privateStatus = { text: `Could not load private lessons: ${err.message}`, error: true }; }
  }
  units = buildUnits(questions.filter((q) => q.section === 'grammar' && !q.own));
  for (const u of units) {
    const id = u.questions[0].lesson;
    if (!unitsByLesson.has(id)) unitsByLesson.set(id, []);
    unitsByLesson.get(id).push(u);
  }
  vocabExUnits = buildUnits(questions.filter((q) => q.section === 'vocab' && !q.own), Infinity);
  for (const u of vocabExUnits) {
    const id = u.questions[0].lesson;
    if (!unitsByLesson.has(id)) unitsByLesson.set(id, []);
    unitsByLesson.get(id).push(u);
  }
  for (const sid of Object.keys(roadNodes)) roadNodes[sid] = roadmap ? roadmapNodes(roadmap, ROAD_SEC[sid]) : [];
  wordUnits = buildWordUnits(words);
  if (!ruleLabels[OWN_RULE]) ruleLabels[OWN_RULE] = 'Meine Karten';
  rebuildOwnCards();
  dlg = initDialogues({
    h, put, add, md, textWithBreaks, textInput, umlautKeys, Rating, createEmptyCard, formatInterval, RATINGS, MAX_LOGS, app, meta, go,
    getStore: () => store, save, getScheduler: () => scheduler, trimLogs, takeStudyTime,
    dialogues: () => dialogues, warnings: () => dialogueWarnings,
    view: () => view, setView: (v) => { view = v; session = null; current = null; },
    isOpen: (id) => openPanels.has(id), setOpen: (id, open) => (open ? openPanels.add(id) : openPanels.delete(id)),
  });
  booted = true;
  clockTick(); setInterval(clockTick, 1000);
  checkAchievements();
  goalMetBefore = streakInfo(dailyActivity(store), goal(), today()).todayMet;
  save({ sync: false });
  route(); // also syncs
}
boot();
