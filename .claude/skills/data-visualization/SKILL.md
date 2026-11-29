---
name: data-visualization
description: Chart selection and styling for MUKTASAB — choosing chart types for financial and operational data, Navy+Gold chart palette, RTL charts, accessibility, number formatting and annotation. Use before drawing any chart, sparkline, gauge, KPI visual or financial graphic.
---

# Data Visualization

## Choosing the chart

See `references/chart-selection.md`. The short version:
- Trend over time: a **line** chart (bars for ≤ 12 discrete periods).
- Compare categories (branches, items): **horizontal bars**, sorted descending.
- Part-to-whole: a **stacked bar** or a **100% bar**. Use a donut only with ≤ 4 slices, and never a 3D pie.
- Variance (actual against budget): **bullet** or **diverging bar**.
- P&L walk: **waterfall**.
- Distribution: **histogram** or **box** plot.

## Standards

1. **Palette:** `--chart-1` (navy) for the main series and `--chart-2` (gold) for the highlighted or current series, then `--chart-3…6`. Use at most 6 series; group the rest into "Other" (أخرى).
2. **Never colour alone:** pair colour with direct labels, patterns or markers. Label series directly at the line end rather than in a distant legend.
3. **Axes:** bar value axes start at zero. Use thin gridlines in `--c-line`. Label units in the title ("ألف ر.س" / "SAR k").
4. **Numbers:** tabular figures, Western digits, thousands separators, and negatives shown with `−` or parentheses.
5. **RTL:** category order and labels mirror, so the time axis runs right-to-left in Arabic for bar and line charts. Keep this consistent across the product, and say it in the axis title. Numeric value text stays LTR inside `<bdi>`.
6. **Accessibility:** every chart is `role="img"` with an `aria-label` summarising the insight, plus a visually hidden table or a "View data" toggle.
7. **Dark mode:** charts read their colours from CSS variables, so they switch with the theme automatically.
8. **Annotate the insight.** Add a title that states the takeaway ("Food cost rose 1.1 pp in November"), plus reference lines for targets.
9. **Libraries:** prefer inline SVG for simple charts. For complex ones use Chart.js or ECharts, pinned by version and loaded from an allowed CDN; their colours come from `getComputedStyle(root).getPropertyValue('--chart-1')`.

## Checklist

- [ ] Chart form matches the question
- [ ] Bar axes start at zero; units stated
- [ ] ≤ 6 series; direct labels
- [ ] Insight title and an aria-label
- [ ] Data table alternative
- [ ] Correct in RTL, LTR, light and dark
- [ ] No 3D, no pie with more than 4 slices, no dual axes without strong justification
