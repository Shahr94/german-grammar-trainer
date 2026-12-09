// Pure logic shared by the app and the tests (no DOM, no network).

export const TYPES = {
  dynamic_cloze: 'Fill in the gaps',
  micro_translation: 'Translate / rewrite',
  syntax_sorting: 'Build the sentence',
  error_correction: 'Find the mistake',
  choice: 'Choose',
};

// A rule with at least this many questions (as their first target_rule) gets ONE FSRS card,
// and each review picks a different question for it. Smaller rules: one card per question.
export const RULE_CARD_MIN = 5;
export const MAX_LOGS = 20000;

/* ---------- answer checking ---------- */
// Capitalisation, punctuation, hyphens, spacing and ß/ss don't count.
export function canon(s = '') {
  return String(s).normalize('NFC').toLowerCase()
    .replace(/ß/g, 'ss')
    .replace(/[-‐‑–—]/g, '')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
export function matches(input, answers) {
  const a = canon(input);
  return a !== '' && answers.filter(Boolean).some((ans) => canon(ans) === a);
}
export const stripPunct = (s) => s.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
export function findSpan(tokens, target) {
  const words = target.trim().split(/\s+/);
  const t = canon(words.join(' '));
  for (let i = 0; i + words.length <= tokens.length; i++) {
    if (canon(tokens.slice(i, i + words.length).join(' ')) === t) return i;
  }
  return -1;
}

// Word-by-word comparison of an answer with the closest accepted answer, for long rewrites.
// Words are compared leniently (see canon). Returns { ops: [{ op: 'same'|'del'|'add', w }], answer }.
export function wordDiff(input, answers) {
  const words = (s) => String(s).trim().split(/\s+/).filter((w) => canon(w) !== '' || w === '');
  const a = words(input);
  let best = null;
  for (const ans of answers.filter(Boolean)) {
    const b = words(ans);
    const ca = a.map(canon), cb = b.map(canon);
    const L = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0));
    for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) {
      L[i][j] = ca[i] === cb[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
    }
    const ops = [];
    let i = 0, j = 0;
    while (i < a.length || j < b.length) {
      if (i < a.length && j < b.length && ca[i] === cb[j]) { ops.push({ op: 'same', w: b[j] }); i++; j++; }
      else if (j < b.length && (i >= a.length || L[i][j + 1] >= L[i + 1][j])) ops.push({ op: 'add', w: b[j++] });
      else ops.push({ op: 'del', w: a[i++] });
    }
    const cost = ops.filter((o) => o.op !== 'same').length;
    if (!best || cost < best.cost) best = { cost, ops, answer: ans };
  }
  return best ? { ops: best.ops, answer: best.answer } : { ops: [], answer: '' };
}

/* ---------- content ---------- */
export function validateLesson(list, lessonId) {
  const w = [];
  if (!Array.isArray(list)) return [`${lessonId}: file is not a JSON array.`];
  const ids = new Set();
  list.forEach((q, i) => {
    const id = `${lessonId}/${q?.question_id || `#${i}`}`;
    if (!q?.question_id) { w.push(`${id}: missing question_id (skipped).`); return; }
    if (ids.has(q.question_id)) w.push(`${id}: duplicate question_id in this lesson (later one skipped).`);
    ids.add(q.question_id);
    if (!TYPES[q.type]) { w.push(`${id}: unknown type "${q.type}" (skipped).`); return; }
    if (!Array.isArray(q.target_rules) || !q.target_rules.length) w.push(`${id}: no target_rules.`);
    const c = q.content || {};
    try {
      if (q.type === 'dynamic_cloze') {
        const inSentence = (c.base_sentence.match(/\{\d+\}/g) || []).sort().join();
        const defined = c.interactions.map((x) => x.placeholder_id).sort().join();
        if (inSentence !== defined) w.push(`${id}: gaps in sentence (${inSentence}) don't match interactions (${defined}).`);
        c.interactions.forEach((x) => { if (!x.correct_answer) w.push(`${id}: gap ${x.placeholder_id} has no correct_answer.`); });
      } else if (q.type === 'syntax_sorting') {
        if ([...c.shuffled_chunks].sort().join('|') !== [...c.correct_order].sort().join('|')) w.push(`${id}: shuffled_chunks and correct_order contain different pieces.`);
      } else if (q.type === 'error_correction') {
        if (findSpan(c.flawed_sentence.split(/\s+/), c.target_error) < 0) w.push(`${id}: target_error "${c.target_error}" not found in flawed_sentence.`);
        if (!c.correct_replacement) w.push(`${id}: no correct_replacement.`);
      } else if (q.type === 'choice') {
        if (!Array.isArray(c.options) || c.options.length < 2) w.push(`${id}: a choice needs at least two options.`);
        const right = c.correct_options || [];
        if (!right.length) w.push(`${id}: no correct_options.`);
        right.forEach((o) => { if (!c.options.includes(o)) w.push(`${id}: correct option "${o}" is not one of the options.`); });
        if (!c.multiple && right.length > 1) w.push(`${id}: several correct_options but "multiple" is not set.`);
      } else if (q.type === 'micro_translation') {
        if (!c.correct_translation) w.push(`${id}: no correct_translation.`);
        if (!String(c.surrounding_context || '').includes('[ ... ]')) w.push(`${id}: surrounding_context has no "[ ... ]" slot.`);
      }
    } catch (e) {
      w.push(`${id}: malformed content (${e.message}) – skipped.`);
      q.__broken = true;
    }
  });
  return w;
}
export function usableQuestions(list, lessonId) {
  const seen = new Set();
  return (Array.isArray(list) ? list : []).filter((q) => {
    if (!q?.question_id || !TYPES[q.type] || q.__broken || seen.has(q.question_id)) return false;
    seen.add(q.question_id);
    return true;
  }).map((q) => ({ ...q, key: `${lessonId}/${q.question_id}`, lesson: lessonId, target_rules: q.target_rules || [] }));
}

