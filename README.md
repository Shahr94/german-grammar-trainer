# Deutsch-Trainer

A personal German trainer with two parts: **Grammatik** (grammar exercises) and **Wortschatz** (vocabulary). Reviews are scheduled with FSRS (the vendored [ts-fsrs](https://github.com/open-spaced-repetition/ts-fsrs) library), and progress syncs between devices through a private GitHub Gist.

## Run it locally

```bash
python3 -m http.server 8000
```

Then open http://localhost:8000. Double-clicking `index.html` does not work, because the browser blocks loading the JSON files.

## Adding a lesson

1. Save the exercises as `data/lessons/<name>.json`: a JSON array of exercises (`question_id`, `type`, `target_rules`, `content`, `explanation_markdown`; see `lib.js` for the types: `dynamic_cloze`, `micro_translation`, `syntax_sorting`, `error_correction`, `choice`).
2. Add a line for it to `data/lessons.json`:
   `{ "id": "<name>", "title": "Readable title", "file": "lessons/<name>.json" }`
3. Optionally, add display names for new rule ids to `data/rules.json`.
4. Check the content:
   ```bash
   node tools/check-content.mjs
   ```

**Wortschatz exercises:** a lesson in this same exercise format shows up under Wortschatz instead of Grammatik if its line in `data/lessons.json` has `"section": "wortschatz"`, or if its exercises have `"category": "wortschatz"`. Each vocabulary exercise gets its own FSRS card, because each one tests different words. On the Wortschatz page, exercises are grouped by their optional `"topic"` field, or by their first `target_rule` if there is none.

Question ids only need to be unique within their own file, because progress is stored as `<lesson id>/<question_id>`. Don't rename a lesson id once you've practised it, or its progress will no longer match.

Optional fields for other correct answers: `accepted_answers` (on a cloze gap), `accepted_translations` and `accepted_replacements`.

Optional fields in `content`, for any type:
- `instruction`: replaces the default task line, for example the textbook's own instruction.
- `context`: shown in a grey box above the task, for example the previous lines of a dialogue. ` | ` starts a new line.
- `source` (cloze only): a sentence shown in bold above the gaps, for example the original sentence of a rewrite.
- `word_bank`: a list of words behind a "Show word box" button. Using it counts as a hint, so the suggested rating is Hard. Works for cloze and rewrite exercises.

**Keep typed answers short.** Learners should type only the words the exercise tests, usually 1–2 words per gap and at most about 4. Write a rewrite as a cloze: the original sentence goes in `source`, the rewritten sentence goes in `base_sentence` with only the changed words as gaps, and each gap gets its own `accepted_answers`. Use `micro_translation` only when the whole answer is short. Long typed answers fail on typos and on equally valid word orders, which have nothing to do with the grammar being tested.

**Choice exercises** (`"type": "choice"`) are for meaning and classification tasks where typing doesn't make sense: `{ "question": "…", "options": ["…", "…"], "correct_options": ["…"] }`. Add `"multiple": true` if several options are correct, and `"shuffle": false` to keep the options in their order. Keys 1–9 pick an option.

A wrong rewrite of several words is shown word by word against the closest accepted answer: wrong words are struck through and missing ones highlighted.

## Adding vocabulary

1. Save the words as `data/vocab/<name>.json`, a JSON array of entries like this:
   ```json
   { "word_id": "w001", "german": "die Entscheidung", "english": "decision",
     "plural": "die Entscheidungen", "word_type": "Nomen", "forms": "…",
     "example": "…", "example_translation": "…", "notes": "markdown",
     "accepted_answers": ["…"] }
   ```
   Only `word_id`, `german` and `english` are required. Write nouns with their article; it is checked. Put optional parts in brackets, e.g. `sich entscheiden (für)`, and both forms are accepted.
2. Add it to `data/vocab.json`: `{ "id": "<name>", "title": "Readable title", "file": "vocab/<name>.json" }`
3. Run `node tools/check-content.mjs`.

Each word is one FSRS card (`w:<deck>/<word_id>`). The review shows the English and you type the German. A right word with a missing or wrong article counts as wrong, and the app tells you which article it should be.

## Dialogues

The **Dialoge** section is for learning a role in a dialogue, the way actors learn their lines.

**How it works:**
- **Read-through:** listen to the whole scene, line by line.
- **Learning a role:** each of your lines climbs four steps: full line → first letters → half the words → cue only. A wrong answer moves the line one step down.
- **After learning:** a line that passes "cue only" gets its own FSRS card. A full run of the scene in one role gets one more card.
- **Variation runs:** the same scene with some details changed (who, gender, *du/Sie*, real or unreal). You adapt your lines from memory. Due scene reviews alternate between the original and its variants.
- **Answering:** by speaking, by typing, or by saying it and then revealing. Speaking uses the browser's speech recognition, so it needs Chrome, Edge or Safari, not Firefox. Hands-free mode listens after each cue and moves on automatically. Speech recognition never marks a line wrong by itself: when it hears something different, the app shows what it heard next to the line and you decide (1 = right, 2 = wrong, 3 = try again). Your decision is what goes into the schedule. Learning takes a few new lines per session (Dialogue settings, default 4), and each line's step is saved as you go, so you can stop at any point and continue later, also on another device.
- **Settings per device:** the answer mode, voices and speed are saved on each device and not synced.

**Adding a dialogue:**
1. Save it as `data/dialogues/<id>.json`:
   ```json
   { "situation": "…", "roles": { "V": "Vermieterin", "M": "Mieter/in" },
     "lines": [ { "id": "1", "role": "V", "text": "…", "accepted": ["…"], "en": "…", "note": "…" } ],
     "variants": [ { "id": "wir", "direction": "Sie kommen zu zweit.",
       "lines": { "2": "changed text", "8": { "text": "…", "accepted": ["…"], "hint": "…" } } } ] }
   ```
   Only `roles` and `lines` (with `id`, `role`, `text`) are required. A variant lists only the lines it changes.
   Optional for exam-style dialogues: `"task"` (one line, e.g. "ÖSD B2 · Aufgabe 3: Meinungsaustausch · ca. 5 Minuten") and `"points"` (the task's bullet points, shown under **Aufgabe**).
2. Add it to `data/dialogues.json`: `{ "id": "<id>", "title": "…", "file": "dialogues/<id>.json", "category": "General" }`.
   `category` groups dialogues into tabs on the Dialoge page (default: General). The ÖSD B2 category follows the ÖSD Zertifikat B2 speaking test: Aufgabe 1 (Jemanden kennenlernen und beraten) and Aufgabe 3 (Meinungsaustausch). Aufgabe 2 is a picture description by one speaker, so it isn't a dialogue.

Dialogues from books go in the private repository, with the same layout. Never change a line id once you've practised the dialogue, because progress is stored per line id.

## Private lessons

Content that must not be published (for example exercises copied from a textbook) lives in a separate **private** GitHub repository with the same layout as `data/`:

```
lessons.json   lessons/<name>.json   vocab.json   vocab/<name>.json   rules.json
```

All files are optional. Paths in `lessons.json` and `vocab.json` are relative to the repository root. On each device, open **Private lessons** on the start page and enter the repository (`owner/name`) and a fine-grained token with **Contents: Read-only** on that one repository. The app loads these lessons through the GitHub API and marks them 🔒. Lesson and deck ids must not repeat ids that are already used publicly.

Check public and private content together:

```bash
node tools/check-content.mjs ../german-trainer-private
```

## How scheduling works

- **Cards:** a rule that is the first `target_rule` of 5 or more exercises gets one shared FSRS card. Each review shows a different sentence for it, the least recently seen one. Smaller rules get one card per exercise. A lesson with `"cards": "exercise"` in its `lessons.json` line gives every exercise its own card, whatever its rule; the textbook lessons use this. If added lessons push a rule over 5, its new shared card starts from that rule's existing progress.
- **Checking:** capitalisation, punctuation, hyphens, spacing and ß/ss are ignored. Letters are not, because umlauts and endings are grammar (*lässt*/*lasst*).
- **Nearly right:** in rewrites and in cloze gaps of three or more words, small slips in words *copied from the source sentence* still count. Each one is highlighted and the suggested rating drops to Hard. Allowed:
  - one typo per word, at most 2 per answer: a swapped letter pair, a missing or extra letter, a wrong consonant, or *ae/oe/ue* for *ä/ö/ü*;
  - two neighbouring words swapped, but only a pair taken unchanged from the source.

  Never forgiven:
  - words the learner had to form (words not in the source);
  - endings (the last two letters), vowels (*ei/ie*, *u/ü*) and missing or extra words;
  - word order in exercises whose rule id matches `stellung|satzbau|mittelfeld|position|reihenfolge|wortfolge`, or that set `"strict_order": true` in `content`.

  If an answer has mostly new words (a translation), typos are still forgiven but word order is not. The code is `gradeAnswer` in `lib.js`.
- **I was right:** after a typed answer is marked wrong, the learner can overrule the check. The answer is logged and listed under Settings → *Answers you counted as right* (with Copy list), so valid alternatives can be added to `accepted_answers`.
- **Rating:** the app suggests Again if the answer is wrong, Hard if you used a hint, and Good otherwise. You can override it. Keys 1–4 pick a rating; Enter accepts the suggestion.
- **Practise:** the Practise button on each rule runs through all of that rule's exercises without changing the schedule.
- **Lessons and decks:** you can switch whole lessons or decks off on their section page.
- **Daily limits:** grammar and vocabulary each have their own new-cards-per-day setting.

## Roadmap and progress

The Grammatik page (and the Wortschatz page) can show a **roadmap**: levels (B2 → C1 → C2), split into groups, each made of stops. Define it in `roadmap.json` next to `lessons.json`. A private `roadmap.json` replaces the public one.

```json
{ "levels": [
  { "id": "B2", "title": "B2", "groups": [
    { "title": "Verben", "nodes": [
      { "id": "b2-k01-konjunktiv-2", "title": "K1 Konjunktiv II" },
      { "id": "b2-q20-als-ob", "title": "Q20 Irreale Vergleichssätze", "lessons": ["b2-q20-als-ob"] }
    ] } ] } ] }
```

- **Wortschatz path:** a level with `"section": "wortschatz"` belongs to the Wortschatz page instead, with its own path, current stop and new-card order. Its stops point to vocabulary exercise lessons. Level ids must differ from the grammar ones (for example `"id": "W-B2", "title": "B2"`). Word decks are extras on that path.
- A stop's `lessons` default to `[id]`. You can list stops whose lessons don't exist yet: they show as *coming soon* and don't block the path. When a lesson with that id is added, the stop fills in by itself.
- **Unlocking:** new grammar cards come only from open stops, in roadmap order. A stop is **passed** when every card has been started and 80% are learned (FSRS review state). Then the next stop opens. You can unlock a stop early, and practise any open stop at any time. A passed stop stays passed even if cards lapse later.
- **Extras:** grammar lessons that are not on the roadmap (exam practice, for example) get every third new card. Switch them off on the Grammatik page if you want only the roadmap.
- **Stars:** ★ passed · ★★ every card learned and stable for at least a week · ★★★ stable for a month.
- **XP:** a right answer gives 10 XP, a wrong one 4 (practice: 5 and 2), and dialogue lines count the same way. Passing a stop gives 50 XP, finishing a level 300 XP.
- **Daily goal and streak:** set the daily goal in Settings (default 50 XP). A day counts for the streak when you reach the goal.
- **Study time:** the clock in the top bar shows today's study time. It runs only during a session (grammar, vocabulary or dialogue), while the page is visible and you've given input in the last 2 minutes. Each answer stores the active time since the previous answer (`ms` in the log, at most 10 minutes), so totals sync like everything else. Time on a card you leave without answering is not counted. The start page shows the last 14 days.
- **Badges** are listed on the start page.
- Everything is worked out from the synced progress, so it is the same on every device. When old logs are trimmed, their daily totals are kept (`xpDays`).

## Notebook (Notizbuch)

Personal notes: tips, rules and example sentences you want to keep. They are stored in the progress store
(`notes`), so they sync between devices with the rest of your progress and are part of Export progress.

- **On a card:** press **📝 Note** (or the key **N**) at any point in a review or practice. A note written
  there is linked to the card: it is shown again every time you check that card. After checking,
  **+ explanation** copies the card's explanation into the note. Ctrl+Enter saves, Esc cancels.
- **Notizbuch page** (`#notizen`, a tile on the start page): add free notes, search, filter by `#tag`
  (any `#word` in a note), edit, delete, practise the card a note belongs to (or all of them), copy or
  download as Markdown.
- **Make a card from a note** (🃏 Make card): tap the words to hide. Neighbouring words on one line form one
  gap (at most 4 words, so answers stay short), and punctuation stays outside the gap. Choose Grammatik or
  Wortschatz, and whether the first letter is shown as a hint. The card is a normal FSRS card (key `n:<note id>`,
  rule `own-cards` = "Meine Karten"). Your own new cards come before lesson cards, within the daily new limit.
  After checking, the note is shown. The card keeps its own copy of the words: if you edit the note later,
  the notebook says so, and Edit card can rebuild it from the new text. Remove card keeps the note.
- Sync: each edit stamps the note, and the newer version wins. A deleted note keeps an empty marker so
  another device can't bring it back.

## Design

Bauhaus / Braun look, light and dark. `bauhaus-tokens.css` holds the colour, type and radius tokens (`:root` for light,
`[data-theme="dark"]` and `prefers-color-scheme` for dark) plus `.bauhaus-dot-grid` and `.bauhaus-key`. `bauhaus.js`
draws the line icons, the XP dial, the 17 badge emblems and hardware keys as SVG/DOM; `styles.css` styles the
components on top of the tokens. Colour only marks function: blue = Grammatik / primary / progress, yellow =
Wortschatz / stars, red = Dialoge / streak / wrong, charcoal = Notizbuch, green = right. Small text uses the
`--*-text` variants, which meet WCAG AA in both themes. The header switch stores the theme per device
(`grammatik-trainer.theme` in localStorage, not synced); without a choice the system setting applies.

## Keyboard

Everything works without a mouse:

- **Gaps:** Tab moves from gap to gap (the hint buttons are skipped); typing `?` in a gap shows its hint; Enter checks.
- **Choice cards:** Tab or the arrow keys move between options, and number keys 1–9 pick one directly. Enter picks the focused option and checks. When several answers are right, Space or Enter toggles an option; then Tab to Check and press Enter.
- **Build the sentence:** Enter or Space on a piece moves it; focus stays on the pieces, then moves to Check.
- **After checking:** Enter goes on (Next, or the suggested rating); keys 1–4 choose a rating.
- **N** opens a note on the current card (see Notebook).

## Sync

Open Settings → Sync between devices and paste a GitHub token that has only the `gist` scope. Use the same token on each device. Progress is stored in a private gist called `grammatik-trainer-progress.json` and merged on every sync: the newest review of each card wins, and no review history is lost.

## Tests

```bash
node --test tests/lib.test.mjs
```

```bash
node tools/check-content.mjs
```
