// Dialogue trainer: learn the lines of a role step by step (full line → first letters → half the words → cue only),
// then run the whole scene, swap roles, and run variants with changed details. Partner lines are read aloud.
// Cards: 'd:<dialogue>/<line>' per line (created when a line passes "cue only"), 'D:<dialogue>/<role>' per full run.
import { matches, wordDiff, firstLetters, halfHidden, dialogueLines } from './lib.js';

const DEVICE_KEY = 'grammatik-trainer.dialogue'; // per-device: answer mode, voices, speed (voices differ per device)
const STEPS = ['Read and repeat', 'First letters', 'Half the words', 'Cue only'];
const SR = window.SpeechRecognition || window.webkitSpeechRecognition || null;

export function initDialogues(ctx) {
  const { h, put, add, md, textWithBreaks, textInput, umlautKeys, Rating, createEmptyCard, formatInterval, RATINGS, app, meta } = ctx;
  let prefs = loadPrefs();
  let s = null;          // current session
  let keyHandler = null; // Enter → current primary action
  let selfKeys = null;   // 1/2/3 → buttons while you judge a misheard spoken line

  /* ---------- preferences ---------- */
  function loadPrefs() {
    let p = {};
    try { p = JSON.parse(localStorage.getItem(DEVICE_KEY)) || {}; } catch { /* ignore */ }
    return { mode: SR ? 'speak' : 'type', auto: false, rate: 1, voices: {}, perSession: 4, category: null, ...p };
  }
  function setPrefs(patch) {
    prefs = { ...prefs, ...patch };
    try { localStorage.setItem(DEVICE_KEY, JSON.stringify(prefs)); } catch { /* ignore */ }
  }
  const mode = () => (prefs.mode === 'speak' && !SR ? 'type' : prefs.mode);

  /* ---------- speech ---------- */
  const germanVoices = () => ('speechSynthesis' in window ? speechSynthesis.getVoices().filter((v) => /^de\b/i.test(v.lang)) : []);
  if ('speechSynthesis' in window) speechSynthesis.addEventListener?.('voiceschanged', () => { if (ctx.view() === 'dialogues') renderHome(); });
  // Browsers don't say whether a voice is female or male, so guess from the names German voices ship with
  // (Windows, macOS, Chrome, Edge online voices). Unknown names return null.
  const FEMALE = /\b(anna|petra|helena|katja|hedda|amala|louisa|seraphina|elke|gisela|klarissa|maja|tanja|ingrid|leni|vicki|marlene|sandy|shelley|flo|grandma|google deutsch|female|frau|weiblich)\b|\+f\d/i;
  const MALE = /\b(markus|yannick|viktor|martin|conrad|stefan|killian|florian|kasper|bernd|christoph|ralf|klaus|jonas|jan|hans|eddy|reed|rocko|grandpa|male|mann|männlich)\b|\+m\d/i;
  const genderOf = (v) => (!v ? null : FEMALE.test(v.name) ? 'f' : MALE.test(v.name) ? 'm' : null);
  // First role: the chosen voice, else the first German voice. Second role: the chosen voice, else a voice of the
  // other gender, else any other voice, so the two sides of a dialogue sound different.
  const voiceByIndex = (idx) => {
    const vs = germanVoices();
    if (!vs.length) return null;
    const chosen = vs.find((v) => v.name === prefs.voices[idx]);
    if (chosen) return chosen;
    if (idx === 0) return vs[0];
    const first = voiceByIndex(0), g = genderOf(first);
    const others = vs.filter((v) => v.name !== first.name);
    const local = (l) => l.filter((v) => v.localService !== false);
    const opposite = others.filter((v) => g ? genderOf(v) && genderOf(v) !== g : genderOf(v));
    return local(opposite)[0] || opposite[0] || local(others)[0] || others[0] || first;
  };
  // With only one voice for both roles, the second role speaks lower (or higher, for a male voice) so it still sounds like another person.
  const pitchByIndex = (idx) => {
    if (idx !== 1) return 1;
    const a = voiceByIndex(0), b = voiceByIndex(1);
    if (a && b && a.name !== b.name) return 1;
    return genderOf(b) === 'm' ? 1.4 : 0.65;
  };
  const roleIndex = (d, role) => Math.max(0, Object.keys(d.roles).indexOf(role));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const live = new Set(); // utterances stay referenced until they end (Chrome stops reporting events for collected ones)
  let lastCancel = 0;
  let speechError = null;  // last voice that failed, shown in the settings
  // One attempt; resolves with null when spoken, or with the error name.
  function speakOnce(text, voice, pitch = 1) {
    return new Promise((resolve) => {
      const u = new SpeechSynthesisUtterance(text);
      u.lang = voice?.lang || 'de-DE';
      u.rate = Number(prefs.rate) || 1;
      if (voice) u.voice = voice;
      u.pitch = pitch;
      live.add(u);
      let done = false;
      const finish = (err) => { if (!done) { done = true; clearTimeout(t); live.delete(u); resolve(err); } };
      const t = setTimeout(() => finish(null), 3000 + text.length * 120 / u.rate); // safety net if no event ever comes
      u.onend = () => finish(null);
      u.onerror = (e) => finish(e?.error || 'error');
      speechSynthesis.speak(u);
    });
  }
  // Resolves when the line has been spoken (or straight away without speech synthesis). If the role's voice fails,
  // the line is spoken again with the browser's default German voice, so no side of the dialogue goes silent.
  async function say(text, d, role, idx = d ? roleIndex(d, role) : null) {
    const voice = idx === null ? null : voiceByIndex(idx), pitch = idx === null ? 1 : pitchByIndex(idx);
    if (!('speechSynthesis' in window)) return;
    if (speechSynthesis.speaking || speechSynthesis.pending) stopSpeech();
    const since = Date.now() - lastCancel;
    if (since < 200) await sleep(200 - since); // Chrome drops an utterance queued right after cancel()
    const err = await speakOnce(text, voice, pitch);
    if (err && err !== 'interrupted' && err !== 'canceled') {
      if (voice) speechError = `The voice "${voice.name}" failed (${err}); the default German voice was used instead. Pick another voice below.`;
      if (voice) await speakOnce(text, null, pitch);
    }
  }
  function stopSpeech() { if ('speechSynthesis' in window) { speechSynthesis.cancel(); lastCancel = Date.now(); } }
  const sayBtn = (text, d, role) => h('button', { class: 'btn tiny', type: 'button', title: 'Listen', onclick: () => say(text, d, role) }, '🔊');

  /* ---------- progress ---------- */
  const store = () => ctx.getStore();
  const lineKey = (d, l) => `d:${d.id}/${l.id}`;
  const runKey = (d, role) => `D:${d.id}/${role}`;
  const card = (key) => store().cards[key];
  const isDue = (key, now = Date.now()) => card(key) && new Date(card(key).due).getTime() <= now;
  const roleLines = (d, role) => dialogueLines(d).filter((l) => l.role === role);
  const learned = (d, role) => roleLines(d, role).every((l) => card(lineKey(d, l)));
  // How far a line still being learned has come (0 full line … 3 cue only); kept in the synced progress.
  const savedStep = (key) => store().lineSteps?.[key]?.s || 0;
  function saveStep(key, step) {
    const st = store();
    st.lineSteps = st.lineSteps || {};
    if (step === null) delete st.lineSteps[key]; else st.lineSteps[key] = { s: step, t: Date.now() };
    ctx.save();
  }
  function rateCard(key, rating, logQ, correct) {
    const st = store();
    const now = new Date();
    st.cards[key] = ctx.getScheduler().next(st.cards[key] || createEmptyCard(now), now, rating).card;
    st.logs.push({ t: now.toISOString(), q: logQ, unit: key, rating, correct, kind: 'dialogue' });
    if (st.logs.length > ctx.MAX_LOGS) st.logs.splice(0, st.logs.length - ctx.MAX_LOGS);
    ctx.save();
  }
  function dueItems() {
    const items = [];
    for (const d of ctx.dialogues()) {
      for (const l of dialogueLines(d)) if (isDue(lineKey(d, l))) items.push({ kind: 'line', d, line: l, due: new Date(card(lineKey(d, l)).due) });
      for (const r of Object.keys(d.roles)) if (isDue(runKey(d, r))) items.push({ kind: 'run', d, role: r, due: new Date(card(runKey(d, r)).due) });
    }
    return items.sort((a, b) => (a.kind === b.kind ? a.due - b.due : a.kind === 'line' ? -1 : 1));
  }
  function stats() {
    const ds = ctx.dialogues();
    const keys = ds.flatMap((d) => [...dialogueLines(d).map((l) => lineKey(d, l)), ...Object.keys(d.roles).map((r) => runKey(d, r))]);
    const upcoming = keys.filter(card).map((k) => new Date(card(k).due).getTime()).filter((t) => t > Date.now()).sort((a, b) => a - b)[0];
    return { count: ds.length, due: dueItems().length, upcoming };
  }

  /* ---------- home ---------- */
  function renderHome() {
    s = null; keyHandler = null; selfKeys = null; stopSpeech();
    ctx.setView('dialogues');
    meta.textContent = '';
    const ds = ctx.dialogues();
    const st = stats();
    // Categories in the order they first appear; the last one chosen is remembered on this device.
    const cats = [...new Set(ds.map((d) => d.category || 'General'))];
    const cat = cats.includes(prefs.category) ? prefs.category : cats[0];
    const dueIn = (c) => dueItems().filter((x) => x.d.category === c).length;
    put(app,
      h('p', { class: 'crumb' }, h('a', { href: '#', onclick: (e) => { e.preventDefault(); ctx.go(''); } }, '← Start')),
      h('section', { class: 'card' },
        h('h1', {}, 'Dialoge'),
        h('p', { class: 'muted' }, 'Learn a role line by line, then play the whole scene. The app reads your partner’s lines aloud.'),
        h('div', { class: 'row' },
          h('button', { class: 'btn primary big', disabled: !st.due, onclick: startReview }, st.due ? `Start review (${st.due})` : 'Nothing due'),
          !st.due && st.upcoming ? h('span', { class: 'muted' }, `Next review in ${formatInterval(st.upcoming - Date.now())}`) : null)),
      cats.length > 1 ? h('div', { class: 'row dlg-cats', role: 'tablist' }, cats.map((c) => h('button', {
        class: `btn${c === cat ? ' primary' : ''}`, role: 'tab', 'aria-selected': String(c === cat),
        onclick: () => { setPrefs({ category: c }); renderHome(); },
      }, c, h('span', { class: 'cat-count' }, ` ${ds.filter((d) => d.category === c).length}`), dueIn(c) ? h('span', { class: 'cat-due' }, ` · ${dueIn(c)} due`) : null))) : null,
      ds.length ? ds.filter((d) => d.category === cat).map(dialogueCard) : h('section', { class: 'card' }, h('h2', {}, 'No dialogues yet'),
        h('p', { class: 'muted' }, 'Add a dialogue to data/dialogues.json or to your private repository.')),
      renderPrefs(),
      ctx.warnings().length ? h('section', { class: 'card' }, h('details', {}, h('summary', {}, `Content check: ${ctx.warnings().length} issue(s)`),
        h('ul', { class: 'warnings' }, ctx.warnings().map((w) => h('li', {}, w))))) : null);
  }
  function dialogueCard(d) {
    const roles = Object.keys(d.roles);
    return h('section', { class: 'card dlg-card' },
      h('div', { class: 'ex-head' }, h('h2', {}, d.title, d.private ? ' 🔒' : ''), h('span', { class: 'muted small' }, `${d.lines.length} lines`)),
      d.task ? h('p', { class: 'dlg-task' }, d.task) : null,
      d.situation ? h('p', { class: 'muted', lang: 'de' }, d.situation) : null,
      d.points?.length ? h('details', { class: 'dlg-points' }, h('summary', {}, 'Aufgabe'),
        h('ul', { lang: 'de' }, d.points.map((p) => h('li', {}, p)))) : null,
      h('div', { class: 'row' }, h('button', { class: 'btn', onclick: () => startRead(d) }, 'Read-through')),
      h('table', { class: 'rules dlg-roles' }, h('tbody', {}, roles.map((r) => {
        const ls = roleLines(d, r);
        const known = ls.filter((l) => card(lineKey(d, l))).length;
        const done = known === ls.length;
        const rc = card(runKey(d, r));
        const started = ls.some((l) => !card(lineKey(d, l)) && store().lineSteps?.[lineKey(d, l)]);
        const status = !known && !started ? 'not started' : !done ? `${known}/${ls.length} lines learned`
          : rc ? (isDue(runKey(d, r)) ? 'review due' : `next run in ${formatInterval(new Date(rc.due) - Date.now())}`) : 'lines learned – do a full run';
        return h('tr', {},
          h('td', {}, h('b', {}, d.roles[r]), h('div', { class: 'muted small' }, status)),
          h('td', { class: 'num' }, h('div', { class: 'dlg-actions' },
            !done ? h('button', { class: 'btn tiny primary', onclick: () => startLearn(d, r) }, known || started ? 'Continue learning' : 'Learn role') : null,
            done ? h('button', { class: 'btn tiny', onclick: () => startRun(d, r, null) }, 'Full run') : null,
            done && d.variants?.length ? h('button', { class: 'btn tiny', onclick: () => startRun(d, r, pickVariant(d, r, true)) }, 'Variation') : null)));
      }))));
  }
  function renderPrefs() {
    const vs = germanVoices();
    return h('section', { class: 'card settings' },
      h('details', { open: ctx.isOpen('dlg-prefs'), ontoggle: (e) => ctx.setOpen('dlg-prefs', e.target.open) },
        h('summary', {}, 'Dialogue settings (this device)'),
        h('label', {}, 'Answer by',
          h('select', { onchange: (e) => { setPrefs({ mode: e.target.value }); renderHome(); } },
            [['speak', 'Speaking (microphone)'], ['type', 'Typing'], ['reveal', 'Saying it, then revealing']].map(([v, t]) =>
              h('option', { value: v, selected: mode() === v, disabled: v === 'speak' && !SR }, t)))),
        !SR ? h('p', { class: 'muted small' }, 'This browser has no speech recognition (Firefox doesn’t). Use Chrome, Edge or Safari to answer by speaking.') : null,
        mode() === 'speak' ? h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: prefs.auto, onchange: (e) => setPrefs({ auto: e.target.checked }) }),
          ' Hands-free: listen automatically after each cue, check, and move on when right') : null,
        h('label', {}, 'New lines per learning session',
          h('select', { onchange: (e) => setPrefs({ perSession: Number(e.target.value) }) },
            [2, 3, 4, 6, 0].map((v) => h('option', { value: v, selected: Number(prefs.perSession) === v }, v ? String(v) : 'All')))),
        h('label', {}, 'Speed',
          h('select', { onchange: (e) => setPrefs({ rate: Number(e.target.value) }) },
            [0.7, 0.85, 1].map((v) => h('option', { value: v, selected: Number(prefs.rate) === v }, `${v}×`)))),
        vs.length ? [0, 1].map((i) => h('label', {}, i ? 'Voice for the second role' : 'Voice for the first role',
          h('span', { class: 'row' },
            h('select', { onchange: (e) => { setPrefs({ voices: { ...prefs.voices, [i]: e.target.value } }); speechError = null; renderHome(); } },
              vs.map((v) => h('option', { value: v.name, selected: voiceByIndex(i)?.name === v.name }, `${v.name} (${v.lang})${{ f: ' · female', m: ' · male' }[genderOf(v)] || ''}${v.localService === false ? ' · online' : ''}`))),
            h('button', { class: 'btn tiny', type: 'button', onclick: async () => {
              await say(i ? 'Und ich spreche die zweite Rolle.' : 'Hallo, ich spreche die erste Rolle.', null, null, i);
              if (speechError) renderHome();
            } }, '▶ Test'))))
          : null,
        vs.length && voiceByIndex(0)?.name === voiceByIndex(1)?.name ? h('p', { class: 'muted small' },
          vs.length === 1 ? 'This computer has only one German voice, so the second role uses it at a different pitch. For a real second voice, add one: Windows → Settings → Time & language → Speech → Add voices; macOS → System Settings → Accessibility → Spoken Content → System voice → Manage Voices.'
            : 'Both roles use the same voice, so the second role is spoken at a different pitch. Pick different voices to hear two people.') : null,
        !vs.length ? h('p', { class: 'muted small' }, 'No German voice found on this device – partner lines are shown but not read aloud.') : null,
        speechError ? h('p', { class: 'sync-error' }, speechError) : null));
  }

  /* ---------- sessions ---------- */
  // replace: chain from one session into the next (e.g. learning → full run) without a second history entry.
  function begin(sess, replace = false) {
    s = sess;
    history[replace ? 'replaceState' : 'pushState']({ session: true }, '', `#dialoge/${sess.kind}`);
    ctx.setView('dialogue-session');
    next();
  }
  const leave = () => {
    stopSpeech();
    keyHandler = null;
    if (history.state?.session) history.back(); // hashchange → home
    else ctx.go('#dialoge');
  };
  function next() {
    const item = s.queue.shift();
    if (!item) return s.finish ? s.finish() : renderDone();
    s.item = item;
    s.done = (s.done || 0) + 1;
    meta.textContent = `${s.label} · ${s.done}/${s.done + s.queue.length}`;
    if (item.kind === 'say') return renderLine(item);
    if (item.kind === 'listen') return renderListen(item);
  }
  function renderDone(text = 'Well done.') {
    keyHandler = null; stopSpeech();
    meta.textContent = '';
    put(app, h('section', { class: 'card' }, h('h1', {}, 'Fertig! 🎉'), h('p', {}, text),
      h('button', { class: 'btn primary', onclick: leave }, 'Back to Dialoge')));
    keyHandler = leave;
  }

  // Read-through: the whole scene, partner and own lines alike, with play buttons.
  function startRead(d) {
    let showEn = false;
    const lines = dialogueLines(d);
    const body = h('div');
    let playing = false;
    const draw = () => put(body, lines.map((l, i) => h('div', { class: `script-line role-${roleIndex(d, l.role)}`, 'data-i': i },
      h('span', { class: 'speaker' }, d.roles[l.role]), h('span', { class: 'line-text', lang: 'de' }, l.text), ' ', sayBtn(l.text, d, l.role),
      showEn && l.en ? h('div', { class: 'translation' }, l.en) : null)));
    draw();
    const playAll = async () => {
      if (playing) { playing = false; stopSpeech(); return; }
      playing = true;
      for (let i = 0; i < lines.length && playing; i++) {
        body.querySelectorAll('.script-line').forEach((el, k) => el.classList.toggle('now', k === i));
        await say(lines[i].text, d, lines[i].role);
      }
      playing = false;
      body.querySelectorAll('.script-line').forEach((el) => el.classList.remove('now'));
    };
    history.pushState({ session: true }, '', '#dialoge/read');
    ctx.setView('dialogue-session');
    s = { kind: 'read' };
    meta.textContent = 'Read-through';
    put(app, h('section', { class: 'card' },
      h('h1', {}, d.title),
      d.situation ? h('div', { class: 'context', lang: 'de' }, d.situation) : null,
      h('div', { class: 'row' },
        h('button', { class: 'btn primary', onclick: playAll }, '▶ Play all / stop'),
        lines.some((l) => l.en) ? h('button', { class: 'btn', onclick: () => { showEn = !showEn; draw(); } }, 'Translation on/off') : null),
      h('div', { class: 'script' }, body),
      h('div', { class: 'row' }, h('button', { class: 'btn ghost', onclick: leave }, 'Back'))));
    keyHandler = null;
  }

  // Learning a role: passes over the role's lines; each correct answer moves a line one step up, a wrong one a step down.
  // A line that passes "cue only" is learned and gets its FSRS card. Each line's step is saved as you go, so you can
  // stop at any point; a session takes the next few unlearned lines of the role (Dialogue settings → per session).
  function startLearn(d, role, replace = false) {
    const lines = dialogueLines(d);
    const left = lines.filter((l) => l.role === role && !card(lineKey(d, l)));
    const n = Number(prefs.perSession) || left.length;
    const todo = left.slice(0, n);
    const step = Object.fromEntries(todo.map((l) => [l.id, savedStep(lineKey(d, l))]));
    const pass = () => todo.filter((l) => !card(lineKey(d, l))).map((l) => ({ kind: 'say', d, role, lines, line: l, step: step[l.id], learn: true }));
    begin({
      kind: 'learn', label: `Learning: ${d.roles[role]}`, d, role, step, queue: pass(),
      onAnswer(item, ok) {
        step[item.line.id] = ok ? Math.min(3, item.step + 1) : Math.max(0, item.step - 1);
        if (ok && item.step === 3) { saveStep(lineKey(d, item.line), null); rateCard(lineKey(d, item.line), Rating.Good, `${d.id}/${item.line.id}`, true); }
        else saveStep(lineKey(d, item.line), step[item.line.id]);
      },
      finish() {
        const more = pass();
        if (more.length) { s.queue = more; return next(); }
        keyHandler = null;
        meta.textContent = '';
        const rest = lines.filter((l) => l.role === role && !card(lineKey(d, l))).length;
        if (rest) {
          put(app, h('section', { class: 'card' },
            h('h1', {}, `${todo.length} new ${todo.length === 1 ? 'line' : 'lines'} learned`),
            h('p', {}, `${rest} ${rest === 1 ? 'line' : 'lines'} of ${d.roles[role]} still to learn. The ones you learned come back for review when they're due.`),
            h('div', { class: 'row' },
              h('button', { class: 'btn primary', onclick: () => startLearn(d, role, true) }, 'Next lines'),
              h('button', { class: 'btn ghost', onclick: leave }, 'Stop for today'))));
          keyHandler = leave;
          return;
        }
        put(app, h('section', { class: 'card' },
          h('h1', {}, 'Role learned 🎭'),
          h('p', {}, `You know all lines of ${d.roles[role]}. Now play the whole scene without help.`),
          h('div', { class: 'row' },
            h('button', { class: 'btn primary', onclick: () => startRun(d, role, null, false, true) }, 'Full run now'),
            h('button', { class: 'btn ghost', onclick: leave }, 'Later'))));
      },
    }, replace);
  }

  // Full run: partner lines are read aloud, every own line from memory (cue only). Its result rates the run card.
  function pickVariant(d, role, forceVariant = false) {
    const opts = [null, ...(d.variants || []).map((v) => v.id)];
    const n = store().logs.filter((l) => l.unit === runKey(d, role)).length;
    if (forceVariant) return opts.slice(1)[n % (opts.length - 1)];
    return opts[n % opts.length];
  }
  function startRun(d, role, variantId, review = false, replace = false) {
    const variant = variantId ? d.variants.find((v) => v.id === variantId) : null;
    const lines = dialogueLines(d, variantId);
    const key = runKey(d, role);
    const counts = !card(key) || review; // first run creates the card; later runs only count when due
    const missed = [];
    begin({
      kind: 'run', label: variant ? 'Variation run' : 'Full run', d, role, variant, missed, run: true,
      queue: lines.map((l) => (l.role === role ? { kind: 'say', d, role, lines, line: l, step: 3, run: true } : { kind: 'listen', d, role, lines, line: l })),
      onAnswer(item, ok) { if (!ok) missed.push(item.line); },
      finish() {
        const own = lines.filter((l) => l.role === role).length;
        const suggested = !missed.length ? Rating.Good : missed.length === 1 && own > 2 ? Rating.Hard : Rating.Again;
        keyHandler = null;
        meta.textContent = '';
        const finishRun = (rating) => {
          if (counts) {
            rateCard(key, rating, `${d.id}/run:${role}${variantId ? `:${variantId}` : ''}`, !missed.length);
            // Lines missed in a counted run come back as line reviews soon.
            missed.forEach((l) => { if (card(lineKey(d, l))) rateCard(lineKey(d, l), Rating.Again, `${d.id}/${l.id}`, false); });
          }
          leave();
        };
        const now = new Date();
        const preview = ctx.getScheduler().repeat(card(key) || createEmptyCard(now), now);
        put(app, h('section', { class: 'card' },
          h('h1', {}, missed.length ? 'Run finished' : 'Perfect run 🎭'),
          h('p', {}, `${own - missed.length} of ${own} lines right.`),
          missed.length ? h('div', {}, h('p', { class: 'muted' }, 'To practise again:'),
            h('ul', {}, missed.map((l) => h('li', { lang: 'de' }, l.text)))) : null,
          counts ? [
            h('p', { class: 'muted small' }, 'How did the scene go? The suggestion is highlighted.'),
            h('div', { class: 'ratings' }, RATINGS.map((r) => h('button', {
              class: `rate ${r.cls}${r.value === suggested ? ' suggested' : ''}`, onclick: () => finishRun(r.value),
            }, h('b', {}, r.name), h('small', {}, formatInterval(new Date(preview[r.value].card.due) - now)))))]
            : [h('p', { class: 'muted small' }, 'Practice run – the schedule is unchanged.'), h('button', { class: 'btn primary', onclick: leave }, 'Back to Dialoge')]));
        keyHandler = () => (counts ? finishRun(suggested) : leave());
      },
    }, replace);
  }

  // Review: due lines one by one (cue only; a miss gets the half-words step, then cue only again), then due runs.
  function startReview() {
    const items = dueItems();
    const runs = items.filter((x) => x.kind === 'run');
    const startRunFromReview = (r) => startRun(r.d, r.role, pickVariant(r.d, r.role), true, true);
    const queue = items.filter((x) => x.kind === 'line').map((x) => ({ kind: 'say', d: x.d, role: x.line.role, lines: dialogueLines(x.d), line: x.line, step: 3, review: true }));
    begin({
      kind: 'review', label: 'Review', queue,
      onAnswer(item, ok) {
        if (item.review) {
          rateCard(lineKey(item.d, item.line), ok ? (item.hinted ? Rating.Hard : Rating.Good) : Rating.Again, `${item.d.id}/${item.line.id}`, ok);
          if (!ok) s.queue.unshift({ ...item, review: false, step: 2 }, { ...item, review: false, step: 3 });
        }
      },
      finish() {
        const r = runs.shift();
        if (r) return startRunFromReview(r);
        renderDone('All due lines and scenes reviewed.');
      },
    });
  }

  /* ---------- one turn ---------- */
  // The scene so far: the previous lines (variant direction above), so every answer has its cue.
  function scriptSoFar(item, count = 3) {
    const idx = item.lines.findIndex((l) => l.id === item.line.id);
    const from = item.run ? 0 : Math.max(0, idx - count);
    return item.lines.slice(from, idx).map((l) => h('div', { class: `script-line role-${roleIndex(item.d, l.role)}${l.role === item.role ? ' own' : ''}` },
      h('span', { class: 'speaker' }, item.d.roles[l.role]), h('span', { class: 'line-text', lang: 'de' }, l.text)));
  }
  function head(item) {
    const v = s.variant;
    return [
      h('div', { class: 'ex-head' },
        h('div', {}, h('span', { class: 'tag type' }, item.d.title), h('span', { class: 'tag' }, `Role: ${item.d.roles[item.role]}`)),
        h('span', { class: 'muted small' }, item.kind === 'say' && !item.run ? STEPS[item.step] : s.label)),
      v ? h('div', { class: 'context direction', lang: 'de' }, h('b', {}, 'Diesmal: '), v.direction)
        : item.d.situation && (s.done === 1 || !item.run) ? h('div', { class: 'context', lang: 'de' }, item.d.situation) : null,
    ];
  }
  // A partner line in a run: shown and read aloud, then on to the next line.
  function renderListen(item) {
    const l = item.line;
    put(app, h('section', { class: 'card' }, head(item),
      h('div', { class: 'script' }, scriptSoFar(item),
        h('div', { class: `script-line role-${roleIndex(item.d, l.role)} now` }, h('span', { class: 'speaker' }, item.d.roles[l.role]), h('span', { class: 'line-text', lang: 'de' }, l.text))),
      h('div', { class: 'row' }, h('button', { class: 'btn ghost', onclick: leave }, 'Exit'))));
    const token = s;
    say(l.text, item.d, l.role).then(() => { if (s === token && s.item === item) next(); });
    keyHandler = () => { stopSpeech(); next(); };
  }

  function renderLine(item) {
    const l = item.line;
    const idx = item.lines.findIndex((x) => x.id === l.id);
    const cue = idx > 0 ? item.lines[idx - 1] : null;
    const answers = [l.text, ...(l.accepted || [])];
    const shown = item.step === 0 ? l.text : item.step === 1 ? firstLetters(l.text) : item.step === 2 ? halfHidden(l.text, `${item.d.id}/${l.id}`) : null;
    const feedback = h('div');
    const m = mode();
    let checked = false;
    let hinted = false;

    const inp = textInput({ class: 'blank wide', 'aria-label': 'Your line', placeholder: m === 'speak' ? 'Tap 🎤 and say your line (you can edit the text)' : 'Type your line…' });
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); check(); } });
    let alternatives = [];
    const mic = m === 'speak' ? h('button', { class: 'btn mic', type: 'button', onclick: () => listen() }, '🎤 Speak') : null;
    const hintBtn = item.step === 3 && !item.run ? h('button', { class: 'btn tiny ghost', type: 'button', onclick: () => {
      hinted = true; hintBtn.remove(); add(lineBox, h('div', { class: 'mask', lang: 'de' }, firstLetters(l.text)));
    } }, 'First letters') : null;
    const lineBox = h('div', { class: `script-line role-${roleIndex(item.d, l.role)} own now` },
      h('span', { class: 'speaker' }, `${item.d.roles[l.role]} (you)`),
      shown ? h('span', { class: 'mask', lang: 'de' }, shown, item.step === 0 ? [' ', sayBtn(l.text, item.d, l.role)] : null)
        : h('span', { class: 'muted' }, '… your line'),
      l.hint ? h('div', { class: 'muted small', lang: 'de' }, 'Hinweis: ', l.hint) : null,
      item.step === 3 && l.changed && s.variant ? h('div', { class: 'muted small' }, 'This line changes in this variation.') : null);

    let rec = null;
    function listen() {
      if (!SR || checked) return;
      if (rec) { rec.stop(); return; }
      stopSpeech();
      rec = new SR();
      rec.lang = 'de-DE'; rec.interimResults = true; rec.maxAlternatives = 3; rec.continuous = false;
      mic.textContent = '■ Listening…'; mic.classList.add('on');
      let final = false;
      rec.onresult = (e) => {
        const r = e.results[e.results.length - 1];
        inp.value = Array.from(e.results).map((x) => x[0].transcript).join(' ').trim();
        if (r.isFinal) { final = true; alternatives = Array.from(r).map((a) => a.transcript); }
      };
      rec.onerror = (e) => { if (e.error !== 'no-speech' && e.error !== 'aborted') add(feedback, h('p', { class: 'sync-error' }, `Speech recognition: ${e.error}`)); };
      rec.onend = () => {
        rec = null;
        if (!mic.isConnected) return;
        mic.textContent = '🎤 Speak again'; mic.classList.remove('on');
        if (final && prefs.auto) check();
      };
      rec.start();
    }

    function check(selfOk) {
      if (checked) return;
      rec?.abort();
      const input = inp.value.trim();
      if (selfOk === undefined && m !== 'reveal' && !input) return;
      // With speech, any of the recogniser's alternatives may match (it often hears a homophone first).
      const heardOk = matches(input, answers) || alternatives.some((a) => matches(a, answers));
      // Speech recognition mishears often, so it never marks a line wrong by itself: you decide.
      if (selfOk === undefined && m === 'speak' && !heardOk) return askSelf(input);
      finalize(selfOk !== undefined ? selfOk : heardOk, input);
    }

    // The recogniser heard something else: show what it heard next to the line, and let the learner judge.
    function askSelf(input) {
      checked = true;
      inp.disabled = true; if (mic) mic.disabled = true;
      checkRow.hidden = true;
      const d = input.split(/\s+/).length > 1 ? wordDiff(input, answers) : null;
      const right = h('button', { class: 'btn ok-btn', onclick: () => { checked = false; finalize(true, input); } }, '✓ I said it right');
      const wrong = h('button', { class: 'btn bad-btn', onclick: () => { checked = false; finalize(false, input); } }, '✗ I got it wrong');
      const again = h('button', { class: 'btn ghost', onclick: () => {
        checked = false; inp.disabled = false; inp.value = ''; alternatives = []; if (mic) mic.disabled = false;
        checkRow.hidden = false; put(feedback); keyHandler = () => check(); listen();
      } }, '🎤 Try again');
      put(feedback, h('div', { class: 'feedback' },
        h('div', { class: 'verdict near' }, 'The microphone heard something different. Did you say it right?'),
        h('div', { class: 'diff', lang: 'de' },
          h('div', {}, h('span', { class: 'muted' }, 'Heard: '), d ? d.ops.filter((o) => o.op !== 'add').flatMap((o, k) => [k ? ' ' : '', o.op === 'del' ? h('del', {}, o.w) : o.w]) : input),
          h('div', {}, h('span', { class: 'muted' }, 'Line: '), h('mark', {}, l.text), ' ', sayBtn(l.text, item.d, l.role))),
        h('div', { class: 'row' }, right, wrong, again),
        h('p', { class: 'muted small' }, 'Keys: 1 = right, 2 = wrong, 3 = try again.')));
      keyHandler = null;
      selfKeys = { 1: right, 2: wrong, 3: again };
    }

    function finalize(ok, input) {
      if (checked) return;
      checked = true; selfKeys = null;
      inp.disabled = true; if (mic) mic.disabled = true;
      checkRow.remove();
      inp.classList.add(ok ? 'ok' : 'bad');
      item.hinted = hinted;
      s.onAnswer?.(item, ok);
      const d = !ok && input.split(/\s+/).length > 1 ? wordDiff(input, answers) : null;
      const same = d ? d.ops.filter((o) => o.op === 'same').length : 0;
      const diff = d && same * 2 >= d.ops.filter((o) => o.op !== 'del').length ? h('div', { class: 'diff', lang: 'de' },
        h('div', {}, h('span', { class: 'muted' }, 'Yours: '), d.ops.filter((o) => o.op !== 'add').flatMap((o, k) => [k ? ' ' : '', o.op === 'del' ? h('del', {}, o.w) : o.w])),
        h('div', {}, h('span', { class: 'muted' }, 'Line: '), d.ops.filter((o) => o.op !== 'del').flatMap((o, k) => [k ? ' ' : '', o.op === 'add' ? h('ins', {}, o.w) : o.w]))) : null;
      const nextBtn = h('button', { class: 'btn primary next-btn', onclick: () => { stopSpeech(); next(); } }, 'Next');
      put(feedback, h('div', { class: 'feedback' },
        h('div', { class: `verdict ${ok ? (hinted ? 'near' : 'ok') : 'bad'}` }, ok ? '✓ Right' : '✗ Not quite', hinted && ok ? ' (with hint)' : ''),
        diff || h('div', { class: 'solution', lang: 'de' }, h('mark', {}, l.text), ' ', sayBtn(l.text, item.d, l.role)),
        diff ? h('div', { class: 'row' }, sayBtn(l.text, item.d, l.role)) : null,
        l.note ? h('div', { class: 'explanation', html: md(l.note) }) : null,
        recordButton(l, item.d),
        h('div', { class: 'row' }, nextBtn)));
      nextBtn.focus();
      keyHandler = () => { stopSpeech(); next(); };
      if (ok && prefs.auto && m === 'speak') setTimeout(() => { if (s?.item === item) { stopSpeech(); next(); } }, 1200);
    }

    const checkRow = h('div', { class: 'row' }, h('button', { class: 'btn primary', onclick: () => check() }, 'Check'), hintBtn);
    const answerArea = m === 'reveal'
      ? h('div', { class: 'row' },
        h('button', { class: 'btn primary', onclick: () => { inp.value = '(said aloud)'; put(reveal, h('mark', { lang: 'de' }, l.text)); put(revealBtns,
          h('button', { class: 'btn ok-btn', onclick: () => check(true) }, '✓ I knew it'), h('button', { class: 'btn bad-btn', onclick: () => check(false) }, '✗ I didn’t')); } }, 'Say it, then reveal'))
      : h('div', {}, mic ? h('div', { class: 'row' }, mic) : null, inp, m === 'type' ? umlautKeys() : null,
        checkRow);
    const reveal = h('div', { class: 'solution' });
    const revealBtns = h('div', { class: 'row' });

    put(app, h('section', { class: 'card' }, head(item),
      h('div', { class: 'script' }, scriptSoFar(item), lineBox),
      answerArea, m === 'reveal' ? [reveal, revealBtns] : null,
      feedback,
      h('div', { class: 'row' }, h('button', { class: 'btn ghost', onclick: leave }, 'Exit'))));
    keyHandler = m === 'reveal' ? null : () => check();
    if (m === 'type') inp.focus();
    // Play the partner's cue, then (on the first step) your own line as a model; then listen if hands-free.
    const token = s;
    const current = () => s === token && s.item === item && !checked;
    const seq = [cue && cue.role !== item.role ? cue : null, item.step === 0 ? l : null].filter(Boolean);
    (async () => {
      for (const x of seq) { if (!current()) return; await say(x.text, item.d, x.role); }
      if (current() && m === 'speak' && prefs.auto) listen();
    })();
  }

  // Record yourself saying the line, then hear your recording followed by the app's voice.
  function recordButton(line, d) {
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) return null;
    let mr = null;
    const btn = h('button', { class: 'btn tiny', type: 'button', onclick: async () => {
      if (mr) { mr.stop(); return; }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        const chunks = [];
        mr = new MediaRecorder(stream);
        mr.ondataavailable = (e) => chunks.push(e.data);
        mr.onstop = () => {
          stream.getTracks().forEach((t) => t.stop());
          mr = null;
          btn.textContent = '🎙 Record again';
          const audio = new Audio(URL.createObjectURL(new Blob(chunks, { type: chunks[0]?.type || 'audio/webm' })));
          audio.onended = () => say(line.text, d, line.role);
          audio.play();
        };
        mr.start();
        btn.textContent = '■ Stop recording';
      } catch (e) { btn.textContent = `Microphone: ${e.message}`; }
    } }, '🎙 Record & compare');
    return h('div', { class: 'row' }, btn);
  }

  document.addEventListener('keydown', (e) => {
    if (selfKeys && selfKeys[e.key]?.isConnected && ctx.view() === 'dialogue-session' && !(e.target instanceof HTMLInputElement && !e.target.disabled)) {
      e.preventDefault(); const b = selfKeys[e.key]; selfKeys = null; b.click(); return;
    }
    if (!keyHandler || e.key !== 'Enter' || e.defaultPrevented || ctx.view() !== 'dialogue-session') return;
    if (e.target instanceof HTMLButtonElement || e.target instanceof HTMLSelectElement) return;
    if (e.target instanceof HTMLInputElement && e.target.classList.contains('blank')) return; // handled by the input itself
    e.preventDefault();
    keyHandler();
  });

  return { renderHome, stats };
}