// Scheduling units: 'r:<rule>' for big rules, 'q:<lesson>/<id>' otherwise. Order follows the content order.
// Exercises of a lesson with "cards": "exercise" in its manifest entry (q.ownCard) always get their own card.
export function buildUnits(questions, min = RULE_CARD_MIN) {
  const groups = new Map();
  questions.forEach((q, i) => {
    const p = q.ownCard ? `\0${q.key}` : q.target_rules[0] || '';
    if (!groups.has(p)) groups.set(p, []);
    groups.get(p).push({ q, i });
  });
  const units = [];
  for (const [rule, items] of groups) {
    if (rule && !rule.startsWith('\0') && items.length >= min) units.push({ key: `r:${rule}`, kind: 'rule', rule, questions: items.map((x) => x.q), order: items[0].i });
    else for (const { q, i } of items) units.push({ key: `q:${q.key}`, kind: 'q', rule: q.target_rules[0], questions: [q], order: i });
  }
  return units.sort((a, b) => a.order - b.order);
}

// Which part of the app an exercise belongs to: "section": "wortschatz" on the lesson in
// data/lessons.json, or "category": "wortschatz" on the exercise, puts it under Wortschatz.
// Fields a lesson's manifest entry passes on to its exercises.
export const fromManifest = (lesson, q) => ({ ...q, section: sectionOf(lesson, q), ...(lesson.cards === 'exercise' ? { ownCard: true } : {}) });
export const sectionOf = (lesson, q) => ((lesson?.section || q?.category) === 'wortschatz' ? 'vocab' : 'grammar');

/* ---------- vocabulary ---------- */
// A deck is a JSON array of words: { word_id, german, english, plural?, word_type?, example?,
// example_translation?, notes?, accepted_answers? }. Each word is one FSRS card: 'w:<deck>/<word_id>'.
export function validateDeck(list, deckId) {
  if (!Array.isArray(list)) return [`${deckId}: file is not a JSON array.`];
  const w = [];
  const ids = new Set();
  list.forEach((x, i) => {
    const id = `${deckId}/${x?.word_id || `#${i}`}`;
    if (!x?.word_id) { w.push(`${id}: missing word_id (skipped).`); return; }
    if (ids.has(x.word_id)) w.push(`${id}: duplicate word_id in this deck (later one skipped).`);
    ids.add(x.word_id);
    if (!x.german || !x.english) w.push(`${id}: needs both "german" and "english" (skipped).`);
  });
  return w;
}
export function usableWords(list, deckId) {
  const seen = new Set();
  return (Array.isArray(list) ? list : []).filter((x) => {
    if (!x?.word_id || !x.german || !x.english || seen.has(x.word_id)) return false;
    seen.add(x.word_id);
    return true;
  }).map((x) => ({ key: `${deckId}/${x.word_id}`, lesson: `vocab:${deckId}`, deck: deckId, type: 'vocab', section: 'vocab', target_rules: [], word: x }));
}
export const buildWordUnits = (words) => words.map((q, i) => ({ key: `w:${q.key}`, kind: 'word', questions: [q], order: i }));

