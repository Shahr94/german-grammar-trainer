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

// ---------- "nearly right": small slips outside what the exercise tests ----------
// A word the answer shares with the source sentence was only copied, so a typo in it isn't grammar.
// Words that are new in the answer (the ones the learner had to form) must match exactly.
const VOWEL = /[aeiouyäöü]/;
const umlautSpelling = (w) => w.replace(/ae/g, 'ä').replace(/oe/g, 'ö').replace(/ue/g, 'ü');
// One slip of the keyboard in a longer word: two neighbouring letters swapped (not two vowels, so
// ei/ie stays strict, and not the final two letters), a letter missing or added (not ä/ö/ü), or one
// consonant for another. The last two letters (the ending) and the vowels (Ablaut, umlaut) are
// otherwise never forgiven. ae/oe/ue typed for ä/ö/ü counts as a slip too.
export function isTypo(given, expected) {
  if (given === expected) return false;
  if (umlautSpelling(given) === expected) return true;
  if (expected.length < 5 || Math.abs(given.length - expected.length) > 1) return false;
  let i = 0;
  while (i < given.length && i < expected.length && given[i] === expected[i]) i++;
  if (given.length === expected.length && given[i] === expected[i + 1] && given[i + 1] === expected[i]
    && given.slice(i + 2) === expected.slice(i + 2)) {
    return i <= expected.length - 3 && !(VOWEL.test(given[i]) && VOWEL.test(given[i + 1]));
  }
  if (given.slice(-2) !== expected.slice(-2)) return false;
  if (given.length === expected.length) {
    return given.slice(i + 1) === expected.slice(i + 1) && !VOWEL.test(given[i]) && !VOWEL.test(expected[i]);
  }
  const [long, short] = given.length > expected.length ? [given, expected] : [expected, given];
  return long.slice(i + 1) === short.slice(i) && !/[äöü]/.test(long[i]);
}
// Rules about word order keep the order strict (also content.strict_order: true).
export const ORDER_RULE = /stellung|satzbau|mittelfeld|position|reihenfolge|wortfolge/;
// verdict: 'correct' | 'near' | 'wrong'. For 'near', slips lists { i, given, expected, kind: 'typo'|'order' }
// with i the word index in answer (the accepted answer it was compared with).
export function gradeAnswer(input, answers, { source = '', strictOrder = false, allowTranslation = true } = {}) {
  answers = answers.filter(Boolean);
  if (matches(input, answers)) return { verdict: 'correct' };
  const words = (s) => canon(s).split(' ').filter(Boolean);
  const a = words(input);
  const srcWords = words(source);
  const src = new Set(srcWords);
  const srcPairs = new Set(srcWords.slice(1).map((w, k) => `${srcWords[k]} ${w}`));
  let best = null;
  for (const ans of answers) {
    const b = words(ans);
    if (b.length !== a.length || b.length < 3) continue;
    // Mostly new words: a translation, not a rewrite. Then nothing is "copied"; typos are still
    // forgiven (the typo rule protects endings and vowels), but the word order is not.
    const translation = b.filter((w) => src.has(w)).length < 0.3 * b.length;
    if (translation && !allowTranslation) continue;
    const focus = b.map((w) => !translation && !src.has(w));
    const maxTypos = Math.min(2, Math.ceil(b.length / 4));
    const tries = [[a, null]];
    if (!translation && !strictOrder && b.length >= 4) {
      for (let k = 0; k + 1 < a.length; k++) {
        // Only a pair copied as it stands from the source: moving a changed or verb word is grammar.
        if (a[k] === a[k + 1] || focus[k] || focus[k + 1] || !srcPairs.has(`${a[k + 1]} ${a[k]}`)) continue;
        const p = a.slice(); [p[k], p[k + 1]] = [p[k + 1], p[k]];
        tries.push([p, k]);
      }
    }
    for (const [p, k] of tries) {
      const slips = k === null ? [] : [{ i: k, given: `${a[k]} ${a[k + 1]}`, expected: `${b[k]} ${b[k + 1]}`, kind: 'order' }];
      let ok = true, typos = 0;
      for (let i = 0; i < b.length && ok; i++) {
        if (p[i] === b[i]) continue;
        if ((!focus[i] || umlautSpelling(p[i]) === b[i]) && isTypo(p[i], b[i]) && ++typos <= maxTypos) slips.push({ i, given: p[i], expected: b[i], kind: 'typo' });
        else ok = false;
      }
      if (ok && slips.length && (!best || slips.length < best.slips.length)) best = { verdict: 'near', slips, answer: ans };
    }
  }
  return best || { verdict: 'wrong' };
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
    xpDays: {},    // totals for days whose logs were trimmed: 'YYYY-MM-DD' → { xp, n, ok }
    badges: {},    // earned for good: badge id (also 'node:<id>', 'level:<id>') → ISO date
    notes: {},     // notebook: id → { id, text, t: created ISO, u: last change ms, q?: question key, src?: where it was written, del?: true }
    settings: { newPerDay: 10, newWordsPerDay: 15, retention: 0.9, disabledLessons: [], dailyGoal: 50, unlocked: [] }, settingsUpdatedAt: 0,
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
  for (const src of [a, b]) {
    for (const [d, v] of Object.entries(src.xpDays || {})) if (!out.xpDays[d] || v.n > out.xpDays[d].n) out.xpDays[d] = v;
    for (const [k, t] of Object.entries(src.badges || {})) if (!out.badges[k] || t < out.badges[k]) out.badges[k] = t;
    for (const [d, n] of Object.entries(src.newByDay)) out.newByDay[d] = Math.max(out.newByDay[d] || 0, n);
    for (const [k, t] of Object.entries(src.lastShown)) out.lastShown[k] = Math.max(out.lastShown[k] || 0, t);
    for (const [k, v] of Object.entries(src.lineSteps || {})) if (!out.lineSteps[k] || v.t > out.lineSteps[k].t) out.lineSteps[k] = v;
    for (const [k, v] of Object.entries(src.notes || {})) if (!out.notes[k] || (v.u || 0) > (out.notes[k].u || 0)) out.notes[k] = v;
  }
  out.logs = [...logs.values()].filter((l) => !out.xpDays[localDay(l.t)]).sort((x, y) => (x.t < y.t ? -1 : x.t > y.t ? 1 : 0));
  trimLogs(out);
  const newer = (b.settingsUpdatedAt || 0) > (a.settingsUpdatedAt || 0) ? b : a;
  out.settings = { ...newer.settings };
  out.settingsUpdatedAt = Math.max(a.settingsUpdatedAt || 0, b.settingsUpdatedAt || 0);
  for (const k of Object.keys(out.lineSteps)) if (out.cards[k]) delete out.lineSteps[k]; // learned on either device
  return out;
}

