// Validate all content:  node tools/check-content.mjs [path/to/private-repo ...]
// Checks data/ (public) and any private content folder given (same layout: lessons.json,
// lessons/*.json, vocab.json, vocab/*.json, rules.json). Lesson and deck ids must be unique across all.
import { readFileSync, existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { validateLesson, usableQuestions, buildUnits, validateDeck, usableWords, fromManifest, validateDialogue, validateRoadmap, roadmapNodes } from '../lib.js';

const roots = [{ url: new URL('../data/', import.meta.url), name: 'public' },
  ...process.argv.slice(2).map((p) => ({ url: pathToFileURL(resolve(p) + '/'), name: p }))];
const readJson = (url) => JSON.parse(readFileSync(url, 'utf8'));
let problems = 0;
const fail = (msg) => { console.log(`✗ ${msg}`); problems++; };
const all = [];
const rules = {};
const lessonIds = new Set();
const deckIds = new Set();
let wordCount = 0;
const dialogueIds = new Set();
let dialogueCount = 0;
let roadmap = null;

for (const root of roots) {
  console.log(`— ${root.name}`);
  const at = (f) => new URL(f, root.url);
  if (existsSync(at('rules.json'))) Object.assign(rules, readJson(at('rules.json')));
  const manifest = existsSync(at('lessons.json')) ? readJson(at('lessons.json')) : [];
  for (const l of manifest) {
    if (lessonIds.has(l.id)) fail(`duplicate lesson id "${l.id}"`);
    lessonIds.add(l.id);
    if (!existsSync(at(l.file))) { fail(`${l.id}: file ${l.file} not found`); continue; }
    let list;
    try { list = readJson(at(l.file)); } catch (e) { fail(`${l.id}: invalid JSON – ${e.message}`); continue; }
    const w = validateLesson(list, l.id);
    w.forEach((x) => fail(x));
    const qs = usableQuestions(list, l.id).map((q) => fromManifest(l, q));
    all.push(...qs);
    console.log(`${w.length ? '!' : '✓'} ${l.id}: ${qs.length} exercises (${[...new Set(qs.map((q) => (q.section === 'vocab' ? 'Wortschatz' : 'Grammatik')))].join(' + ')})`);
  }
  const decks = existsSync(at('vocab.json')) ? readJson(at('vocab.json')) : [];
  for (const d of decks) {
    if (deckIds.has(d.id)) fail(`duplicate deck id "${d.id}"`);
    deckIds.add(d.id);
    if (!existsSync(at(d.file))) { fail(`deck ${d.id}: file ${d.file} not found`); continue; }
    let list;
    try { list = readJson(at(d.file)); } catch (e) { fail(`deck ${d.id}: invalid JSON – ${e.message}`); continue; }
    const w = validateDeck(list, d.id);
    w.forEach((x) => fail(x));
    const ws = usableWords(list, d.id);
    wordCount += ws.length;
    console.log(`${w.length ? '!' : '✓'} deck ${d.id}: ${ws.length} words`);
  }
  if (existsSync(at('roadmap.json'))) {
    try {
      const r = readJson(at('roadmap.json'));
      const w = validateRoadmap(r);
      w.forEach((x) => fail(x));
      if (!w.length) roadmap = r; // a later (private) roadmap replaces an earlier one, as in the app
    } catch (e) { fail(`roadmap.json: invalid JSON – ${e.message}`); }
  }
  const dlgs = existsSync(at('dialogues.json')) ? readJson(at('dialogues.json')) : [];
  for (const m of dlgs) {
    if (dialogueIds.has(m.id)) fail(`duplicate dialogue id "${m.id}"`);
    dialogueIds.add(m.id);
    if (!existsSync(at(m.file))) { fail(`dialogue ${m.id}: file ${m.file} not found`); continue; }
    let d;
    try { d = readJson(at(m.file)); } catch (e) { fail(`dialogue ${m.id}: invalid JSON – ${e.message}`); continue; }
    const w = validateDialogue(d, m.id);
    w.forEach((x) => fail(x));
    dialogueCount++;
    console.log(`${w.length ? '!' : '✓'} dialogue ${m.id}: ${d.lines?.length || 0} lines, ${d.variants?.length || 0} variant(s)`);
  }
}

const missing = [...new Set(all.flatMap((q) => [...q.target_rules, ...(q.content.interactions || []).map((i) => i.rule_trigger)]))].filter((r) => r && !rules[r]);
if (missing.length) console.log(`ℹ rules without a display name in rules.json (shown by id): ${missing.join(', ')}`);
const gram = all.filter((q) => q.section === 'grammar');
const units = buildUnits(gram);
console.log(`→ Grammatik: ${gram.length} exercises, ${units.length} FSRS cards (${units.filter((u) => u.kind === 'rule').map((u) => `${u.rule}×${u.questions.length}`).join(', ') || 'no rule cards'})`);
console.log(`→ Wortschatz: ${all.length - gram.length} exercises (one card each), ${wordCount} words`);
console.log(`→ Dialoge: ${dialogueCount}`);
if (roadmap) {
  for (const [section, name, secId] of [['grammatik', 'Grammatik', 'grammar'], ['wortschatz', 'Wortschatz', 'vocab']]) {
    const nodes = roadmapNodes(roadmap, section);
    if (!nodes.length) continue;
    const secLessons = new Set(all.filter((q) => q.section === secId).map((q) => q.lesson));
    const onRoad = new Set(nodes.flatMap((n) => n.lessons));
    for (const n of nodes) for (const id of n.lessons) if (lessonIds.has(id) && !secLessons.has(id)) fail(`roadmap.json: ${n.id} points to "${id}", which has no ${name} exercises`);
    const filled = nodes.filter((n) => n.lessons.some((id) => secLessons.has(id)));
    const extras = [...secLessons].filter((id) => !onRoad.has(id));
    const per = [...new Set(nodes.map((n) => n.level))].map((lv) => `${lv} ${filled.filter((n) => n.level === lv).length}/${nodes.filter((n) => n.level === lv).length}`);
    console.log(`→ Roadmap ${name}: ${per.join(' · ')} stops with content${extras.length ? ` · not on the roadmap (extras): ${extras.length} lesson(s)` : ''}`);
  }
}
process.exit(problems ? 1 : 0);
