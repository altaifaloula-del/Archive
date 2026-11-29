# Quality report: stage 1

**Scope:** design infrastructure (skills, agents, design system) and the redesign of the one existing screen, `index.html` (archive helper).
**Command:** `npm install && npm run test:ui` · **Result: 147 passed, 0 failed, 0 skipped**
**Environment:** headless Chromium (pre-installed Playwright), timezone Asia/Riyadh, served over `http://127.0.0.1`.

## 1. Results by area

| # | Check (Phase 8) | How it was verified | Result |
|---|---|---|---|
| 1 | Existing functions | All 13 original element IDs present. Renaming and folder output compared **side by side with the original commit `45f1a85`** using edge-case input (multi-dot extension, no extension, extra spaces, forbidden characters) | ✅ Identical |
| 2 | Buttons and interactions | Branch and type pickers (click and arrow keys), add and remove files, copy path, send (fallback download), clear, language toggle, theme toggle | ✅ |
| 3 | Forms and validation | Date default, note cleaning, sequence numbering, send disabled with no files | ✅ |
| 4 | RTL / LTR | `dir` matches `lang` in 16 combinations; no untranslated UI strings in EN; WorkDrive names stay Arabic | ✅ |
| 5 | Responsive | No horizontal overflow at 390, 768, 1280 and 1440 (both screens × AR/EN × light/dark = 32 runs); action bar never covers content; all targets ≥ 44px | ✅ |
| 6 | Accessibility | axe-core 4.10.2: **0 serious or critical** on both screens in AR/EN × light/dark. Keyboard radiogroups, live status region, named controls, skip link | ✅ |
| 7 | Performance | See §3 | ✅ within budget |
| 8 | Design standards | No raw hex values in `components.css` (print block excepted on purpose); no physical `left`/`right` spacing; tokens only | ✅ |
| 9 | Defects fixed | D1–D10 in `AUDIT.md`, plus 4 defects found while testing (§2) | ✅ |
| 10 | Report | This file | ✅ |

## 2. Defects found during QA and fixed in this stage

| Defect | Caught by | Fix |
|---|---|---|
| `var t` in the head script collided with `const t` in the page script, so the page did not initialise | First test run (all chips missing) | Head script wrapped in an IIFE |
| The `.mk-alert` `display:flex` overrode `[hidden]`, so an empty status bar was visible | **Screenshot review** (the tests passed) | Global `[hidden]{display:none!important}` and a new test |
| Danger button in dark mode: white on `#F08A80` = 2.42:1 | axe on the gallery | New token `--c-on-danger` (navy text in dark mode) |
| Gallery table scroll region was not keyboard-focusable | axe | `tabindex=0 role=region` (documented in components.css) |
| Disclosure chevron pointed up in RTL | Screenshot review | Direction-aware rotation |

## 3. Performance

| Asset | Before | After |
|---|---|---|
| `index.html` | 11.8 KB | 17.4 KB (adds i18n dictionary, theme, a11y, drag-and-drop) |
| Shared CSS (`tokens` + `components`) | none | 17.8 KB, cached across all future screens |
| JS | inline, about 4 KB | inline, about 8 KB. No framework or dependency |
| Web fonts | 2 families | 3 families (IBM Plex Sans added for Latin and numbers), `display=swap`, preconnect |

The page is well under the 100 KB JS budget in `frontend-quality`.

## 4. Known limits and items not verified

- **The real share sheet** (`navigator.share` with files) cannot run in headless Chromium. Only the fallback path was exercised. Test once on an Android or iOS phone: Send, choose WorkDrive, check the file name.
- **Headless Chromium on Linux renames non-ASCII downloads to `download`.** This affects the original page in the same way. The test checks the file name the page requests. Real Chrome and Safari keep Arabic names, but confirm this on a device.
- **Screen readers** (NVDA or VoiceOver in Arabic) were not run. Only the automated and markup checks were done.
- **Deployment:** `index.html` now loads `design-system/tokens.css` and `components.css`. If the page is hosted (for example on GitHub Pages), the `design-system/` folder must be deployed with it. Opening a lone copy of `index.html` will render unstyled, although it still works.
- **ERP modules (Phase 5):** not present in this repository. See `AUDIT.md` §1.

## 5. Before / after

| Phone (390px) | Desktop (1280px) |
|---|---|
| ![phone](screenshots/before-after-phone.png) | ![desktop](screenshots/before-after-desktop.png) |

Every combination is in `screenshots/after-*`: screen × phone/laptop × ar/en × light/dark.
