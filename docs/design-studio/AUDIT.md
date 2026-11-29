# Phase 1: Project audit

**Date:** 2026-11-29 · **Branch:** `claude/elegant-franklin-izhi8e` · **Base commit:** `45f1a85`

## 1. What the repository actually contains

| Item | Finding |
|---|---|
| Files | **One file**: `index.html` (11.8 KB). There is no package manifest, build, backend, database, or tests. |
| Framework | None. Vanilla HTML, CSS and JS in a single file. |
| Screens | **One screen**: "وسيط الأرشفة إلى زوهو" (archive helper for Zoho WorkDrive). It classifies files by branch and type, renames them to a standard pattern, and hands them to WorkDrive through the Web Share API, or downloads renamed copies as a fallback. |
| ERP modules | **None in this repository.** Dashboard, GL, AP/AR, Inventory, POS, Kitchens, HR, Payroll, CRM, Projects, Fixed Assets and Admin are not here, and no other repository you can access contains MUKTASAB ERP code (checked: `daily`, `exam`, `albaroon`). |
| Business data | `localStorage` keys `arch-branch` and `arch-log` on the user's device. No database. |

**Consequence:** Phase 5, the redesign of 20 ERP modules, cannot be carried out here without inventing screens. That would break the execution rules ("never replace working features with static mockups"). This stage therefore applies the design studio to the **one real screen**. It also gives the studio, its skills and its agents a per-module layout catalogue (`.claude/skills/erp-design-system/references/module-patterns.md`), ready for when the ERP code is in a repository this session can reach.

## 2. Function contract of the existing screen (preserved)

| Area | Behaviour | Status after redesign |
|---|---|---|
| Branch picker | 5 branches; choice persisted in `arch-branch` | Kept; same key and format |
| Type picker | 8 document types | Kept |
| Date and note | Date defaults to today; note is cleaned of `\/:*?"<>|`, with spaces turned into `-` | Kept; default-date bug fixed (see D1) |
| Renaming | `{branchKey}_{type}_{date}[_{note}][_{seq}].{ext}` | Kept byte-for-byte; test-verified |
| Folder path | `{branch} / {YYYY-MM} / {type}` | Kept |
| File list | Add multiple files, remove each one | Kept, plus drag-and-drop |
| Send | Web Share with files, or a download fallback | Kept |
| Copy path | Clipboard, with a select-text fallback | Kept |
| Log | Last 50 sends in `arch-log`; 20 shown | Kept; same key and shape |
| Clear | Clears the files, the note and the message | Kept |

All 13 element IDs the original script used are still present (test `contract: all original element IDs present`).

## 3. Defects found in the original screen

| # | Severity | Defect | Evidence | Fix |
|---|---|---|---|---|
| D1 | **High** (data) | The default date used `toISOString()` (UTC). Between 00:00 and 03:00 Riyadh time, files were named and filed under **yesterday's date and folder**. | Test with the clock at 01:30 Riyadh | `today()` uses the local date. Regression test added. |
| D2 | Medium | Mixed Arabic and digits in file names were reordered on screen (`pdf.29-11-2026` instead of `2026-11-29.pdf`), Unicode bidi rule W2. | Screenshot | Each `_` segment and the extension are isolated with `<bdi>` (display only; the name itself is unchanged). |
| D3 | Medium (a11y) | The "Branch" and "Document type" labels were not associated with their chips. The chips were toggle buttons (`aria-pressed`) when the choice is one-of-many, and had no arrow-key support. | Markup review | `role=radiogroup` with `aria-labelledby`, `role=radio` with `aria-checked`, roving tabindex, and arrow, Home and End keys. |
| D4 | Medium (a11y) | The status message (`#msg`) was not announced to screen readers. | Markup review | `role=status` with `aria-live=polite`. |
| D5 | Low (a11y) | The remove button was named only "إزالة" ("Remove"), the same for every file. | Markup review | `aria-label` includes the file name. |
| D6 | Low | Object URLs created for fallback downloads were never revoked (memory leak during long sessions). | Code review | Revoked 4 s after the click. |
| D7 | Low | The log timestamp used `ar-SA`, which defaults to the **Hijri** calendar, inconsistent with the Gregorian document dates. | Code review | New entries use Gregorian with Latin digits. Existing entries are left as stored. |
| D8 | Design | The green accent did not match the approved MUKTASAB Navy + Gold identity. Styling was screen-local, with no shared tokens. | Visual | Moved to the central design system. |
| D9 | Design | Dark mode followed the OS only, with no manual choice. There was no English UI. | Visual | Theme toggle (persisted) and full AR/EN toggle (persisted). |
| D10 | Responsive | Fine at 390px. On desktop the content was a narrow 640px column with no app frame. | Screenshot | App top bar plus a 680px form container. Verified at 390, 768, 1280 and 1440. |

## 4. RTL / LTR

- The original was RTL-only, with physical properties in two places (`margin-left` on `.step` and the bar padding). The new code uses logical properties only.
- File and folder names stay **Arabic in both UI languages**, because they are WorkDrive data, not interface text.

## 5. Duplicates and inconsistencies

Because there is only one screen, there are no duplicate components. The new design system prevents future divergence: tokens, `mk-` components and a gallery.
