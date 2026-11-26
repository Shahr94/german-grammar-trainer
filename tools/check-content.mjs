// Validate every grammar lesson (data/lessons.json) and vocabulary deck (data/vocab.json):  node tools/check-content.mjs
import { readFileSync, existsSync } from 'node:fs';
import { validateLesson, usableQuestions, buildUnits, validateDeck, usableWords, sectionOf } from '../lib.js';

const root = new URL('../data/', import.meta.url);
const manifest = JSON.parse(readFileSync(new URL('lessons.json', root), 'utf8'));
const rules = JSON.parse(readFileSync(new URL('rules.json', root), 'utf8'));
let problems = 0;
const all = [];
const ids = new Set();
for (const l of manifest) {
  if (ids.has(l.id)) { console.log(`✗ duplicate lesson id "${l.id}"`); problems++; }
  ids.add(l.id);
  const path = new URL(l.file, root);
  if (!existsSync(path)) { console.log(`✗ ${l.id}: file data/${l.file} not found`); problems++; continue; }
  let list;
  try { list = JSON.parse(readFileSync(path, 'utf8')); } catch (e) { console.log(`✗ ${l.id}: invalid JSON – ${e.message}`); problems++; continue; }
  const w = validateLesson(list, l.id);
  w.forEach((x) => console.log(`✗ ${x}`));
  problems += w.length;
  const qs = usableQuestions(list, l.id).map((q) => ({ ...q, section: sectionOf(l, q) }));
  all.push(...qs);
  console.log(`${w.length ? '!' : '✓'} ${l.id}: ${qs.length} exercises (${[...new Set(qs.map((q) => (q.section === 'vocab' ? 'Wortschatz' : 'Grammatik')))].join(' + ')})`);
}
const missing = [...new Set(all.flatMap((q) => [...q.target_rules, ...(q.content.interactions || []).map((i) => i.rule_trigger)]))].filter((r) => r && !rules[r]);
if (missing.length) console.log(`ℹ rules without a display name in data/rules.json (shown by id): ${missing.join(', ')}`);
const gram = all.filter((q) => q.section === 'grammar');
const units = buildUnits(gram);
console.log(`→ Grammatik: ${gram.length} exercises, ${units.length} FSRS cards (${units.filter((u) => u.kind === 'rule').map((u) => `${u.rule}×${u.questions.length}`).join(', ') || 'no rule cards'})`);
console.log(`→ Wortschatz: ${all.length - gram.length} exercises, one FSRS card each`);

const vocabPath = new URL('vocab.json', root);
const decks = existsSync(vocabPath) ? JSON.parse(readFileSync(vocabPath, 'utf8')) : [];
const deckIds = new Set();
let wordCount = 0;
for (const d of decks) {
  if (deckIds.has(d.id)) { console.log(`✗ duplicate deck id "${d.id}"`); problems++; }
  deckIds.add(d.id);
  const path = new URL(d.file, root);
  if (!existsSync(path)) { console.log(`✗ deck ${d.id}: file data/${d.file} not found`); problems++; continue; }
  let list;
  try { list = JSON.parse(readFileSync(path, 'utf8')); } catch (e) { console.log(`✗ deck ${d.id}: invalid JSON – ${e.message}`); problems++; continue; }
  const w = validateDeck(list, d.id);
  w.forEach((x) => console.log(`✗ ${x}`));
  problems += w.length;
  const ws = usableWords(list, d.id);
  wordCount += ws.length;
  console.log(`${w.length ? '!' : '✓'} deck ${d.id}: ${ws.length} words`);
}
console.log(`→ ${wordCount} words in ${decks.length} deck(s), one FSRS card each`);
process.exit(problems ? 1 : 0);
