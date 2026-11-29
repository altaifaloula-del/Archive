---
name: enterprise-ui-ux
description: UX standards for MUKTASAB ERP screens — task analysis, information architecture, navigation, workflow and state design for accounting, inventory, POS, HR and admin users. Use when designing or reviewing any ERP screen or flow, before writing UI code, or when asked to "improve UX", "redesign a screen" or "audit usability".
---

# Enterprise UI/UX

ERP users are operators, not visitors. They repeat the same task hundreds of times. They need speed, accuracy and the ability to recover from mistakes more than they need delight.

## Standards

1. **Start from the task.** Write down the screen's job in one sentence, for example "Accountant posts a balanced journal entry in under 60 seconds". Every element must serve that sentence.
2. **Primary action:** one per view, navy filled, at the end of the reading flow (bottom bar on mobile, top-end on desktop). Secondary actions are outlined, and destructive actions are red and need confirmation.
3. **States:** every data view designs all five: *loading* (skeleton, not a spinner over a blank page), *empty* (explains the state and gives the next action), *partial*, *error* (what happened and how to fix it, in the user's language), and *success*.
4. **Do not lose work.** Keep drafts, warn before leaving a dirty form, and make undo possible where the business allows it. Posting to the ledger is never silent.
5. **Progressive disclosure:** show the 20% of fields used 80% of the time. Advanced fields go behind "More options", not on a second screen.
6. **Keyboard first on desktop.** Every operational screen (POS, journal entry, GRN) works without a mouse: Tab order follows visual order, Enter submits, Esc cancels, and `/` focuses search.
7. **Consistent vocabulary.** One term per concept across modules. Use "Post" (ترحيل) and "Save draft" (حفظ كمسودة), never "Submit" or "OK".
8. **Feedback within 100 ms, progress past 1 s,** and a cancellable operation past 10 s.
9. **Show the system's state.** Period open or closed, branch, fiscal year and the user's role are visible in the shell.

## Procedure

1. Read the existing screen and its JS. List every function, button and API call, because these must survive the redesign.
2. Identify the persona (accountant, cashier, store keeper, HR officer, manager) and the device they actually use.
3. Map the current flow step by step. Mark friction: extra clicks, unclear labels, missing feedback, dead ends.
4. Sketch the target flow and list the changes. Pick the matching layout from `erp-design-system/references/module-patterns.md`.
5. Implement with `mk-` components only, preserving every ID and handler, or migrating them explicitly.
6. Run the `ui-testing` skill and the `accessibility-audit` checklist.

## Checklist

- [ ] Job-to-be-done sentence written
- [ ] Exactly one primary action per view
- [ ] Loading, empty, error and success states all designed and implemented
- [ ] Destructive actions confirmed; irreversible ones say so
- [ ] Unsaved-changes protection on forms longer than 3 fields
- [ ] Full keyboard path, with visible focus
- [ ] Labels use approved vocabulary in both AR and EN
- [ ] No existing feature removed (diff the handler list before and after)

## Example: empty state

Bad: `لا توجد بيانات` ("No data").
Good: `لم تُختر ملفات بعد. اضغط «اختيار الملفات» لإضافة فاتورة أو كشف.` ("No files chosen yet. Press 'Choose files' to add an invoice or statement.") A good empty state says why it is empty and what to do next.
