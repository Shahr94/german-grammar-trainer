import test from 'node:test';
import assert from 'node:assert/strict';
import { matches, findSpan, buildUnits, mergeStores, normalizeStore, defaultStore, validateLesson, usableQuestions, wordDiff, fromManifest, validateDialogue, dialogueLines, firstLetters, halfHidden,
  trimLogs, dailyActivity, streakInfo, totalXp, XP, localDay, validateRoadmap, roadmapNodes, nodeProgress, roadmapStatus, levelSummary, gradeAnswer, isTypo, fmtDuration } from '../lib.js';

test('answers ignore case, punctuation, hyphens and ß/ss', () => {
  assert.ok(matches('ist', ['Ist']));
  assert.ok(matches('kann man das reparieren?', ['Kann man das reparieren']));
  assert.ok(matches('Das E-Mail-Postfach wird geleert.', ['Das EMail-Postfach wird geleert']));
  assert.ok(matches('abgeschlossen  werden', ['abgeschlossen werden']));
  assert.ok(matches('liesse', ['ließe']));
  assert.ok(!matches('lasst', ['lässt']), 'umlaut is grammar, not spelling');
  assert.ok(!matches('', ['x']));
  assert.ok(matches('erklärlich', ['erklärbar', 'erklärlich']));
});

test('findSpan finds multi-word errors with punctuation', () => {
  assert.equal(findSpan('das alte Auto wird morgen repariert, denn'.split(' '), 'repariert'), 5);
  assert.equal(findSpan('ist gar nicht zu aufräumen.'.split(' '), 'zu aufräumen'), 3);
  assert.equal(findSpan('a b c'.split(' '), 'x'), -1);
});

const q = (id, rules) => ({ key: `L/${id}`, lesson: 'L', target_rules: rules });
test('rules with 5+ questions share one card; others get one per question', () => {
  const qs = [q(1, ['a']), q(2, ['b']), q(3, ['a', 'x']), q(4, ['a']), q(5, ['a']), q(6, ['a']), q(7, ['x', 'a'])];
  const units = buildUnits(qs, 5);
  assert.deepEqual(units.map((u) => u.key), ['r:a', 'q:L/2', 'q:L/7']);
  assert.equal(units[0].questions.length, 5);
});

test('merging two devices keeps the newest card and all logs', () => {
  const a = defaultStore(), b = defaultStore();
  a.cards['q:x'] = { last_review: '2026-01-01T00:00:00Z', due: 'A' };
  b.cards['q:x'] = { last_review: '2026-01-02T00:00:00Z', due: 'B' };
  a.cards['q:only-a'] = { last_review: '2026-01-01T00:00:00Z' };
  a.logs = [{ t: '2026-01-01T00:00:00Z', q: 'x' }];
  b.logs = [{ t: '2026-01-02T00:00:00Z', q: 'x' }, { t: '2026-01-01T00:00:00Z', q: 'x' }];
  a.newByDay = { d: 3 }; b.newByDay = { d: 5 };
  a.settings.newPerDay = 20; a.settingsUpdatedAt = 10;
  b.settings.newPerDay = 7; b.settingsUpdatedAt = 5;
  const m = mergeStores(a, b);
  assert.equal(m.cards['q:x'].due, 'B');
  assert.ok(m.cards['q:only-a']);
  assert.equal(m.logs.length, 2);
  assert.equal(m.newByDay.d, 5);
  assert.equal(m.settings.newPerDay, 20);
  assert.deepEqual(mergeStores(m, m), m, 'merging is stable');
});

test('v1 progress is migrated to lesson-scoped keys', () => {
  const s = normalizeStore({ cards: { ex1_1: { due: 'x' } }, logs: [{ id: 'ex1_1', t: 't' }] });
  assert.equal(s.version, 2);
  assert.ok(s.cards['q:passiv-ersatz/ex1_1']);
});

test('validation flags broken items and skips them', () => {
  const list = [
    { question_id: 'a', type: 'dynamic_cloze', target_rules: ['r'], content: { base_sentence: 'x {1} {2}', interactions: [{ placeholder_id: '{1}', correct_answer: 'y' }] } },
    { question_id: 'b', type: 'weird', target_rules: ['r'], content: {} },
    { question_id: 'c', type: 'error_correction', target_rules: ['r'], content: {} },
  ];
  const w = validateLesson(list, 'L');
  assert.equal(w.length, 3);
  assert.deepEqual(usableQuestions(list, 'L').map((x) => x.key), ['L/a']);
});

