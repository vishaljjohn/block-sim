# Test Simulator: project rules

**Working style: always follow the "Working style" section at the end** (token-saving: orchestrate and delegate to Haiku/Sonnet/Opus subagents by tier, brief them like contractors, read narrowly, be hands-off). Vishal wants this for everything he builds with Claude.

- 100% client-side static site. **No external requests at runtime**: no CDNs, analytics, fonts, APIs or keys.
  Every library (pdf.js + worker, Tesseract.js + English data) is bundled from node_modules by
  `scripts/prepare-assets.mjs`.
- **No real question content anywhere** in the repo, docs, tests or commits. The demo exam and test fixtures are
  original made-up questions (`scripts/demo-content.mjs`, `scripts/make-fixtures.mjs`).
- **Never commit `/private-test`** (or any `*.pdf`). It is in `.gitignore`; check `git status` before every commit.
  Never quote its content in code, docs, commit messages or reports.
- No exam-publisher or licensing-exam names, logos or trademarks in UI, code or docs: say "board-style".
- No feature for sharing exams or question content between users.
- Run before every commit: `npm run lint && npm test && npm run build && npm run e2e` (all must be green).
- One channel only: work on `main` and push; GitHub Pages publishes it to the live site (`/block-sim/`).
  No beta branch. Bump the version and tag every release (`npm version patch|minor` → `vX.Y.Z`).
- Every storage name comes from `src/config.ts` (`DB_NAME`, `STORAGE_PREFIX`, `TAB_CHANNEL`); never rename them
  (everyone's history lives there) and never hard-code one.
- Data safety: schema changes need a Dexie version bump + a pure migration function + a unit test
  (`tests/unit/core.test.ts`). Never drop or overwrite user data on update.
- When online, opening the app always loads the newest version (pages are network-first; the service worker
  only serves the saved copy offline). The service worker never reloads a page, so an open block is never interrupted.

## Working style

Work in a token-efficient way for this whole project, while still finishing the job properly:

1. **You are the orchestrator, not the worker.** Plan, decide, and review. Hand well-defined pieces to subagents
   (Agent tool, `model` parameter) split by model tier — this saves roughly 60% versus running everything on Opus:
   - **Haiku — routine and research:** fast researcher/scout (find files, grep, read READMEs and repos, summarise),
     indexes, docs scaffolding, renames, simple mechanical edits, running a checker and reporting.
   - **Sonnet — writing and well-specified work:** prose (docs, READMEs, release notes, UI text), plus focused coding
     with a clear spec (one module, one script, one bug), tests, and research write-ups.
   - **Opus — complex reasoning:** architecture and plans, hard or cross-cutting code, tricky debugging, UI/design
     judgement, and reviewing what the cheaper agents produced. The main session stays on Opus as the orchestrator.
   When unsure, start one tier lower and escalate if the result isn't good enough.
2. **Brief subagents like a contractor.** Each starts fresh and knows nothing: give the exact files/folders, the goal,
   constraints (what must not change), how to verify, and what to report back (short: files changed, results, problems).
   Don't paste big context into them; point them at files. Run independent pieces in parallel in the background.
3. **Check, don't redo.** Read the subagent's report and spot-check the diff or run the test; don't re-read everything.
4. **Progressive disclosure for docs.** Every Markdown doc starts with frontmatter (title, summary, keywords).
   Each docs folder has a generated INDEX.md listing title + summary + keywords of every file in it, so you can read
   the index first and only open the files you need. Regenerate indexes with a script, never by hand.
5. **Budgets, checked by a script** (pre-commit hook if the project uses git): max lines per Markdown file, max files
   per folder before splitting into subfolders, max headings per file, max lines per code file, max comment length.
   When something goes over budget, restructure it instead of letting it grow (ask if a budget should change).
6. **Read narrowly.** Search before reading; read the part of a file you need (offsets/ranges), not whole large files.
   Don't re-read files you just wrote. Summarise long tool output instead of keeping it.
7. Be hands-off with me: make sensible decisions without asking, and tell me what you chose at the end.
