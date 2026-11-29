---
name: dashboard-design
description: Executive and operational dashboard design for MUKTASAB — KPI selection, layout hierarchy, filters, drill-down, refresh and exception-driven design for owners, finance managers, branch managers and kitchens. Use when building or reviewing any dashboard, KPI board, home screen or monitoring screen.
---

# Dashboard Design

A dashboard answers: "Is everything OK, and if not, where do I look?"

## Standards

1. **Audience first.** Executive dashboards show results such as revenue, net profit, cash and food-cost %, with trend. Operational dashboards show work: open tickets, pending approvals, low stock. Do not mix the two on one screen.
2. **Hierarchy (Z-pattern, mirrored in RTL):**
   - Row 1: 3–6 KPI tiles (`mk-kpi`). Each has a label, a value with unit, a delta against the comparison period with an arrow and sign, and an optional sparkline.
   - Row 2: 2–4 trend or comparison charts.
   - Row 3: exception lists, such as overdue invoices, expiring documents and stock below the reorder point.
3. **Context on every number:** period, branch, currency, and the comparison basis ("vs last month").
4. **Filters** live in one header bar: period, branch and compare-to. They persist per user, and the active filters are always visible.
5. **Drill-down:** every KPI and chart mark links to the filtered report or list behind it.
6. **Exceptions over totals:** highlight what needs action with a badge plus a count; don't make users hunt for anomalies.
7. **Freshness:** show "Last updated hh:mm" and offer a manual refresh. Auto-refresh should be at least 60s (operational) or on demand (executive).
8. **Empty and partial data:** say "No sales recorded for this period", never show a blank chart.
9. **Mobile:** KPIs stack two per row, charts go full width, and exception lists collapse to their top 5 with "View all".

## Saudi restaurant group KPIs (default set)

Net sales · Gross margin % · Food cost % (target ≤ 32%) · Labour cost % · Average ticket · Covers · Cash position · AR > 60 days · VAT payable · Low-stock items.

## Procedure

1. List the decisions the audience makes, and pick the KPIs that inform those decisions.
2. Define each KPI: formula, source, period and target. Show the target as a reference line or badge.
3. Lay out the page following the hierarchy above, then pick chart forms with `data-visualization`.
4. Implement it with real data sources. Never ship hard-coded numbers as if they were live.
5. Test filters, drill-down links, empty states, mobile, RTL and dark mode.

## Checklist

- [ ] ≤ 6 KPIs above the fold, each with period and delta
- [ ] Deltas carry an arrow and a sign, not colour alone
- [ ] Every element drills down
- [ ] Filters are visible and persisted
- [ ] Last-updated time shown
- [ ] Empty, loading and error states
- [ ] Phone layout puts KPIs first