import { checkWord, answerVariants, validateDeck, usableWords, buildWordUnits } from '../lib.js';
test('vocabulary: articles count, optional parts and alternatives are accepted', () => {
  const w = { german: 'die Entscheidung', accepted_answers: ['der Entschluss'] };
  assert.ok(checkWord('Die Entscheidung', w).correct);
  assert.ok(checkWord('der entschluß', w).correct);
  assert.deepEqual(checkWord('Entscheidung', w), { correct: false, article: 'missing', expected: 'die' });
  assert.deepEqual(checkWord('das Entscheidung', w), { correct: false, article: 'wrong', expected: 'die' });
  assert.ok(!checkWord('die Entscheidungen', w).correct);
  assert.ok(!checkWord('', w).correct);
  const v = { german: 'sich entscheiden (für)' };
  assert.ok(checkWord('sich entscheiden', v).correct);
  assert.ok(checkWord('sich entscheiden für', v).correct);
  assert.deepEqual(answerVariants('abhängen (von)'), ['abhängen von', 'abhängen']);
});

test('vocabulary decks validate and become one card per word', () => {
  const list = [{ word_id: 'a', german: 'der Hund', english: 'dog' }, { word_id: 'b', german: 'x' }, { word_id: 'a', german: 'y', english: 'z' }];
  assert.equal(validateDeck(list, 'D').length, 2);
  const words = usableWords(list, 'D');
  assert.deepEqual(buildWordUnits(words).map((u) => u.key), ['w:D/a']);
  assert.equal(words[0].lesson, 'vocab:D');
});

import { sectionOf } from '../lib.js';
test('lessons go to Wortschatz by lesson "section" or exercise "category"', () => {
  assert.equal(sectionOf({ section: 'wortschatz' }, {}), 'vocab');
  assert.equal(sectionOf({}, { category: 'wortschatz' }), 'vocab');
  assert.equal(sectionOf({}, { category: 'grammatik' }), 'grammar');
  assert.equal(sectionOf({ id: 'passiv-ersatz' }, {}), 'grammar');
});

test('lessons with "cards": "exercise" give every exercise its own card', () => {
  const own = [1, 2, 3, 4, 5].map((i) => fromManifest({ cards: 'exercise' }, q(`o${i}`, ['r'])));
  const shared = [1, 2, 3, 4, 5].map((i) => fromManifest({}, q(`s${i}`, ['r'])));
  const keys = buildUnits([...own, ...shared], 5).map((u) => u.key);
  assert.deepEqual(keys, ['q:L/o1', 'q:L/o2', 'q:L/o3', 'q:L/o4', 'q:L/o5', 'r:r']);
});

test('choice exercises are validated', () => {
  const ok = { question_id: 'c', type: 'choice', target_rules: ['r'], content: { options: ['a', 'b'], correct_options: ['a'] } };
  assert.deepEqual(validateLesson([ok], 'L'), []);
  const bad = [
    { ...ok, question_id: 'c1', content: { options: ['a'], correct_options: ['a'] } },
    { ...ok, question_id: 'c2', content: { options: ['a', 'b'], correct_options: ['z'] } },
    { ...ok, question_id: 'c3', content: { options: ['a', 'b'], correct_options: ['a', 'b'] } },
  ];
  assert.equal(validateLesson(bad, 'L').length, 3);
  assert.deepEqual(validateLesson([{ ...ok, content: { options: ['a', 'b'], correct_options: ['a', 'b'], multiple: true } }], 'L'), []);
});

test('wordDiff marks wrong and missing words against the closest answer', () => {
  const d = wordDiff('er sei gar nicht in der Stadt', ['er sei vom 4. bis 6. November gar nicht in der Stadt gewesen', 'völlig anders']);
  assert.equal(d.answer, 'er sei vom 4. bis 6. November gar nicht in der Stadt gewesen');
  assert.deepEqual(d.ops.filter((o) => o.op === 'add').map((o) => o.w), ['vom', '4.', 'bis', '6.', 'November', 'gewesen']);
  assert.equal(d.ops.filter((o) => o.op === 'del').length, 0);
  const e = wordDiff('Sie hat verschlafen', ['Sie wird verschlafen haben']);
  assert.deepEqual(e.ops.map((o) => o.op), ['same', 'add', 'del', 'same', 'add']);
});

