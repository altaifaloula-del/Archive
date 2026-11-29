---
name: frontend-quality
description: Frontend engineering quality gates for MUKTASAB UI work — preserving business logic during redesigns, safe refactoring, performance budgets, security (XSS, storage), code structure, and release discipline. Use before committing any UI change, when refactoring a screen, or when reviewing frontend code.
---

# Frontend Quality

## Non-negotiables (from the Design Studio execution rules)

1. **Never delete business functionality.** Before a redesign, inventory every function, event handler, element ID read by JS, API call and storage key. After it, prove each one still exists and works.
2. **Never damage data.** Keep `localStorage` keys and data shapes, or write a migration that reads the old key.
3. **No database or schema changes** without a dependency review and explicit approval.
4. **No static mock-ups standing in for features**, and no placeholder buttons. A button either works or does not exist.
5. **Work in controlled stages:** one screen or module per commit, with tests run after each stage.

## Redesign procedure

1. `grep -oE 'getElementById\("[^"]+"\)|\$\("[^"]+"\)' file`, then save the ID list as the **contract**.
2. List the functions and handlers. Write or extend a Playwright test that exercises them **before** you change markup.
3. Restyle using `mk-` components. Keep the IDs, or update the JS and tests in the same commit.
4. Run the tests in both languages and both themes, then diff the contract.
5. Take before and after screenshots and record them in the quality report.

## Code standards

- **Security:** build dynamic DOM with `textContent` or `createElement`. Never put user or file data in `innerHTML`. Wrap every `localStorage` access in try/catch. Revoke object URLs after use.
- **Structure:** keep state in one object, render from state, and use event handlers that do not depend on element order.
- **i18n:** no user-facing literal outside the dictionary.
- **Dates:** local dates (`localISODate()`), never UTC slices.
- **Performance budget per screen:** ≤ 100 KB of JS (gzip), ≤ 2 web-font families, LCP < 2.5 s on 4G, INP < 200 ms, CLS < 0.1. Use `font-display:swap` and preconnect to font hosts.
- **CSS:** tokens only, logical properties, and no `!important` except reduced-motion and print.
- **Dependencies:** pin exact versions; allowed CDNs only; no framework added to a vanilla page without an architecture decision.

## Review checklist

- [ ] Contract (IDs, handlers, storage keys) is preserved
- [ ] Tests pass: AR, EN, light, dark, mobile, desktop
- [ ] No `innerHTML` with dynamic data
- [ ] Storage access guarded; keys unchanged or migrated
- [ ] Object URLs revoked; no leaked listeners
- [ ] Performance budget met
- [ ] Quality report updated