// "(...)" marks an optional part: "sich entscheiden (für)" accepts both forms.
export function answerVariants(s = '') {
  return [...new Set([s.replace(/[()]/g, ''), s.replace(/\([^)]*\)/g, ' ')].map(canon).filter(Boolean))];
}
const splitArticle = (c) => { const m = c.match(/^(der|die|das) (.+)$/); return m ? { article: m[1], rest: m[2] } : { article: null, rest: c }; };
// Returns { correct } and, for a noun with the right word but a wrong/missing article, { article: 'wrong'|'missing', expected }.
export function checkWord(input, word) {
  const a = canon(input);
  if (!a) return { correct: false };
  const answers = [word.german, ...(word.accepted_answers || [])].flatMap(answerVariants);
  if (answers.includes(a)) return { correct: true };
  const given = splitArticle(a);
  for (const ans of answers) {
    const exp = splitArticle(ans);
    if (exp.article && exp.rest === given.rest) return { correct: false, article: given.article ? 'wrong' : 'missing', expected: exp.article };
  }
  return { correct: false };
}

/* ---------- progress store ---------- */
export function defaultStore() {
  return {
    version: 2, cards: {}, logs: [], newByDay: {}, lastShown: {},
    lineSteps: {}, // dialogue lines still being learned: 'd:<dialogue>/<lineId>' → { s: step 0–3, t: ms }
    settings: { newPerDay: 10, newWordsPerDay: 15, retention: 0.9, disabledLessons: [] }, settingsUpdatedAt: 0,
  };
}
export function normalizeStore(s, legacyLessonId = 'passiv-ersatz') {
  const d = defaultStore();
  if (!s || typeof s !== 'object' || typeof s.cards !== 'object') return d;
  if (!s.version || s.version < 2) { // v1: cards keyed by bare question_id
    const cards = {};
    for (const [k, c] of Object.entries(s.cards)) cards[`q:${legacyLessonId}/${k}`] = c;
    const logs = (s.logs || []).map((l) => ({ ...l, unit: `q:${legacyLessonId}/${l.id}`, q: `${legacyLessonId}/${l.id}` }));
    s = { ...s, version: 2, cards, logs };
  }
  return { ...d, ...s, settings: { ...d.settings, ...(s.settings || {}) } };
}
const reviewTime = (c) => (c?.last_review ? new Date(c.last_review).getTime() : 0);
// Combine progress from two devices without losing reviews from either.
export function mergeStores(a, b) {
  a = normalizeStore(a); b = normalizeStore(b);
  const out = defaultStore();
  for (const k of new Set([...Object.keys(a.cards), ...Object.keys(b.cards)])) {
    const ca = a.cards[k], cb = b.cards[k];
    out.cards[k] = !cb ? ca : !ca ? cb : (reviewTime(cb) > reviewTime(ca) ? cb : ca);
  }
  const logs = new Map();
  for (const l of [...a.logs, ...b.logs]) logs.set(`${l.t}|${l.q}`, l);
  out.logs = [...logs.values()].sort((x, y) => (x.t < y.t ? -1 : x.t > y.t ? 1 : 0)).slice(-MAX_LOGS);
  for (const src of [a, b]) {
    for (const [d, n] of Object.entries(src.newByDay)) out.newByDay[d] = Math.max(out.newByDay[d] || 0, n);
    for (const [k, t] of Object.entries(src.lastShown)) out.lastShown[k] = Math.max(out.lastShown[k] || 0, t);
    for (const [k, v] of Object.entries(src.lineSteps || {})) if (!out.lineSteps[k] || v.t > out.lineSteps[k].t) out.lineSteps[k] = v;
  }
  const newer = (b.settingsUpdatedAt || 0) > (a.settingsUpdatedAt || 0) ? b : a;
  out.settings = { ...newer.settings };
  out.settingsUpdatedAt = Math.max(a.settingsUpdatedAt || 0, b.settingsUpdatedAt || 0);
  for (const k of Object.keys(out.lineSteps)) if (out.cards[k]) delete out.lineSteps[k]; // learned on either device
  return out;
}