const dlg = () => ({
  roles: { A: 'Anna', B: 'Ben' },
  lines: [{ id: '1', role: 'A', text: 'Hallo!' }, { id: '2', role: 'B', text: 'Ich habe keine Zeit.', accepted: ['Keine Zeit.'] }],
  variants: [{ id: 'v', direction: 'Ihr seid zu zweit.', lines: { 2: { text: 'Wir haben keine Zeit.', hint: 'wir' } } }],
});
test('dialogues are validated', () => {
  assert.deepEqual(validateDialogue(dlg(), 'D'), []);
  assert.equal(validateDialogue([], 'D').length, 1);
  const bad = dlg();
  bad.lines.push({ id: '2', role: 'C', text: '' });
  bad.variants.push({ id: 'v', lines: { 9: 'x' } });
  const w = validateDialogue(bad, 'D').join('\n');
  for (const x of ['duplicate line id', 'role "C"', 'no text', 'duplicate id', 'no direction', 'line "9" does not exist']) assert.ok(w.includes(x), x);
});
test('a variant replaces only its lines, with its own accepted answers', () => {
  const [a, b] = dialogueLines(dlg(), 'v');
  assert.equal(a.text, 'Hallo!');
  assert.equal(a.changed, false);
  assert.deepEqual([b.text, b.hint, b.changed, b.accepted], ['Wir haben keine Zeit.', 'wir', true, []]);
  assert.deepEqual(dialogueLines(dlg())[1].accepted, ['Keine Zeit.']);
});
test('cue masks: first letters and half the words', () => {
  assert.equal(firstLetters('Ich wäre gern schon um 7 Uhr gekommen.'), 'I w g s u 7 U g.');
  assert.equal(firstLetters('„Das kommt nicht in Frage!“'), '„D k n i F!“');
  const half = halfHidden('Ich wäre gern schon um 7 Uhr gekommen.', 'x').split(' ');
  assert.equal(half.filter((t) => t.includes('__')).length, 4);
  assert.ok(half[half.length - 1].endsWith('.'), 'punctuation stays');
});

test('mergeStores keeps the newer learning step of a dialogue line and drops steps of learned lines', () => {
  const a = { ...defaultStore(), lineSteps: { 'd:x/1': { s: 1, t: 100 }, 'd:x/2': { s: 2, t: 100 } } };
  const b = { ...defaultStore(), lineSteps: { 'd:x/1': { s: 3, t: 200 } }, cards: { 'd:x/2': { due: new Date().toISOString() } } };
  const m = mergeStores(a, b);
  assert.deepEqual(m.lineSteps, { 'd:x/1': { s: 3, t: 200 } });
  assert.deepEqual(mergeStores(defaultStore(), { cards: {} }).lineSteps, {}, 'old stores without lineSteps merge fine');
});

const at = (d, h = 12) => new Date(`${d}T${String(h).padStart(2, '0')}:00:00`).toISOString();

test('XP, daily goal and streaks come from the logs', () => {
  const st = defaultStore();
  const log = (d, correct, extra = {}) => st.logs.push({ t: at(d), q: `x/${st.logs.length}`, correct, ...extra });
  for (const d of ['2026-03-01', '2026-03-02', '2026-03-03', '2026-03-05']) for (let i = 0; i < 5; i++) log(d, true);
  log('2026-03-06', false); log('2026-03-06', true, { practice: true });
  const act = dailyActivity(st);
  assert.equal(act['2026-03-01'].xp, 50);
  assert.equal(act['2026-03-06'].xp, XP.wrong + XP.practiceRight);
  const s = streakInfo(act, 50, '2026-03-06');
  assert.deepEqual([s.current, s.best, s.todayMet], [1, 3, false], 'today not met yet: the streak runs to yesterday');
  assert.equal(streakInfo(act, 50, '2026-03-08').current, 0, 'a missed day breaks it');
  assert.equal(totalXp(act, { 'node:a': 'x', 'level:B2': 'x', first: 'x' }), 200 + 9 + XP.node + XP.level);
});

