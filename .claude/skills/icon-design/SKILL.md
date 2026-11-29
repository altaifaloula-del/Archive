---
name: icon-design
description: Iconography standards for MUKTASAB — icon library choice, sizes, stroke, RTL mirroring, meaning consistency across ERP modules, accessible labelling and status icons. Use when adding, choosing, drawing or reviewing icons, module icons or status indicators.
---

# Icon Design

## Standards

1. **One library:** use **Lucide** (ISC licence; outline, 1.75px stroke, 24px grid), inlined as SVG or through a sprite. Don't mix in Material, FontAwesome or emoji in product UI.
2. **Sizes:** 16px (inline with text), 20px (buttons and inputs), 24px (navigation), 32–48px (module tiles and empty states). Icons inside a button keep a 44px hit area.
3. **Colour:** `currentColor` only, so icons inherit the text and theme. Gold is used only for active or selected navigation.
4. **Meaning is consistent across modules.** Each concept has one icon:

| Concept | Lucide icon | Concept | Lucide icon |
|---|---|---|---|
| Dashboard | `layout-dashboard` | Accounting / GL | `book-open` |
| Journal entry | `notebook-pen` | Payables | `arrow-up-from-line` |
| Receivables | `arrow-down-to-line` | Inventory | `package` |
| Purchasing | `shopping-cart` | Sales | `receipt` |
| POS | `monitor-smartphone` | Restaurant | `utensils` |
| Kitchen | `chef-hat` | HR | `users` |
| Payroll | `wallet` | CRM | `contact` |
| Projects | `kanban-square` | Fixed assets | `building-2` |
| Reports | `file-bar-chart` | Settings | `settings` |
| Archive/upload | `folder-up` | Print | `printer` |

5. **Status icons always accompany colour:** ✓ `check-circle` success, `alert-triangle` warning, `x-circle` error, `info` information.
6. **RTL mirroring:** see `arabic-rtl-design` §5. Mirror with `:dir(rtl) .mk-icon--dir{transform:scaleX(-1)}`.
7. **Accessibility:** decorative icons get `aria-hidden="true"`. An icon-only button needs `aria-label` (in the current language) and a tooltip.
8. **Custom icons:** draw on a 24px grid with 2px padding, a 1.75px stroke and round caps and joins, matching Lucide. Export as an optimised SVG (SVGO) with no fills, transforms or IDs.

## Checklist

- [ ] All icons come from Lucide or match its grid and stroke
- [ ] `currentColor`; correct in dark mode
- [ ] Directional icons mirror in RTL
- [ ] Icon-only buttons have an aria-label and tooltip
- [ ] Status icons paired with colour
- [ ] Concept-to-icon mapping follows the table above
