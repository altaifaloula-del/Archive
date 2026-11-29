# MUKTASAB Design System — v1.0

**Identity:** Professional Navy + Gold · **Languages:** Arabic (RTL, primary) and English (LTR) · **Themes:** Light / Dark / System

| File | Purpose |
|---|---|
| `tokens.css` | Every design decision as a CSS custom property (colour, type, spacing, radius, shadow, layout, motion, z-index), with light and dark themes. |
| `components.css` | Reusable `mk-` components built only on tokens and CSS logical properties. |
| `print.css` | Report, invoice and statement print layout (A4, repeating headers, totals, signatures). |
| `gallery.html` | A live reference page for every token and component, in AR/EN and light/dark. Open it in a browser. |

## 1. Brand identity

- **Navy `#0B1F3A`** is the primary colour: primary actions, the top bar, headings and table headers. It means authority and trust.
- **Gold `#C9A227`** is the accent: focus rings, selected states, highlight underlines and step markers. Use it sparingly, on no more than about 10% of a screen.
- On light surfaces, gold text must use `--c-accent-ink` (`#8A6A12`, 5.0:1). Never put `#C9A227` text on white (2.4:1, fails AA).
- In dark mode the primary colour becomes gold-400 on navy-950 (8.9:1), so the main call to action stays visible.

## 2. Colour tokens (semantic, use these and not the primitives)

| Token | Light | Dark | Use |
|---|---|---|---|
| `--c-bg` | `#F5F6F8` | `#0A1424` | Page background |
| `--c-surface` | `#FFFFFF` | `#111D31` | Cards, dialogs |
| `--c-surface-2` | `#F2F5FA` | `#16243B` | Inputs, rows |
| `--c-ink` | `#0B1F3A` | `#E9EDF3` | Body text (16.5:1 and 15.7:1) |
| `--c-muted` | `#5A6577` | `#9AA6B8` | Secondary text (≥ 5.4:1 and 6.8:1) |
| `--c-primary` | navy-900 | gold-400 | Primary action |
| `--c-accent` | gold-500 | gold-400 | Focus and selection |
| `--c-success / warning / danger / info` | AA-verified | AA-verified | Status. Always pair with an icon or text |

Contrast was checked with the WCAG relative-luminance formula. The values are in `docs/design-studio/QUALITY-REPORT.md`.

## 3. Typography

- **Display:** Readex Pro, a geometric Arabic and Latin face, for headings and buttons.
- **Body:** IBM Plex Sans Arabic, which has strong Arabic legibility and a matching Latin.
- **Numbers:** IBM Plex Sans with `tabular-nums`, so figures in financial columns line up.
- **Scale:** 12 / 14 / 16 / 18 / 22 / 28 / 36 px. Body text is 16px; it never goes below 14px on screen or 8pt in print.
- **Line height:** 1.65 for Arabic and 1.55 for English. Arabic ascenders and descenders need the extra space.

## 4. Spacing and layout

- 4px base scale: `--sp-1`=4 … `--sp-12`=48.
- Containers: form 680px, page 1200px, wide 1440px. Side gutter of at least 16px plus the safe-area inset.
- Breakpoints, mobile-first: 480 (phone), 768 (tablet), 1024 (laptop), 1280 (desktop), 1440 (wide).
- Minimum tap target `--tap-min` = 44px.

## 5. Components

App shell: topbar, brand, page header · Card and step marker · Buttons (primary, secondary, ghost, danger, icon) · Fields, labels, hints, errors · Chips (radio-group semantics) · Dropzone · List items · Data table (sticky header, numeric alignment, totals footer) · Badges · Alerts · Toasts · Dialog · KPI tile · Bottom action bar · Empty state · Disclosure · Report and print layout.

## 6. Rules

1. Components use **only** tokens. A raw hex value in a component is a defect.
2. Use **logical properties only**: `margin-inline-start`, never `margin-left`, so RTL and LTR come for free.
3. Numbers, dates, codes, file names and IBANs are wrapped in `<bdi>` or given `unicode-bidi:isolate`.
4. Status is never shown by colour alone. Always add an icon, text or sign; in reports, negatives are shown in parentheses.
5. Theme order: `data-theme` attribute, then the OS preference. Store the choice in `localStorage` key `mk-theme`.
6. Language is stored in `localStorage` key `mk-lang`. Set `<html lang dir>` before first paint to avoid a flash of the wrong direction.