test('trimming logs keeps the XP of whole days', () => {
  const st = defaultStore();
  for (const d of ['2026-01-01', '2026-01-02', '2026-01-03']) for (let i = 0; i < 4; i++) st.logs.push({ t: at(d, 8 + i), q: `${d}/${i}`, correct: i % 2 === 0 });
  const before = dailyActivity(st);
  trimLogs(st, 6); // must drop 6 → the first day and the second day go entirely
  assert.equal(st.logs.length, 4);
  assert.deepEqual(Object.keys(st.xpDays).sort(), ['2026-01-01', '2026-01-02']);
  assert.deepEqual(dailyActivity(st)['2026-01-02'].xp, before['2026-01-02'].xp);
  assert.equal(Object.values(dailyActivity(st)).reduce((a, v) => a + v.xp, 0), Object.values(before).reduce((a, v) => a + v.xp, 0));
  // merging with a device that still has those logs does not count them twice
  const other = defaultStore();
  other.logs = [{ t: at('2026-01-01', 8), q: '2026-01-01/0', correct: true }];
  const m = mergeStores(st, other);
  assert.equal(dailyActivity(m)['2026-01-01'].xp, before['2026-01-01'].xp);
  assert.ok(!m.logs.some((l) => localDay(l.t) === '2026-01-01'));
});

test('badges merge as a union, keeping the earliest date', () => {
  const a = defaultStore(), b = defaultStore();
  a.badges = { first: '2026-01-02T00:00:00Z', 'node:x': '2026-01-05T00:00:00Z' };
  b.badges = { first: '2026-01-01T00:00:00Z', 'streak-3': '2026-01-04T00:00:00Z' };
  assert.deepEqual(mergeStores(a, b).badges, { first: '2026-01-01T00:00:00Z', 'node:x': '2026-01-05T00:00:00Z', 'streak-3': '2026-01-04T00:00:00Z' });
});

test('roadmap: stops open one after another; empty ones are skipped', () => {
  const r = { levels: [{ id: 'B2', groups: [{ title: 'Verben', nodes: [{ id: 'a', title: 'A' }, { id: 'soon', title: 'S' }, { id: 'b', title: 'B' }, { id: 'c', title: 'C' }] }] },
    { id: 'C1', groups: [{ title: 'Satz', nodes: [{ id: 'd', title: 'D', lessons: ['d1', 'd2'] }] }] }] };
  assert.deepEqual(validateRoadmap(r), []);
  assert.ok(validateRoadmap({ levels: [{ id: 'X', groups: [{ nodes: [{ id: 'a', title: 'A' }, { id: 'a', title: 'B' }] }] }] }).some((w) => w.includes('duplicate')));
  const nodes = roadmapNodes(r);
  assert.deepEqual(nodes.find((n) => n.id === 'd').lessons, ['d1', 'd2']);
  const units = { a: ['a1', 'a2', 'a3', 'a4', 'a5'], b: ['b1'], c: ['c1'], d1: ['d1'], d2: ['d2'] };
  const prog = (cards) => (n) => nodeProgress(n.lessons.flatMap((l) => (units[l] || []).map((key) => ({ key }))), cards);
  const learned = (s = 10) => ({ state: 2, stability: s });
  let st = roadmapStatus(nodes, prog({ a1: learned() }));
  assert.deepEqual(st.nodes.map((n) => n.status), ['open', 'soon', 'locked', 'locked', 'locked']);
  assert.equal(st.current.id, 'a');
  // 4 of 5 learned (80 %) and all started → passed, B opens (the empty stop is skipped)
  const cards = { a1: learned(), a2: learned(), a3: learned(), a4: learned(), a5: { state: 1, stability: 1 } };
  st = roadmapStatus(nodes, prog(cards));
  assert.deepEqual(st.nodes.map((n) => n.status), ['passed', 'soon', 'open', 'locked', 'locked']);
  assert.equal(st.nodes[0].stars, 1);
  // a passed stop stays passed through its badge; an unlocked stop opens early
  st = roadmapStatus(nodes, prog({}), { 'node:a': 'x' }, ['d']);
  assert.deepEqual(st.nodes.map((n) => n.status), ['passed', 'soon', 'open', 'locked', 'open']);
  // stars
  const all = (s) => Object.fromEntries(units.a.map((k) => [k, learned(s)]));
  assert.equal(roadmapStatus(nodes, prog(all(8))).nodes[0].stars, 2);
  assert.equal(roadmapStatus(nodes, prog(all(40))).nodes[0].stars, 3);
  const lv = levelSummary(roadmapStatus(nodes, prog({ ...all(40), b1: learned(), c1: learned() })));
  assert.deepEqual(lv.map((l) => [l.id, l.stops, l.passed, l.soon, l.done]), [['B2', 3, 3, 1, false], ['C1', 1, 0, 0, false]]);
});

