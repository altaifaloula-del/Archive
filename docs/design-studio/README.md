# MUKTASAB Design Studio

The UI/UX engineering department for MUKTASAB: design system, skills, agents, tests and reports.

## Map

| Deliverable | Location |
|---|---|
| Audit (Phase 1) | `docs/design-studio/AUDIT.md` |
| 12 design skills (Phase 2) | `.claude/skills/*/SKILL.md` |
| 8 specialist agents (Phase 3) | `.claude/agents/*.md` |
| Design system (Phase 4) | `design-system/`, with a live gallery at `design-system/gallery.html` |
| Redesigned screen (Phase 5) | `index.html` (archive helper) |
| Responsive AR/EN, light/dark (Phase 6) | Built into the design system and `index.html`, and tested |
| Reporting system (Phase 7) | `design-system/print.css`, `.claude/skills/report-print-design/` (A4 template, ZATCA invoice rules, PDF and Excel export standards) |
| Automated UI tests (Phase 8) | `tests/ui.test.cjs`, run with `npm run test:ui` |
| Before / after and quality report | `docs/design-studio/QUALITY-REPORT.md` and `screenshots/` |

## Skills

| Skill | Use it for |
|---|---|
| `enterprise-ui-ux` | Task-first UX, states, keyboard, vocabulary |
| `erp-design-system` | Tokens, components, per-module layout patterns |
| `arabic-rtl-design` | RTL/LTR, bidi isolation, Arabic type, dates and digits |
| `responsive-design` | Breakpoints, touch targets, mobile tables |
| `dashboard-design` | KPI boards, filters, drill-down |
| `data-visualization` | Chart choice, Navy+Gold palette, accessible charts |
| `forms-tables-design` | Fields, validation, line editors, data tables |
| `accessibility-audit` | WCAG 2.2 AA procedure |
| `report-print-design` | Statements, ZATCA invoices, print, PDF and Excel |
| `icon-design` | Lucide set, module icon map, mirroring |
| `frontend-quality` | Preserving business logic, security, performance |
| `ui-testing` | Playwright matrix, axe, screenshots |

## Agents

| Agent | Role | Edits code? |
|---|---|---|
| `chief-design-officer` | Plans, assigns, approves, signs off | Docs and design system only |
| `ux-architect` | Flows, IA, states, specs | No (specs only) |
| `ui-design-specialist` | Visual design and components | CSS and markup |
| `arabic-rtl-specialist` | Bilingual, bidi, copy | Markup, CSS, strings |
| `frontend-engineer` | Implementation and tests | Yes |
| `dashboard-dataviz-specialist` | Dashboards and charts | Dashboard code |
| `reports-print-designer` | Reports, invoices, exports | Report code |
| `ui-quality-auditor` | Independent QA and the report | No (reports only) |

## How to run a module redesign

1. `chief-design-officer` writes `PLAN-<module>.md`.
2. `ux-architect` writes a spec from `module-patterns.md`.
3. `frontend-engineer` adds tests for the current behaviour **first**.
4. `ui-design-specialist`, `arabic-rtl-specialist` and `frontend-engineer` implement the design.
5. `ui-quality-auditor` runs `npm run test:ui`, reviews the screenshots, and appends a section to `QUALITY-REPORT.md`.
6. Commit one module per stage.