/* ---------- notebook ---------- */
// Personal notes, synced with the progress. Each edit bumps `u`, so the newer version wins when two devices
// merge; a deleted note stays as an empty tombstone ({ del: true }) so a sync can't bring it back.
export const NOTE_MAX = 5000;
export function noteTags(text = '') {
  return [...new Set([...text.matchAll(/(^|\s)#([\p{L}\p{N}_-]+)/gu)].map((m) => m[2].toLowerCase()))];
}
export function liveNotes(store) {
  return Object.values(store.notes || {}).filter((n) => !n.del).sort((a, b) => (a.t < b.t ? 1 : a.t > b.t ? -1 : 0));
}
export function makeNote(text, extra = {}, now = Date.now(), rand = Math.random) {
  const id = `n${now.toString(36)}${Math.floor(rand() * 1e6).toString(36)}`;
  return { id, text: String(text).trim().slice(0, NOTE_MAX), t: new Date(now).toISOString(), u: now, ...extra };
}
export const editNote = (n, text, now = Date.now()) => ({ ...n, text: String(text).trim().slice(0, NOTE_MAX), u: Math.max(now, (n.u || 0) + 1) });
export const deleteNote = (n, now = Date.now()) => ({ id: n.id, t: n.t, u: Math.max(now, (n.u || 0) + 1), del: true });
export function notesMarkdown(notes) {
  return notes.map((n) => `## ${n.t.slice(0, 10)}${n.src ? ` · ${n.src}` : ''}\n\n${n.text}\n`).join('\n');
}

// A note can become a cloze card: note.card = { tokens, gaps: [[from, to], …], section: 'grammar' | 'vocab', hint, u? }.
// The card keeps its own copy of the words (tokens), so editing the note later doesn't break it.
export const OWN_RULE = 'own-cards';
export const GAP_MAX_WORDS = 4;
const LETTER = /[\p{L}\p{N}]/u;
export const selectable = (tok) => tok !== '|' && LETTER.test(tok);
export function noteTokens(text = '') {
  const lines = text.split('\n').map((l) => l.split(/\s+/).filter((w) => w && !/^#[\p{L}\p{N}_-]+$/u.test(w))).filter((l) => l.length);
  return lines.flatMap((l, i) => (i ? ['|', ...l] : l));
}
// Selected token indexes → gaps: runs of neighbouring selected words on one line.
export function gapsFromSelection(tokens, selected) {
  const gaps = [];
  const sel = [...selected].filter((i) => selectable(tokens[i] || '')).sort((a, b) => a - b);
  for (const i of sel) {
    const last = gaps[gaps.length - 1];
    if (last && last[1] === i - 1) last[1] = i; else gaps.push([i, i]);
  }
  return gaps;
}
export function cardQuestion(note) {
  const c = note?.card;
  if (!c || note.del || !Array.isArray(c.tokens) || !c.gaps?.length) return null;
  const t = c.tokens;
  const parts = [];
  const interactions = [];
  let i = 0;
  for (const [a, b] of [...c.gaps].sort((x, y) => x[0] - y[0])) {
    if (a < i || b < a || b >= t.length) return null;
    parts.push(...t.slice(i, a));
    const lead = t[a].match(/^[^\p{L}\p{N}]*/u)[0];
    const trail = t[b].match(/[^\p{L}\p{N}]*$/u)[0];
    const words = t.slice(a, b + 1).join(' ');
    const answer = words.slice(lead.length, words.length - trail.length);
    const k = interactions.length + 1;
    interactions.push({ placeholder_id: `{${k}}`, correct_answer: answer, rule_trigger: OWN_RULE,
      ...(c.hint ? { hint: answer.split(' ').map((w) => `${w.match(LETTER)?.[0] || w[0]}…`).join(' ') } : {}) });
    parts.push(`${lead}{${k}}${trail}`);
    i = b + 1;
  }
  parts.push(...t.slice(i));
  return {
    key: `note/${note.id}`, lesson: 'notes', question_id: note.id, own: true, ownCard: true, noteId: note.id,
    section: c.section === 'vocab' ? 'vocab' : 'grammar', type: 'dynamic_cloze', difficulty_level: '',
    target_rules: [OWN_RULE], topic: 'Meine Karten', explanation_markdown: '',
    content: { instruction: 'Your own card. Fill in the gap.', base_sentence: parts.join(' '), interactions },
  };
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

/* ---------- gamification ---------- */
// Everything here is worked out from the synced progress (logs, cards, badges), so it is the same on every device.
export const XP = { right: 10, wrong: 4, practiceRight: 5, practiceWrong: 2, node: 50, level: 300 };
export const xpOfLog = (l) => (l.practice ? (l.correct ? XP.practiceRight : XP.practiceWrong) : (l.correct ? XP.right : XP.wrong));
export const localDay = (t) => new Date(t).toLocaleDateString('sv-SE');
const shiftDay = (d, n) => { const x = new Date(`${d}T12:00:00`); x.setDate(x.getDate() + n); return x.toLocaleDateString('sv-SE'); };

// Keep at most `max` logs. Whole days are dropped from the oldest end and their totals kept in xpDays,
// so XP and streaks survive the trimming.
export function trimLogs(store, max = MAX_LOGS) {
  if (store.logs.length <= max) return store;
  const cut = localDay(store.logs[store.logs.length - max - 1].t);
  const keep = [];
  store.xpDays = store.xpDays || {};
  for (const l of store.logs) {
    const d = localDay(l.t);
    if (d > cut) { keep.push(l); continue; }
    const o = store.xpDays[d] || (store.xpDays[d] = { xp: 0, n: 0, ok: 0 });
    o.xp += xpOfLog(l); o.n++; if (l.correct) o.ok++;
    if (l.kind === 'dialogue') o.dlg = (o.dlg || 0) + 1;
    if (l.ms) o.ms = (o.ms || 0) + l.ms;
  }
  store.logs = keep;
  return store;
}
// Per day: { xp, n (answers), ok (right answers), dlg (dialogue answers), ms (study time) }.
// Study time is stored on each answer (log.ms: active time since the previous answer), so it syncs
// with the logs and every device shows the same total.
export function dailyActivity(store) {
  const out = {};
  for (const [d, v] of Object.entries(store.xpDays || {})) out[d] = { dlg: 0, ms: 0, ...v };
  for (const l of store.logs || []) {
    const d = localDay(l.t);
    if (store.xpDays?.[d]) continue;
    const o = out[d] || (out[d] = { xp: 0, n: 0, ok: 0, dlg: 0, ms: 0 });
    o.xp += xpOfLog(l); o.n++; if (l.correct) o.ok++; if (l.kind === 'dialogue') o.dlg++; o.ms += l.ms || 0;
  }
  return out;
}
// A day counts for the streak when its XP reaches the daily goal. Today only adds to the streak once it is met.
// Active study time: counts only while a card is on screen, the page is visible and there was input
// in the last IDLE_MS. One answer carries at most ANSWER_CAP_MS.
export const STUDY = { IDLE_MS: 2 * 60 * 1000, ANSWER_CAP_MS: 10 * 60 * 1000, TICK_CAP_MS: 5000 };
export function fmtDuration(ms) {
  const m = Math.round((ms || 0) / 60000);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min`;
}
export function streakInfo(act, goal, today) {
  const met = (d) => (act[d]?.xp || 0) >= goal;
  let current = 0;
  for (let d = met(today) ? today : shiftDay(today, -1); met(d); d = shiftDay(d, -1)) current++;
  let best = 0, run = 0, prev = null;
  for (const d of Object.keys(act).filter(met).sort()) {
    run = prev && shiftDay(prev, 1) === d ? run + 1 : 1;
    best = Math.max(best, run); prev = d;
  }
  return { current, best: Math.max(best, current), todayXp: act[today]?.xp || 0, todayMet: met(today) };
}
export function totalXp(act, badges = {}) {
  const ids = Object.keys(badges);
  return Object.values(act).reduce((s, v) => s + v.xp, 0)
    + XP.node * ids.filter((k) => k.startsWith('node:')).length + XP.level * ids.filter((k) => k.startsWith('level:')).length;
}
// Badges. `test` gets { act, streak, answers, nodesPassed, levelsDone, dialogueAnswers, wordsStarted }.
export const BADGES = [
  { id: 'first', icon: '🌱', title: 'Erste Schritte', desc: 'Answer your first exercise.', test: (c) => c.answers >= 1 },
  { id: 'answers-100', icon: '💯', title: 'Hundert', desc: '100 answers.', test: (c) => c.answers >= 100 },
  { id: 'answers-1000', icon: '🏋️', title: 'Fleißig', desc: '1,000 answers.', test: (c) => c.answers >= 1000 },
  { id: 'answers-5000', icon: '🏔️', title: 'Unermüdlich', desc: '5,000 answers.', test: (c) => c.answers >= 5000 },
  { id: 'streak-3', icon: '🔥', title: 'Drei Tage', desc: 'Meet your daily goal 3 days in a row.', test: (c) => c.streak.best >= 3 },
  { id: 'streak-7', icon: '📅', title: 'Eine Woche', desc: 'A 7-day streak.', test: (c) => c.streak.best >= 7 },
  { id: 'streak-30', icon: '🗓️', title: 'Ein Monat', desc: 'A 30-day streak.', test: (c) => c.streak.best >= 30 },
  { id: 'streak-100', icon: '👑', title: 'Hundert Tage', desc: 'A 100-day streak.', test: (c) => c.streak.best >= 100 },
  { id: 'big-day', icon: '⚡', title: 'Großer Tag', desc: 'Earn 300 XP in one day.', test: (c) => Object.values(c.act).some((v) => v.xp >= 300) },
  { id: 'node-1', icon: '🚩', title: 'Erste Etappe', desc: 'Pass your first roadmap stop.', test: (c) => c.nodesPassed >= 1 },
  { id: 'node-10', icon: '🧭', title: 'Unterwegs', desc: 'Pass 10 roadmap stops.', test: (c) => c.nodesPassed >= 10 },
  { id: 'node-50', icon: '🗺️', title: 'Weit gereist', desc: 'Pass 50 roadmap stops.', test: (c) => c.nodesPassed >= 50 },
  { id: 'level-B2', icon: '🥉', title: 'B2 geschafft', desc: 'Pass every B2 stop.', test: (c) => c.levelsDone.includes('B2') },
  { id: 'level-C1', icon: '🥈', title: 'C1 geschafft', desc: 'Pass every C1 stop.', test: (c) => c.levelsDone.includes('C1') },
  { id: 'level-C2', icon: '🥇', title: 'C2 geschafft', desc: 'Pass every C2 stop.', test: (c) => c.levelsDone.includes('C2') },
  { id: 'dialogue-50', icon: '🗣️', title: 'Gesprächig', desc: '50 dialogue lines practised.', test: (c) => c.dialogueAnswers >= 50 },
  { id: 'words-100', icon: '📚', title: 'Wortschatz', desc: 'Start 100 vocabulary cards.', test: (c) => c.wordsStarted >= 100 },
];

/* ---------- roadmap ---------- */
// roadmap.json: { levels: [{ id: 'B2', title?, groups: [{ title, nodes: [{ id, title, lessons?: [lessonId…] }] }] }] }.
// A node's lessons default to [node.id]. A node whose lessons don't exist yet is shown as "coming soon".
export const PASS_SHARE = 0.8; // share of a stop's cards that must be learned (FSRS review state) to pass it
export function validateRoadmap(r) {
  if (!r || !Array.isArray(r.levels)) return ['roadmap.json: needs a "levels" list.'];
  const w = [], ids = new Set(), lvIds = new Set();
  r.levels.forEach((lv, i) => {
    if (!lv?.id) w.push(`roadmap.json: level #${i + 1} has no id.`);
    else if (lvIds.has(lv.id)) w.push(`roadmap.json: duplicate level id "${lv.id}" (ids must differ across sections, e.g. "B2" and "W-B2").`);
    lvIds.add(lv?.id);
    if (lv?.section != null && !ROAD_SECTIONS.includes(lv.section)) w.push(`roadmap.json: level ${lv.id}: "section" must be ${ROAD_SECTIONS.map((x) => `"${x}"`).join(' or ')}.`);
    if (!Array.isArray(lv?.groups)) { w.push(`roadmap.json: level ${lv?.id} has no "groups" list.`); return; }
    lv.groups.forEach((g) => (Array.isArray(g?.nodes) ? g.nodes : []).forEach((n) => {
      if (!n?.id || !n.title) w.push(`roadmap.json: a node in ${lv.id} / ${g.title} needs an id and a title.`);
      else if (ids.has(n.id)) w.push(`roadmap.json: duplicate node id "${n.id}".`);
      ids.add(n?.id);
      if (n?.lessons != null && !(Array.isArray(n.lessons) && n.lessons.every((x) => typeof x === 'string'))) w.push(`roadmap.json: node ${n.id}: "lessons" must be a list of lesson ids.`);
    }));
  });
  return w;
}
// A level belongs to the Grammatik path unless it says "section": "wortschatz".
export const ROAD_SECTIONS = ['grammatik', 'wortschatz'];
export function roadmapNodes(r, section = 'grammatik') {
  const out = [];
  for (const lv of r?.levels || []) if ((lv.section || 'grammatik') === section) for (const g of lv.groups || []) for (const n of g.nodes || []) {
    out.push({ id: n.id, title: n.title, lessons: n.lessons || [n.id], level: lv.id, levelTitle: lv.title || lv.id, group: g.title || '', index: out.length });
  }
  return out;
}
// Progress of one stop from its cards. Stars: 1 passed, 2 every card learned and stable for a week, 3 for a month.
export function nodeProgress(units, cards) {
  const cs = units.map((u) => cards[u.key]);
  const total = cs.length, started = cs.filter(Boolean).length;
  const learned = cs.filter((c) => c && c.state === 2);
  const minStab = learned.length === total && total ? Math.min(...learned.map((c) => c.stability || 0)) : 0;
  const passed = total > 0 && started === total && learned.length >= Math.ceil(PASS_SHARE * total);
  const stars = !passed ? 0 : minStab >= 30 ? 3 : minStab >= 7 ? 2 : 1;
  return { total, started, learned: learned.length, passed, stars };
}
// Status of every stop in order: 'soon' (no content yet), 'locked', 'open' or 'passed'.
// A stop opens when the stop before it (skipping 'soon' ones) is passed, or when you unlock it yourself.
// Once passed, a stop stays passed (badges 'node:<id>'), even if some cards lapse later.
export function roadmapStatus(nodes, progressOf, badges = {}, unlocked = []) {
  let gate = true, current = null;
  const out = nodes.map((n) => {
    const p = progressOf(n);
    if (!p.total) return { ...n, ...p, status: 'soon' };
    const passed = p.passed || !!badges[`node:${n.id}`];
    const status = passed ? 'passed' : gate || unlocked.includes(n.id) ? 'open' : 'locked';
    gate = passed;
    const o = { ...n, ...p, passed, stars: Math.max(p.stars, passed ? 1 : 0), status };
    if (status === 'open' && !current) current = o;
    return o;
  });
  return { nodes: out, current };
}
export function levelSummary(status) {
  const levels = [];
  for (const n of status.nodes) {
    let lv = levels.find((x) => x.id === n.level);
    if (!lv) levels.push(lv = { id: n.level, title: n.levelTitle, stops: 0, passed: 0, soon: 0, cards: 0, learned: 0 });
    if (n.status === 'soon') { lv.soon++; continue; }
    lv.stops++; lv.cards += n.total; lv.learned += n.learned; if (n.status === 'passed') lv.passed++;
  }
  for (const lv of levels) lv.done = lv.stops > 0 && lv.soon === 0 && lv.passed === lv.stops;
  return levels;
}