test('grading: small slips in copied words are "near", the tested words stay strict', () => {
  const source = 'Er sagte: „Ich habe gestern keine Zeit gehabt.“';
  const ans = ['Er sagte, er habe gestern keine Zeit gehabt.'];
  const g = (i, o) => gradeAnswer(i, ans, { source, ...o }).verdict;
  assert.equal(g('er sagte er habe gestern keine zeit gehabt'), 'correct');
  assert.equal(g('Er sagte, er habe gestren keine Zeit gehbat'), 'near'); // typos in copied words
  assert.equal(g('Er sagte, er habe keine gestern Zeit gehabt'), 'near'); // copied pair swapped
  assert.equal(g('Er sagte, er habe keine gestern Zeit gehabt', { strictOrder: true }), 'wrong');
  assert.equal(g('Er sagte, habe er gestern keine Zeit gehabt'), 'wrong'); // verb position
  assert.equal(g('Er sagte, er hat gestern keine Zeit gehabt'), 'wrong'); // the tested form
  assert.equal(g('Er sagte, er habe gestern keinen Zeit gehabt'), 'wrong'); // ending
  assert.equal(g('Er sagte, er habe gestern keine Zeit'), 'wrong'); // missing word
  const r = gradeAnswer('Er sagte, er habe gestern keine Zeit gehbat', ans, { source });
  assert.deepEqual(r.slips, [{ i: 7, given: 'gehbat', expected: 'gehabt', kind: 'typo' }]);
});

test('grading: what counts as a typo', () => {
  for (const [a, b] of [['wuerde', 'würde'], ['gehbat', 'gehabt'], ['vertsehen', 'verstehen'], ['geschriben', 'geschrieben'], ['entscheidnug', 'entscheidung']]) assert.ok(isTypo(a, b), `${a} ~ ${b}`);
  for (const [a, b] of [['wurde', 'würde'], ['grossen', 'grossem'], ['gebaut', 'gebaute'], ['blieben', 'bleiben'], ['machst', 'macht'], ['sprach', 'sprich'], ['hauss', 'haus']]) assert.ok(!isTypo(a, b), `${a} !~ ${b}`);
});

test('roadmap: levels with "section": "wortschatz" form their own path', () => {
  const r = { levels: [
    { id: 'B2', groups: [{ title: 'Verben', nodes: [{ id: 'g1', title: 'G1' }] }] },
    { id: 'W-B2', title: 'B2', section: 'wortschatz', groups: [{ title: 'A', nodes: [{ id: 'w1', title: 'W1' }, { id: 'w2', title: 'W2' }] }] }] };
  assert.deepEqual(validateRoadmap(r), []);
  assert.deepEqual(roadmapNodes(r).map((n) => n.id), ['g1']);
  assert.deepEqual(roadmapNodes(r, 'wortschatz').map((n) => [n.id, n.index, n.levelTitle]), [['w1', 0, 'B2'], ['w2', 1, 'B2']]);
  assert.equal(validateRoadmap({ levels: [{ id: 'B2', groups: [] }, { id: 'B2', section: 'wortschatz', groups: [] }] }).length, 1);
  assert.equal(validateRoadmap({ levels: [{ id: 'X', section: 'vocab', groups: [] }] }).length, 1);
});

