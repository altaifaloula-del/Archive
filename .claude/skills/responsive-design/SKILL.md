---
name: responsive-design
description: Responsive layout standards for desktop, laptop, tablet and mobile — mobile-first breakpoints, fluid grids, safe areas, touch targets, responsive tables and navigation. Use when building a layout, fixing overflow or horizontal scroll, adapting a desktop ERP screen to tablet/phone, or testing viewports.
---

# Responsive Design

## Breakpoints (mobile-first, `min-width`)

| Name | Width | Target | Typical layout |
|---|---|---|---|
| base | 0–479 | Phone | 1 column, bottom action bar, drawer navigation |
| sm | 480 | Large phone | 2-column form grids allowed |
| md | 768 | Tablet portrait | Cards 2-up, collapsible sidebar |
| lg | 1024 | Tablet landscape and laptop | Persistent sidebar (264px), tables at full width |
| xl | 1280 | Desktop | Master–detail split |
| 2xl | 1440 | Wide | Wider containers and more dashboard columns |

## Standards

1. **No horizontal page scroll at 320px.** Only data tables may scroll inside `.mk-table-wrap`.
2. **Fluid first:** use `grid-template-columns:repeat(auto-fit,minmax(min(240px,100%),1fr))` before adding media queries.
3. **Safe areas:** `viewport-fit=cover`, plus `env(safe-area-inset-*)` on fixed bars and gutters.
4. **Touch targets:** ≥ 44×44px with ≥ 8px between them, and 56px for POS and KDS.
5. **Fixed bottom bars** must reserve space. The body needs `padding-block-end` greater than or equal to the bar's height, so nothing hides under it.
6. **Tables on phones:** choose one of (a) a horizontal scroll wrapper with a sticky first column, (b) a card list (each row becomes a card with label: value pairs), or (c) priority columns that hide less important columns below md. Never shrink the font below 14px to make a table fit.
7. **Inputs:** font-size ≥ 16px on mobile, so iOS does not zoom. Use the right `inputmode` (`decimal`, `numeric`, `tel`, `email`).
8. **Images and charts:** use `max-inline-size:100%`, and SVG charts with a `viewBox`. Charts reflow; they are not scaled down until unreadable.
9. **Hover is an enhancement.** Every hover action has a tap or focus equivalent.

## Procedure

1. Build the phone layout first, then add `min-width` queries.
2. Test at 320, 390, 768, 1024, 1280 and 1440, in both directions.
3. Run the overflow check from `ui-testing`: `document.documentElement.scrollWidth <= innerWidth`.
4. Check that the fixed bars do not cover the last content.

## Checklist

- [ ] No horizontal scroll at 320, 390 or 768
- [ ] Tap targets ≥ 44px
- [ ] Safe-area insets respected
- [ ] Fixed elements don't cover content
- [ ] Tables have a mobile strategy
- [ ] Mobile inputs ≥ 16px with correct `inputmode`
- [ ] Landscape phone (844×390) is usable
