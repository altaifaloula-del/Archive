---
name: ui-testing
description: Automated UI testing for MUKTASAB using the pre-installed Playwright — functional flows, RTL/LTR, light/dark, responsive viewports, overflow, accessibility (axe) and screenshot capture for before/after comparison. Use when testing any screen, after every redesign stage, or when asked to verify UI, run UI tests or take screenshots.
---

# UI Testing

Playwright and Chromium are pre-installed in the cloud environment. Run `npm install` (axe-core only) and then `npm run test:ui`. Do not run `playwright install`, and do not add Playwright to package.json. The suite serves the repo on `http://127.0.0.1:4791`, because `file://` pages lose download names and storage behaves differently there.

## Test matrix (each screen)

| Axis | Values |
|---|---|
| Viewport | 390×844 (phone), 768×1024 (tablet), 1280×900 (laptop), 1440×900 (desktop) |
| Language | `ar` (RTL), `en` (LTR) |
| Theme | light, dark |

## What every screen test asserts

1. **Functional:** each handler in the frontend-quality contract is exercised. Fill forms, select chips, add and remove items, and check the resulting DOM and state.
2. **Direction:** `document.dir` matches the language, and key strings are translated (no Arabic text in EN mode except data).
3. **Overflow:** `document.documentElement.scrollWidth <= innerWidth + 1` at every viewport.
4. **Fixed-bar overlap:** the last content element's bottom is above the action bar's top once scrolled to the end.
5. **Targets:** interactive elements are ≥ 44px tall (POS and KDS: 56px).
6. **Console:** no errors (`page.on('pageerror')`).
7. **Theme:** the computed `--c-bg` differs between light and dark, and the toggle persists across reload.
8. **Accessibility:** axe-core, 0 serious or critical. Load it from `node_modules/axe-core` (a pinned devDependency), falling back to the jsDelivr CDN. If both fail, record "axe skipped" rather than passing silently.
9. **Screenshots:** `docs/design-studio/screenshots/after-{screen}-{viewport}-{lang}-{theme}.png` at deviceScaleFactor 1.
10. **Known headless quirk:** headless Chromium on Linux renames non-ASCII downloads to `download`. Assert the `a.download` value the page sets, not `suggestedFilename()`.

## Procedure

1. Copy `references/ui-test-template.cjs` into `tests/` and adapt the screen's flow.
2. Write the functional test **before** restyling, and run it to establish the baseline.
3. Redesign, then re-run the full matrix.
4. Fix failures. Never weaken an assertion to get a pass.
5. Paste the summary into `docs/design-studio/QUALITY-REPORT.md`.

## Checklist

- [ ] Functional flow covered
- [ ] Full matrix run (4 viewports × 2 languages × 2 themes)
- [ ] 0 overflow, 0 console errors
- [ ] axe 0 serious/critical (or explicitly skipped, with the reason)
- [ ] Screenshots saved