/* ---------- dialogues ---------- */
// A dialogue file is an object: { situation?, roles: { A: 'Name', B: 'Name' }, lines: [{ id, role, text, accepted?, en?, note? }],
// variants?: [{ id, direction, lines: { <lineId>: 'new text' | { text, accepted?, hint? } } }] }.
// Cards: 'd:<dialogue>/<lineId>' per line, 'D:<dialogue>/<role>' for a full run in one role.
export function validateDialogue(d, id) {
  if (!d || typeof d !== 'object' || Array.isArray(d)) return [`${id}: file is not a JSON object.`];
  const w = [];
  const roles = d.roles && typeof d.roles === 'object' ? Object.keys(d.roles) : [];
  if (roles.length < 2) w.push(`${id}: needs at least two roles.`);
  if (!Array.isArray(d.lines) || d.lines.length < 2) return [...w, `${id}: needs at least two lines.`];
  const ids = new Set();
  d.lines.forEach((l, i) => {
    const lid = `${id}/${l?.id ?? `#${i}`}`;
    if (l?.id == null || l.id === '') w.push(`${lid}: missing id.`);
    else if (ids.has(String(l.id))) w.push(`${lid}: duplicate line id.`);
    ids.add(String(l?.id));
    if (!roles.includes(l?.role)) w.push(`${lid}: role "${l?.role}" is not one of ${roles.join(', ')}.`);
    if (!l?.text) w.push(`${lid}: no text.`);
  });
  roles.forEach((r) => { if (!d.lines.some((l) => l.role === r)) w.push(`${id}: role ${r} has no lines.`); });
  if (d.task != null && typeof d.task !== 'string') w.push(`${id}: "task" must be a string.`);
  if (d.points != null && !(Array.isArray(d.points) && d.points.every((p) => typeof p === 'string'))) w.push(`${id}: "points" must be a list of strings.`);
  const vids = new Set();
  (d.variants || []).forEach((v, i) => {
    const vid = `${id}/variant ${v?.id ?? `#${i}`}`;
    if (!v?.id || vids.has(v.id)) w.push(`${vid}: missing or duplicate id.`);
    vids.add(v?.id);
    if (!v?.direction) w.push(`${vid}: no direction (what has changed).`);
    Object.entries(v?.lines || {}).forEach(([k, x]) => {
      if (!ids.has(k)) w.push(`${vid}: line "${k}" does not exist.`);
      if (!(typeof x === 'string' ? x : x?.text)) w.push(`${vid}: line "${k}" has no text.`);
    });
  });
  return w;
}
// The dialogue's lines with a variant's changes applied: [{ id, role, text, accepted, en, note, hint, changed }].
export function dialogueLines(d, variantId = null) {
  const v = variantId ? (d.variants || []).find((x) => x.id === variantId) : null;
  return d.lines.map((l) => {
    const o = v?.lines?.[String(l.id)];
    const ch = o == null ? null : typeof o === 'string' ? { text: o } : o;
    return { ...l, id: String(l.id), accepted: ch ? ch.accepted || [] : l.accepted || [], text: ch ? ch.text : l.text,
      hint: ch?.hint || null, changed: !!ch, en: ch ? null : l.en };
  });
}
// Cue-ladder masks. Step 1: first letters ("I w g s u 7 U g."). Step 2: about half the words hidden.
const lineTokens = (text) => text.trim().split(/\s+/);
export function firstLetters(text) {
  return lineTokens(text).map((t) => {
    const m = t.match(/^([^\p{L}\p{N}]*)([\p{L}\p{N}][\p{L}\p{N}'’-]*)(.*)$/u);
    if (!m) return t;
    return m[1] + (/^\p{N}+$/u.test(m[2]) ? m[2] : m[2][0]) + m[3];
  }).join(' ');
}
export function halfHidden(text, seed = '') {
  const toks = lineTokens(text);
  let hash = 0;
  for (const c of seed) hash = (hash * 31 + c.charCodeAt(0)) >>> 0;
  const hide = toks.map((_, i) => (i + hash) % 2 === 0); // every other word; the seed picks which half
  return toks.map((t, i) => {
    if (!hide[i]) return t;
    const m = t.match(/^([^\p{L}\p{N}]*)(.*?)([^\p{L}\p{N}]*)$/u);
    return m[1] + '_'.repeat(Math.max(2, m[2].length)) + m[3];
  }).join(' ');
}
