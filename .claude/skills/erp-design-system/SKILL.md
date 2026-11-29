---
name: erp-design-system
description: The MUKTASAB Navy+Gold design system — tokens, mk- components, theming and per-module layout patterns. Use whenever writing or changing UI markup or CSS in this repo, choosing colours, spacing or type, adding a component, or deciding the layout for an ERP module (dashboard, ledger, POS, kitchen, HR, reports).
---

# ERP Design System

Source of truth: `design-system/` (`tokens.css`, `components.css`, `print.css`, `README.md`). Live reference: `design-system/gallery.html`.

## Standards

- **Tokens only.** Components reference `--c-*`, `--sp-*`, `--r-*`, `--fs-*`. A raw hex value or px spacing in component CSS is a defect. The only exceptions are the brand primitives inside `tokens.css`.
- **Navy is the primary colour; gold is the accent.** Gold marks focus, selection and emphasis. It is never body text on white; use `--c-accent-ink` instead.
- **Logical properties only:** `inline-start` and `inline-end`, never `left` or `right`.
- **Themes:** `[data-theme]` overrides the OS preference. Store the choice in `localStorage['mk-theme']` and apply it in an inline `<head>` script before paint.
- **Class naming:** `mk-block`, `mk-block__element`, `mk-block--modifier`. State goes in ARIA attributes (`aria-checked`, `aria-invalid`, `aria-busy`), not `is-*` classes, wherever an ARIA attribute exists.

## Adding a component

1. Check `components.css` and the gallery first. Extend an existing component before creating a new one.
2. Write it with tokens and logical properties, and give it hover, focus-visible, disabled and invalid states.
3. Add it to `gallery.html` in AR and EN.
4. Verify it at 390px and 1280px, RTL and LTR, light and dark (see `ui-testing`).
5. Document it in `design-system/README.md` §5.

## Choosing a layout

Modules do **not** share one layout. Read `references/module-patterns.md` and pick the pattern that fits the module's operational needs.

## Checklist

- [ ] No hard-coded colours, spacing or fonts outside `tokens.css`
- [ ] No `left`, `right`, `margin-left` or `padding-right` in new CSS (`grep -nE '(margin|padding)-(left|right)|[^-](left|right):' file`)
- [ ] Works in all four combinations: AR-light, AR-dark, EN-light, EN-dark
- [ ] Component exists in the gallery
- [ ] Tap targets ≥ 44px

## Example

```html
<section class="mk-card">
  <h2 class="mk-card__title"><span class="mk-step">1</span>التصنيف</h2>
  <div class="mk-field">
    <label class="mk-label" for="amt">المبلغ</label>
    <input class="mk-input mk-input--ltr mk-num" id="amt" inputmode="decimal">
  </div>
</section>
```
