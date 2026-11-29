---
name: report-print-design
description: Unified reporting and print design for MUKTASAB — financial statements, ZATCA-compliant tax invoices, account statements, management reports, A4/thermal print CSS, PDF and Excel export. Use when building any report, invoice, statement, voucher, print layout or export feature.
---

# Report & Print Design

Stylesheet: `design-system/print.css` (`.mk-report`). Template: `references/report-template.html`.

## Standards: all reports

1. **Header block:** organisation name and logo, VAT number, branch, report title, period ("For the period …" / "للفترة من … إلى …"), currency, and the print date and time.
2. **Navy rule** under the header, plus a thin gold rule. Table headers are a navy fill (`print-color-adjust:exact`).
3. **Repeat table headers on every page** (`thead{display:table-header-group}`) and avoid breaking rows (`tr{break-inside:avoid}`).
4. **Numbers:** end-aligned, tabular, 2 decimals, thousands separators. Negatives appear **in parentheses** (and may also be red). Subtotals get a single rule and grand totals a double rule.
5. **Comparatives:** current against prior period, with variance and % columns where useful.
6. **Footer:** page X of Y, "Printed by MUKTASAB", the user name, and confidentiality where needed.
7. **Signatures:** Prepared, Reviewed and Approved blocks on financial statements and vouchers.
8. **Paper:** A4 portrait by default; ledgers with more than 6 numeric columns use `.mk-report--landscape`. POS receipts use 80mm thermal (`@page{size:80mm auto;margin:4mm}`, monospace totals).
9. **Fonts:** ≥ 8pt in print. Arabic body text at 10–10.5pt.

## ZATCA tax invoice (Phase 2, simplified and standard)

Required fields: the title "فاتورة ضريبية" or "فاتورة ضريبية مبسطة", seller name, address and VAT no.; invoice no., issue date **and time**; buyer name and VAT no. (for a standard invoice); lines with qty, unit price, VAT rate and VAT amount; total excluding VAT, total VAT and total including VAT; and the **QR code** (TLV base64). Bilingual Arabic/English is recommended, with Arabic mandatory.

## Exports

- **PDF:** prefer server-side rendering (headless Chromium `page.pdf({format:'A4',printBackground:true})`) from the same HTML. Client-side fallback is `window.print()` with `print.css`.
- **Excel:** export raw numbers, not formatted strings, with typed columns (date, number), a frozen header row, a totals row using formulas, and the report parameters in the first rows or a second sheet. CSV must be UTF-8 **with BOM**, or Excel will garble the Arabic.
- File names follow `{Report}_{Branch}_{YYYY-MM-DD}.{ext}`, the same convention as the archive tool.

## Procedure

1. Define the parameters (period, branch, comparison) and the data source.
2. Build the HTML with `.mk-report` from the template and render it on screen with the same markup.
3. Test print preview in Chrome: A4, both directions, a 3+ page dataset (headers repeat, totals not orphaned).
4. Test the PDF and Excel exports and open them in their target apps.

## Checklist

- [ ] Header has org, VAT no., title, period and currency
- [ ] Headers repeat; no broken rows
- [ ] Negatives in parentheses; totals ruled
- [ ] Page X of Y and print timestamp
- [ ] RTL and LTR correct
- [ ] Invoices meet the ZATCA fields and QR requirement
- [ ] Excel numbers are numeric; CSV has a BOM
