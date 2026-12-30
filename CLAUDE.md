# Notes for Claude Code

- The app is called **Gefüge** (formerly Deutsch-Trainer). Internal names keep the old spelling on purpose: localStorage keys `grammatik-trainer.*`, the Gist file `grammatik-trainer-progress.json` and the repository names. Renaming them would cut off saved progress, sync or the Pages URL.

- **Start here:** the full handover (architecture, content pipeline, everything made so far, the plan and the owner's level) is `HANDOVER.md` in the private content repo (Shahr94/german-trainer-private).

- Owner's standing instruction: **always fix problems you encounter** (code or content), then report what you fixed.
- Answer checking: spelling and punctuation must not matter. Ignore case, punctuation, hyphens, spacing and ß/ss. Do not ignore letters, since umlauts and endings are the grammar being tested. Small slips in words copied from the source sentence count as "nearly right" (`gradeAnswer` in lib.js, see README); keep that rule conservative. When the owner sends a list of "I was right" answers, add the valid ones as accepted answers.
- **Typed answers must be as short as possible** (owner's rule, any exercise type): only the words being tested, usually 1–2 words per gap, at most about 4. Write rewrites as clozes, with the original sentence in `content.source` and only the changed words as gaps (README → Keep typed answers short). Apply this when converting chapters and when given lessons.
- The owner keeps adding lessons as JSON in the existing format. When given a new one:
  1. Save it as `data/lessons/<name>.json` and register it in `data/lessons.json`.
  2. Add labels for new rule ids to `data/rules.json`.
  3. Review the German. Fix wrong items, add `accepted_answers` for valid alternatives, and fix rule tags that don't match what a gap tests.
  4. Run `node tools/check-content.mjs` and `node --test tests/lib.test.mjs`.
- The app has two sections, Grammatik (`data/lessons.json`) and Wortschatz (`data/vocab.json`, decks in `data/vocab/`). Vocabulary can be word decks (format in README) or exercise lessons in the grammar format with `"section": "wortschatz"` in `data/lessons.json`. Give vocabulary exercises a `topic` (a few broad themes per lesson) so the Topics table stays short. When given words in any format, convert them to that format. Check genders, plurals and verb forms, and add `accepted_answers` for real synonyms.
- The third section, Dialoge (`data/dialogues.json`, files in `data/dialogues/`), has its format in the README. When given a dialogue:
  - check the German
  - add `accepted` answers for real alternatives
  - write variants of the kinds the owner chose: wir/ihr (person), gender or noun, du/Sie, real ↔ unreal (Konjunktiv II)
  - give a `hint` wherever a changed line can't be worked out from the direction alone
  - give it a `category` in `dialogues.json` (General, ÖSD B2, …). ÖSD B2 dialogues are written in-house in the exam's format (Aufgabe 1: in the train, purpose of the trip, then a topic with mutual tips; Aufgabe 3: two opposing statements, arguing, reacting, compromise) with `task` and `points`. Never copy ÖSD model-test texts.
- The **roadmap** (`roadmap.json`, format in the README; grammar levels and Wortschatz levels with `"section": "wortschatz"`) lists every textbook chapter as a stop, including ones not converted yet. When you convert a chapter, use the stop's id as the lesson id so the stop fills in. Gamification (XP, streaks, badges, stars) is derived from the synced store; keep it that way, so devices never disagree.
- **Copyright:** this repository and its site are public. Never put content copied from textbooks or other copyrighted sources here. That goes into the owner's private content repository (layout and setup: README → Private lessons). Validate it with `node tools/check-content.mjs <path-to-private-clone>`. Lesson and deck ids must be unique across both repositories.
- Never rename an existing lesson id, deck id, word_id or question_id, because progress is keyed by them.
- Static site with no build step. It is deployed to GitHub Pages from `main` (repository root).
