import test from 'node:test';
import assert from 'node:assert/strict';
import { matches, findSpan, buildUnits, mergeStores, normalizeStore, defaultStore, validateLesson, usableQuestions, wordDiff, fromManifest, validateDialogue, dialogueLines, firstLetters, halfHidden } from '../lib.js';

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