test('study time: summed per day from log.ms and kept when old logs are trimmed', () => {
  const st = defaultStore();
  const at = (d, h) => new Date(`${d}T${String(h).padStart(2, '0')}:00:00`).toISOString();
  st.logs = [
    { t: at('2026-03-01', 9), q: 'a/1', correct: true, ms: 60000 },
    { t: at('2026-03-01', 10), q: 'a/2', correct: false, ms: 30000, kind: 'dialogue' },
    { t: at('2026-03-02', 9), q: 'a/3', correct: true },
    { t: at('2026-03-03', 9), q: 'a/4', correct: true, ms: 1000 },
  ];
  const before = dailyActivity(st);
  assert.equal(before['2026-03-01'].ms, 90000);
  assert.equal(before['2026-03-02'].ms, 0);
  trimLogs(st, 1);
  const after = dailyActivity(st);
  assert.equal(after['2026-03-01'].ms, 90000);
  assert.equal(after['2026-03-01'].dlg, 1);
  assert.equal(after['2026-03-03'].ms, 1000);
  assert.equal(fmtDuration(90000), '2 min');
  assert.equal(fmtDuration(95 * 60000), '1 h 35 min');
});

test('notebook: tags, sync merge keeps the newer edit, deletes stay deleted', async () => {
  const { makeNote, editNote, deleteNote, liveNotes, noteTags, notesMarkdown } = await import('../lib.js');
  assert.deepEqual(noteTags('Tipp: #Konjunktiv und #Passiv, nicht a#b'), ['konjunktiv', 'passiv']);
  const n1 = makeNote('  wegen + Genitiv  ', { q: 'l/q1', src: 'L1' }, 1000, () => 0.5);
  assert.equal(n1.text, 'wegen + Genitiv');
  const n2 = makeNote('second', {}, 2000, () => 0.1);
  const a = { ...defaultStore(), notes: { [n1.id]: n1, [n2.id]: n2 } };
  const b = { ...defaultStore(), notes: { [n1.id]: editNote(n1, 'wegen + Genitiv (ugs. Dativ)', 3000), [n2.id]: deleteNote(n2, 3000) } };
  for (const m of [mergeStores(a, b), mergeStores(b, a)]) {
    assert.deepEqual(liveNotes(m).map((n) => n.text), ['wegen + Genitiv (ugs. Dativ)']);
    assert.equal(m.notes[n2.id].del, true);
    assert.equal(m.notes[n2.id].text, undefined);
  }
  assert.equal(normalizeStore({ cards: {} }).notes && typeof normalizeStore({ cards: {} }).notes, 'object');
  assert.match(notesMarkdown([n1]), /^## 1970-01-01 · L1\n\nwegen \+ Genitiv\n/);
});

test('own cards: a note becomes a cloze; punctuation stays outside the gap', async () => {
  const { noteTokens, gapsFromSelection, cardQuestion, makeNote, deleteNote } = await import('../lib.js');
  const text = 'Merke: wegen + Genitiv.\nwegen des Wetters #präpositionen';
  const tokens = noteTokens(text);
  assert.deepEqual(tokens, ['Merke:', 'wegen', '+', 'Genitiv.', '|', 'wegen', 'des', 'Wetters']);
  // "+" is not a word; the line break splits runs
  assert.deepEqual(gapsFromSelection(tokens, new Set([3, 2, 4, 6, 7])), [[3, 3], [6, 7]]);
  const n = { ...makeNote(text, {}, 5000, () => 0.3), card: { tokens, gaps: [[3, 3], [6, 7]], section: 'grammar', hint: true } };
  const q = cardQuestion(n);
  assert.equal(q.content.base_sentence, 'Merke: wegen + {1}. | wegen {2}');
  assert.deepEqual(q.content.interactions.map((x) => [x.correct_answer, x.hint]), [['Genitiv', 'G…'], ['des Wetters', 'd… W…']]);
  assert.equal(q.key, `note/${n.id}`);
  assert.equal(cardQuestion(deleteNote(n)), null);
  assert.equal(cardQuestion({ ...n, card: { ...n.card, gaps: [[2, 9]] } }), null);
  const v = cardQuestion({ ...n, card: { ...n.card, section: 'vocab', hint: false } });
  assert.equal(v.section, 'vocab'); assert.equal(v.content.interactions[0].hint, undefined);
});
