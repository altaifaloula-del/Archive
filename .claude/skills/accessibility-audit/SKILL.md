---
name: accessibility-audit
description: WCAG 2.2 AA accessibility audit procedure for MUKTASAB screens — automated axe checks, keyboard, screen reader (Arabic and English), contrast, focus, target size, motion and forms. Use when auditing a screen, before marking any UI work done, or when asked about a11y, contrast, keyboard or screen-reader support.
---

# Accessibility Audit (WCAG 2.2 AA)

## Procedure

1. **Automated:** run axe-core through Playwright (`ui-testing/references/ui-test-template.cjs`). Zero serious or critical violations is required.
2. **Keyboard:** unplug the mouse. Tab through the whole screen and check that:
   - focus is always visible (gold ring, `--c-focus`);
   - tab order follows visual order, which in RTL runs right to left;
   - every action is reachable, Esc closes dialogs, and arrow keys work inside radiogroups;
   - nothing traps focus except an open modal.
3. **Screen reader:** use NVDA or VoiceOver in Arabic and English. Check that headings are meaningful and in order (h1 → h2), landmarks exist (`header`, `main`, `nav`), buttons have names, and status messages are announced through `aria-live="polite"` (`role="alert"` only for errors).
4. **Contrast:** text ≥ 4.5:1 and large text or UI parts ≥ 3:1, in **both** themes. The verified pairs are in `design-system/README.md`.
5. **Target size:** ≥ 24×24px (2.5.8 AA). The MUKTASAB standard is 44px.
6. **Forms:** labels, required/optional marking, errors linked, and `autocomplete` attributes.
7. **Zoom and reflow:** at 200% browser zoom and at 320px width there is no loss of content and no 2-D scrolling.
8. **Motion:** honour `prefers-reduced-motion`, and nothing flashes more than 3 times per second.
9. **Language:** `<html lang>` is correct. Fragments in the other language get their own `lang` attribute.

## Common ERP defects and their fixes

| Defect | Fix |
|---|---|
| Group label "الفرع" not tied to its chips | `role="radiogroup" aria-labelledby` |
| "×" remove button with no name | `aria-label="إزالة ملف X"` |
| Toast not announced | Container `aria-live="polite"` |
| Status shown only by red or green | Add an icon and text |
| Disabled submit with no explanation | Keep it enabled and show errors, or describe the reason |
| Hidden file input not focusable | Make the visible label focusable, or keep the input in the tab order and visually hidden |

## Checklist (report each as Pass, Fail or N/A)

- [ ] axe: 0 serious/critical
- [ ] Keyboard-only path completes the main task
- [ ] Visible focus everywhere
- [ ] Headings and landmarks
- [ ] Names for every control
- [ ] Live regions for async messages
- [ ] Contrast in light and dark
- [ ] Targets ≥ 24px (44px for MUKTASAB)
- [ ] Reflow at 320px and 200% zoom
- [ ] Reduced motion honoured
- [ ] `lang` and `dir` correct
