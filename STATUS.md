---
title: Status
summary: Where the current work stands. Under 30 lines, updated each step.
keywords: status, progress, audit
---

# Status

Current goal: audit every real exam pair through the UI, fix what breaks, walkthrough, then release.

- CMS (63 forms): audited twice on the current build. Key answers match an independent check (2,044 of 2,050
  checkable). Short on questions (garbled screenshots, fix in the layout editor): 1-1, 4-9, 6-1, 6-8, 8-4.
- Pictures: every embedded picture and every picture inside a screenshot was checked against its question's area.
  Pale pictures (smears, skin photos) and the top of a wide ECG are no longer cut off; older imports re-check
  their trim in the background (PAGE_VERSION 4; it only grows).
- Multi-section files count on through the file; review-screen keys, answer-as-text keys, "12C" keys,
  "Case 12:" questions, keys in another order (placed by their opening words) and PowerPoint decks are read.
- Key/content cross-check only acts next to a gap in the key (a lost item number), never on a complete key.
- Known: 1-10's key (scrolled screenshots, no numbers, icon marks) reads about half; 2 phone-size WebKit e2e
  tests fail (Escape doesn't close Lab Values there). Two 660-page scanned NBMEs take 3h+ to OCR.
- Not supported: answers marked by hand-drawn ticks on a scan.
- Text view (branch `text-view`, opt-in under Settings → Questions): real text + radio buttons only when the page
  has a PDF text layer (or OCR ≥ 90 with almost no doubtful words), every choice's text was read, and there is no
  table, columns, text beside a picture or text after the choices; else the page image with the reason shown.
  Highlights are stored by page word index, so they show in both views. Pure logic: `src/lib/textView.ts`.
- Next: merge `text-view` after review, then release.
