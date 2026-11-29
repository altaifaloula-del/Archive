---
name: forms-tables-design
description: Standards for ERP data-entry forms and data tables — field layout, labels, validation, error messaging, numeric input, line-item editors, table density, sorting, filtering, pagination, bulk actions and totals. Use when building or reviewing any form, journal/invoice line editor, list screen, grid or table.
---

# Forms & Tables Design

## Forms: standards

1. **Labels are always visible** above the field (`mk-label`). A placeholder is an example, never the label.
2. **One column** on phones. Use two columns only for naturally paired fields (from and to dates, debit and credit).
3. **Group related fields** with `<fieldset>`/`<legend>` or numbered cards (`mk-step`).
4. **Chip and segment pickers** use `role="radiogroup"` with `role="radio"` and `aria-checked`, plus arrow-key navigation. Toggle buttons (`aria-pressed`) are for independent on/off controls, not one-of-many choices.
5. **Validation:** validate on blur and on submit, not on every keystroke. The error appears beneath the field (`mk-error`), is linked with `aria-describedby`, and the field gets `aria-invalid="true"`. On submit, focus the first invalid field and show a summary for long forms.
6. **Error text says how to fix it:** "Enter an amount greater than zero" (أدخل مبلغًا أكبر من صفر), not "Invalid input".
7. **Numeric fields:** `inputmode="decimal"`, LTR, end-aligned in tables, formatted on blur, and stored unformatted. Show the currency next to the field, not inside the value.
8. **Required and optional:** mark whichever is the minority. MUKTASAB marks *optional* fields: (اختياري) / (optional).
9. **Defaults:** default to today (local date), the user's branch, and the last used value where safe.
10. **Primary action** sits at the end of the form (bottom bar on mobile). Disable it only while a request is in flight (`aria-busy`). Otherwise let the user press it and show the errors.

## Line-item editors (journal, invoice, PO)

- Spreadsheet behaviour: Tab moves to the next cell, Enter on the last cell adds a line, and Ctrl+Delete removes a line with undo.
- A live totals bar shows debit, credit and the difference. Post is blocked while the entry is unbalanced, with the reason shown.
- Account and item pickers are type-ahead comboboxes (code or name), following the ARIA 1.2 combobox pattern.

## Tables: standards

1. **Alignment:** text aligns to the start, numbers to the end (with tabular figures), and dates and codes to the start with isolation.
2. **Header:** sticky, with sortable columns as `<button>` inside `<th aria-sort>`.
3. **Density:** comfortable (48px rows) by default, with a compact (36px) option for accountants.
4. **Totals** go in `<tfoot>`, bold with a top rule. Negatives appear in parentheses and in danger colour.
5. **Filtering:** a search box plus filter chips above the table, with active filters removable. Show "X of Y rows".
6. **Selection and bulk actions:** a checkbox column. A bulk bar appears when rows are selected, with the count.
7. **Pagination:** server-side above 200 rows. Offer 25, 50 or 100 per page, and keep the page in the URL.
8. **Row actions:** use a primary click target per row plus a "⋯" menu. Never rely on hover-only icons.
9. **Empty and loading:** skeleton rows while loading; the empty state gives the next action.
10. **Mobile:** follow the strategy in `responsive-design` §6.

## Checklist

- [ ] Every input has a programmatic label
- [ ] Errors linked with `aria-describedby`; first error receives focus
- [ ] Numeric inputs use the correct `inputmode` and are LTR and formatted
- [ ] Radio-like chips use radiogroup semantics plus arrow keys
- [ ] Tables: numbers end-aligned, sticky header, totals in tfoot
- [ ] Sort state exposed via `aria-sort`
- [ ] Mobile table strategy implemented
